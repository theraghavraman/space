/*
 * Tile-compressed FITS image reader (.fits.fz / .fz, and BINTABLE HDUs with ZIMAGE = T)
 * for the SPACE viewer. Plain browser script, no dependencies except fflate (via ctx.fflate)
 * for GZIP_1 / GZIP_2 tiles.
 *
 * Algorithms: RICE_1 (RICE_ONE), GZIP_1, GZIP_2, NOCOMPRESS, PLIO_1, HCOMPRESS_1 (with smoothing).
 * Quantization: NO_DITHER, SUBTRACTIVE_DITHER_1, SUBTRACTIVE_DITHER_2 (CFITSIO random table).
 * Decoders follow the FITS tiled image convention and CFITSIO's reference implementation.
 */
(function () {
  "use strict";
  const R = (window.SpaceReaders = window.SpaceReaders || {});

  const BLOCK = 2880;
  const MAX_FILE = 400 * 1024 * 1024;
  const MAX_VALUES = 60000000;
  const TOOL = "fpack/funpack, astropy or DS9";

  // ------------------------------------------------------------------ header parsing
  const latin1 = (u8, a, b) => {
    let s = "";
    for (let i = a; i < b; i++) s += String.fromCharCode(u8[i]);
    return s;
  };

  function parseValue(str) {
    let s = str.replace(/^\s+/, "");
    if (s[0] === "'") {
      let v = "", i = 1;
      for (; i < s.length; i++) {
        if (s[i] === "'") {
          if (s[i + 1] === "'") { v += "'"; i++; continue; }
          break;
        }
        v += s[i];
      }
      const rest = s.slice(i + 1);
      const slash = rest.indexOf("/");
      return { value: v.replace(/\s+$/, ""), comment: slash >= 0 ? rest.slice(slash + 1).trim() : "" };
    }
    const slash = s.indexOf("/");
    const vs = (slash >= 0 ? s.slice(0, slash) : s).trim();
    const comment = slash >= 0 ? s.slice(slash + 1).trim() : "";
    let value;
    if (vs === "") value = null;
    else if (vs === "T") value = true;
    else if (vs === "F") value = false;
    else if (/^[+-]?\d+$/.test(vs)) {
      const n = Number(vs);
      value = Number.isSafeInteger(n) ? n : vs; // keep huge integers as text
    } else if (/^[+-]?(\d+\.?\d*|\.\d+)([EeDd][+-]?\d+)?$/.test(vs)) value = Number(vs.replace(/[Dd]/, "E"));
    else value = vs; // complex or non-standard: keep text
    return { value, comment };
  }

  function parseCard(s) {
    let key = s.slice(0, 8).trim();
    if (key === "HIERARCH") {
      const eq = s.indexOf("=");
      if (eq > 0) {
        key = s.slice(9, eq).trim();
        return Object.assign({ key, raw: s }, parseValue(s.slice(eq + 1)));
      }
    }
    if (s.slice(8, 10) === "= " && key !== "COMMENT" && key !== "HISTORY" && key !== "") {
      return Object.assign({ key, raw: s }, parseValue(s.slice(10)));
    }
    return { key, raw: s, value: undefined, text: s.slice(8).replace(/\s+$/, "") };
  }

  function cardsToMap(cards) {
    const m = {};
    for (const c of cards) {
      if (c.key === "END") continue;
      if (c.value === undefined) {
        if (!c.key && !c.text.trim()) continue;
        const k = c.key || "COMMENT";
        if (!m[k]) m[k] = [];
        if (Array.isArray(m[k])) m[k].push(c.text.trim());
        continue;
      }
      if (!(c.key in m)) m[c.key] = c.value;
    }
    return m;
  }

  // Read one header starting at byte offset `off`. Returns null if no valid header there.
  async function readHeader(file, off, first) {
    const cards = [];
    let pos = off;
    const chunk = BLOCK * 8;
    for (;;) {
      if (pos + BLOCK > file.size) return null;
      const end = Math.min(file.size, pos + chunk);
      const n = Math.floor((end - pos) / BLOCK) * BLOCK;
      const u8 = new Uint8Array(await file.slice(pos, pos + n).arrayBuffer());
      for (let b = 0; b < n; b += BLOCK) {
        if (pos === off && b === 0) {
          const start = latin1(u8, 0, 9);
          if (first ? start !== "SIMPLE  =" : start !== "XTENSION=") return null;
        }
        for (let c = 0; c < BLOCK; c += 80) {
          const card = parseCard(latin1(u8, b + c, b + c + 80));
          cards.push(card);
          if (card.key === "END" && card.value === undefined && !card.text.trim()) {
            return { cards, size: pos - off + b + BLOCK };
          }
        }
      }
      pos += n;
      if (pos - off > 50 * 1024 * 1024) return null; // runaway header
    }
  }

  async function scanHdus(file) {
    const hdus = [];
    let off = 0;
    while (off + BLOCK <= file.size) {
      const h = await readHeader(file, off, hdus.length === 0);
      if (!h) {
        if (hdus.length === 0) throw new Error("This is not a FITS file (it does not start with SIMPLE =).");
        break;
      }
      const kv = cardsToMap(h.cards);
      const naxis = kv.NAXIS | 0;
      let n = naxis > 0 ? 1 : 0;
      for (let i = 1; i <= naxis; i++) n *= Number(kv["NAXIS" + i]) || 0;
      const pcount = Number(kv.PCOUNT) || 0, gcount = kv.GCOUNT === undefined ? 1 : Number(kv.GCOUNT);
      const dataSize = naxis > 0 ? (Math.abs(kv.BITPIX | 0) / 8) * gcount * (pcount + n) : 0;
      const dataStart = off + h.size;
      hdus.push({ index: hdus.length, offset: off, dataStart, dataSize, cards: h.cards, kv });
      off = dataStart + Math.ceil(dataSize / BLOCK) * BLOCK;
    }
    return hdus;
  }

  const strv = (v) => (typeof v === "string" ? v.trim() : v);
  const isCompressed = (h) =>
    String(strv(h.kv.XTENSION) || "").toUpperCase() === "BINTABLE" && h.kv.ZIMAGE === true;

  // ------------------------------------------------------------------ binary table helpers
  const TSIZE = { L: 1, X: 1, B: 1, I: 2, J: 4, K: 8, A: 1, E: 4, D: 8, C: 8, M: 16, P: 8, Q: 16 };

  function parseColumns(kv) {
    const cols = [];
    let offset = 0;
    const nf = kv.TFIELDS | 0;
    for (let i = 1; i <= nf; i++) {
      const tf = String(strv(kv["TFORM" + i]) || "");
      const m = /^(\d*)([LXBIJKAEDCMPQ])(.?)/.exec(tf.toUpperCase());
      if (!m) throw new Error("Unsupported table column format TFORM" + i + " = '" + tf + "'.");
      const repeat = m[1] === "" ? 1 : parseInt(m[1], 10);
      const code = m[2];
      const width = code === "X" ? Math.ceil(repeat / 8) : repeat * TSIZE[code];
      cols.push({
        name: String(strv(kv["TTYPE" + i]) || "").toUpperCase(),
        code, repeat, offset, width,
        elem: code === "P" || code === "Q" ? m[3] : code,
      });
      offset += width;
    }
    return cols;
  }

  function readScalar(dv, pos, code) {
    switch (code) {
      case "B": return dv.getUint8(pos);
      case "I": return dv.getInt16(pos);
      case "J": return dv.getInt32(pos);
      case "K": return Number(dv.getBigInt64(pos));
      case "E": return dv.getFloat32(pos);
      case "D": return dv.getFloat64(pos);
      default: return NaN;
    }
  }

  // ------------------------------------------------------------------ random numbers (dithering)
  const N_RANDOM = 10000;
  let RAND = null;
  function randTable() {
    if (RAND) return RAND;
    const a = 16807.0, m = 2147483647.0;
    let seed = 1;
    const r = new Float32Array(N_RANDOM);
    for (let i = 0; i < N_RANDOM; i++) {
      const temp = a * seed;
      seed = temp - m * Math.trunc(temp / m);
      r[i] = seed / m;
    }
    if (seed !== 1043618065) throw new Error("Internal error: dither random sequence is wrong.");
    RAND = r;
    return r;
  }

  // ------------------------------------------------------------------ RICE_1
  const POW2 = [];
  for (let i = 0; i < 64; i++) POW2.push(Math.pow(2, i));

  function riceDecode(c, nx, nblock, bytepix, out) {
    let fsbits, fsmax, bbits;
    if (bytepix === 1) { fsbits = 3; fsmax = 6; bbits = 8; }
    else if (bytepix === 2) { fsbits = 4; fsmax = 14; bbits = 16; }
    else if (bytepix === 4) { fsbits = 5; fsmax = 25; bbits = 32; }
    else throw new Error("RICE_1 with " + bytepix + " bytes per pixel is not supported.");
    const clen = c.length;
    if (clen < bytepix) throw new Error("RICE_1 tile is truncated.");
    let p = 0, lastpix = 0;
    for (let k = 0; k < bytepix; k++) lastpix = lastpix * 256 + c[p++];
    const wrap = bbits === 32 ? (x) => x >>> 0 : bbits === 16 ? (x) => x & 0xffff : (x) => x & 0xff;
    lastpix = wrap(lastpix);
    let b = 0, nbits = 0; // b holds `nbits` unread bits (value < 2^nbits)
    const next = () => (p < clen ? c[p++] : (p++, 0));
    function readBits(n) {
      while (nbits < n) { b = b * 256 + next(); nbits += 8; }
      nbits -= n;
      const v = Math.floor(b / POW2[nbits]);
      b -= v * POW2[nbits];
      return v;
    }
    for (let i = 0; i < nx; ) {
      const fs = readBits(fsbits) - 1;
      let imax = i + nblock;
      if (imax > nx) imax = nx;
      if (fs < 0) {
        for (; i < imax; i++) out[i] = lastpix;
      } else if (fs === fsmax) {
        for (; i < imax; i++) {
          const diff = readBits(bbits);
          const d = diff % 2 === 0 ? diff / 2 : -((diff - 1) / 2) - 1;
          lastpix = wrap(lastpix + d);
          out[i] = lastpix;
        }
      } else {
        for (; i < imax; i++) {
          while (b === 0) {
            if (p >= clen + 8) throw new Error("RICE_1 tile is corrupt (ran past the end of its data).");
            nbits += 8; b = next();
          }
          const nzero = nbits - (32 - Math.clz32(b));
          nbits -= nzero + 1;
          b -= POW2[nbits];
          const diff = nzero * POW2[fs] + readBits(fs);
          const d = diff % 2 === 0 ? diff / 2 : -((diff - 1) / 2) - 1;
          lastpix = wrap(lastpix + d);
          out[i] = lastpix;
        }
      }
      if (p > clen + 4) throw new Error("RICE_1 tile is corrupt (ran past the end of its data).");
    }
    return out;
  }

  // ------------------------------------------------------------------ PLIO_1 (IRAF pixel list)
  function plioDecode(bytes, npix) {
    const nw = bytes.length >> 1;
    const ll = new Int32Array(nw + 2); // 1-based copy of the int16 words
    for (let i = 0; i < nw; i++) {
      let v = (bytes[2 * i] << 8) | bytes[2 * i + 1];
      if (v & 0x8000) v -= 0x10000;
      ll[i + 1] = v;
    }
    const out = new Int32Array(npix);
    let lllen, llfirt;
    if (ll[3] > 0) { lllen = ll[3]; llfirt = 4; }
    else { lllen = (ll[5] << 15) + ll[4]; llfirt = ll[2] + 1; }
    if (npix <= 0 || lllen <= 0) return out;
    if (lllen > nw) lllen = nw;
    const xs = 1, xe = xs + npix - 1;
    let skipwd = false, op = 1, x1 = 1, pv = 1;
    for (let ip = llfirt; ip <= lllen; ip++) {
      if (skipwd) { skipwd = false; continue; }
      const word = ll[ip];
      const opcode = Math.trunc(word / 4096);
      const data = word & 4095;
      switch (opcode) {
        case 0: case 4: case 5: {
          const x2 = x1 + data - 1;
          const i1 = Math.max(x1, xs), i2 = Math.min(x2, xe);
          const np = i2 - i1 + 1;
          if (np > 0) {
            const otop = op + np - 1;
            if (opcode === 4) for (let i = op; i <= otop; i++) out[i - 1] = pv;
            else {
              for (let i = op; i <= otop; i++) out[i - 1] = 0;
              if (opcode === 5 && i2 === x2) out[otop - 1] = pv;
            }
            op = otop + 1;
          }
          x1 = x2 + 1;
          break;
        }
        case 1: pv = (ll[ip + 1] << 12) + data; skipwd = true; break;
        case 2: pv += data; break;
        case 3: pv -= data; break;
        case 6: case 7:
          pv += opcode === 6 ? data : -data;
          if (x1 >= xs && x1 <= xe) { out[op - 1] = pv; op++; }
          x1++;
          break;
        default: break;
      }
    }
    return out; // remaining pixels already 0
  }

  // ------------------------------------------------------------------ HCOMPRESS_1
  // Port of CFITSIO's fits_hdecompress64 using exact double arithmetic (values stay < 2^53).
  function hDecompress(buf, smooth) {
    let pos = 0, bitsToGo = 0, buffer2 = 0;
    const byte = () => (pos < buf.length ? buf[pos++] : (pos++, 0));
    const readint = () => {
      const v = (buf[pos] << 24) | (buf[pos + 1] << 16) | (buf[pos + 2] << 8) | buf[pos + 3];
      pos += 4;
      return v;
    };
    const inputBit = () => {
      if (bitsToGo === 0) { buffer2 = byte(); bitsToGo = 8; }
      bitsToGo--;
      return (buffer2 >> bitsToGo) & 1;
    };
    const inputNbits = (n) => {
      if (bitsToGo < n) { buffer2 = ((buffer2 << 8) | byte()) & 0xffff; bitsToGo += 8; }
      bitsToGo -= n;
      return (buffer2 >> bitsToGo) & ((1 << n) - 1);
    };
    const inputNybble = () => inputNbits(4);
    const inputHuffman = () => {
      let c = inputNbits(3);
      if (c < 4) return 1 << c;
      c = inputBit() | (c << 1);
      if (c < 13) { switch (c) { case 8: return 3; case 9: return 5; case 10: return 10; case 11: return 12; case 12: return 15; } }
      c = inputBit() | (c << 1);
      if (c < 31) { switch (c) { case 26: return 6; case 27: return 7; case 28: return 9; case 29: return 11; case 30: return 13; } }
      c = inputBit() | (c << 1);
      return c === 62 ? 0 : 14;
    };

    if (buf.length < 25 || buf[0] !== 0xdd || buf[1] !== 0x99) throw new Error("HCOMPRESS_1 tile has a bad header.");
    pos = 2;
    const nx = readint(), ny = readint(), scale = readint();
    const hi = readint(), lo = readint() >>> 0;
    const sumall = hi * 4294967296 + lo;
    const nbitplanes = [buf[pos], buf[pos + 1], buf[pos + 2]];
    pos += 3;
    if (nx <= 0 || ny <= 0 || nx * ny > MAX_VALUES) throw new Error("HCOMPRESS_1 tile has bad dimensions.");
    const nel = nx * ny;
    const a = new Float64Array(nel);

    // qtree helpers (a 2-D array is indexed [i*n + j])
    function qtreeBitins(s, nqx, nqy, base, n, bit) {
      const pv = POW2[bit];
      let k = 0, i, j;
      for (i = 0; i < nqx - 1; i += 2) {
        let s00 = base + n * i;
        for (j = 0; j < nqy - 1; j += 2) {
          const v = s[k];
          if (v) {
            if (v & 8) a[s00] += pv;
            if (v & 4) a[s00 + 1] += pv;
            if (v & 2) a[s00 + n] += pv;
            if (v & 1) a[s00 + n + 1] += pv;
          }
          s00 += 2; k++;
        }
        if (j < nqy) {
          const v = s[k];
          if (v & 8) a[s00] += pv;
          if (v & 2) a[s00 + n] += pv;
          k++;
        }
      }
      if (i < nqx) {
        let s00 = base + n * i;
        for (j = 0; j < nqy - 1; j += 2) {
          const v = s[k];
          if (v & 8) a[s00] += pv;
          if (v & 4) a[s00 + 1] += pv;
          s00 += 2; k++;
        }
        if (j < nqy) {
          if (s[k] & 8) a[s00] += pv;
          k++;
        }
      }
    }
    function qtreeCopy(s, nx2_, ny2_, n) {
      // copy 4-bit values from s[(nx+1)/2,(ny+1)/2] to s[nx,ny] (row length n), expanding each to 2x2
      const nx_ = nx2_, ny_ = ny2_;
      const hx = (nx_ + 1) >> 1, hy = (ny_ + 1) >> 1;
      let k = hy * (hx - 1) + hy - 1, i, j;
      for (i = hx - 1; i >= 0; i--) {
        let s00 = 2 * (n * i + hy - 1);
        for (j = hy - 1; j >= 0; j--) { s[s00] = s[k]; k--; s00 -= 2; }
      }
      for (i = 0; i < nx_ - 1; i += 2) {
        let s00 = n * i, s10 = s00 + n;
        for (j = 0; j < ny_ - 1; j += 2) {
          const v = s[s00];
          s[s10 + 1] = v & 1; s[s10] = (v >> 1) & 1; s[s00 + 1] = (v >> 2) & 1; s[s00] = (v >> 3) & 1;
          s00 += 2; s10 += 2;
        }
        if (j < ny_) { const v = s[s00]; s[s10] = (v >> 1) & 1; s[s00] = (v >> 3) & 1; }
      }
      if (i < nx_) {
        let s00 = n * i;
        for (j = 0; j < ny_ - 1; j += 2) { const v = s[s00]; s[s00 + 1] = (v >> 2) & 1; s[s00] = (v >> 3) & 1; s00 += 2; }
        if (j < ny_) s[s00] = (s[s00] >> 3) & 1;
      }
    }
    function qtreeDecode(base, n, nqx, nqy, nbp) {
      if (nqx <= 0 || nqy <= 0) return;
      const nqmax = Math.max(nqx, nqy);
      let log2n = Math.trunc(Math.log(nqmax) / Math.log(2.0) + 0.5);
      if (nqmax > 1 << log2n) log2n++;
      const nqx2 = (nqx + 1) >> 1, nqy2 = (nqy + 1) >> 1;
      const scratch = new Uint8Array(Math.max(1, nqx2 * nqy2) + 4);
      for (let bit = nbp - 1; bit >= 0; bit--) {
        const b = inputNybble();
        if (b === 0) {
          const cnt = nqx2 * nqy2;
          for (let q = 0; q < cnt; q++) scratch[q] = inputNybble();
          qtreeBitins(scratch, nqx, nqy, base, n, bit);
        } else if (b !== 0xf) {
          throw new Error("HCOMPRESS_1 tile is corrupt (bad quadtree code).");
        } else {
          scratch[0] = inputHuffman();
          let qx = 1, qy = 1, nfx = nqx, nfy = nqy, c = 1 << log2n;
          for (let k = 1; k < log2n; k++) {
            c >>= 1;
            qx <<= 1; qy <<= 1;
            if (nfx <= c) qx -= 1; else nfx -= c;
            if (nfy <= c) qy -= 1; else nfy -= c;
            qtreeCopy(scratch, qx, qy, qy);
            for (let q = qx * qy - 1; q >= 0; q--) if (scratch[q]) scratch[q] = inputHuffman();
          }
          qtreeBitins(scratch, nqx, nqy, base, n, bit);
        }
      }
    }

    // dodecode
    const nx2 = (nx + 1) >> 1, ny2 = (ny + 1) >> 1;
    bitsToGo = 0;
    qtreeDecode(0, ny, nx2, ny2, nbitplanes[0]);
    qtreeDecode(ny2, ny, nx2, ny >> 1, nbitplanes[1]);
    qtreeDecode(ny * nx2, ny, nx >> 1, ny2, nbitplanes[1]);
    qtreeDecode(ny * nx2 + ny2, ny, nx >> 1, ny >> 1, nbitplanes[2]);
    if (inputNybble() !== 0) throw new Error("HCOMPRESS_1 tile is corrupt (bad bit plane values).");
    bitsToGo = 0;
    for (let i = 0; i < nel; i++) if (a[i] !== 0 && inputBit()) a[i] = -a[i];
    a[0] = sumall;

    // undigitize
    if (scale > 1) for (let i = 0; i < nel; i++) a[i] *= scale;
    hinv(a, nx, ny, smooth, scale);
    return { a, nx, ny };
  }

  const floorTo = (x, bit) => Math.floor(x / bit) * bit; // x & -bit
  const bitOf = (x, bit) => (Math.floor(x / bit) % 2 !== 0 ? 1 : 0); // (x & bit) != 0

  function unshuffle(a, off, n, n2, tmp) {
    const nhalf = (n + 1) >> 1;
    let pt = 0, p1 = off + n2 * nhalf;
    for (let i = nhalf; i < n; i++) { tmp[pt++] = a[p1]; p1 += n2; }
    let p2 = off + n2 * (nhalf - 1);
    p1 = off + ((n2 * (nhalf - 1)) << 1);
    for (let i = nhalf - 1; i >= 0; i--) { a[p1] = a[p2]; p2 -= n2; p1 -= n2 + n2; }
    pt = 0; p1 = off + n2;
    for (let i = 1; i < n; i += 2) { a[p1] = tmp[pt++]; p1 += n2 + n2; }
  }

  function hsmooth(a, nxtop, nytop, ny, scale) {
    const smax = scale >> 1;
    if (smax <= 0) return;
    const ny2 = ny << 1;
    const min = Math.min, max = Math.max;
    let i, j, s00, s10, hm, h0, hp, diff, dmax, dmin, s;
    for (i = 2; i < nxtop - 2; i += 2) {
      s00 = ny * i; s10 = s00 + ny;
      for (j = 0; j < nytop; j += 2) {
        hm = a[s00 - ny2]; h0 = a[s00]; hp = a[s00 + ny2];
        diff = hp - hm;
        dmax = max(min(hp - h0, h0 - hm), 0) * 4;
        dmin = min(max(hp - h0, h0 - hm), 0) * 4;
        if (dmin < dmax) {
          diff = max(min(diff, dmax), dmin);
          s = diff - a[s10] * 8;
          s = s >= 0 ? Math.floor(s / 8) : Math.floor((s + 7) / 8);
          s = max(min(s, smax), -smax);
          a[s10] = a[s10] + s;
        }
        s00 += 2; s10 += 2;
      }
    }
    for (i = 0; i < nxtop; i += 2) {
      s00 = ny * i + 2; s10 = s00 + ny;
      for (j = 2; j < nytop - 2; j += 2) {
        hm = a[s00 - 2]; h0 = a[s00]; hp = a[s00 + 2];
        diff = hp - hm;
        dmax = max(min(hp - h0, h0 - hm), 0) * 4;
        dmin = min(max(hp - h0, h0 - hm), 0) * 4;
        if (dmin < dmax) {
          diff = max(min(diff, dmax), dmin);
          s = diff - a[s00 + 1] * 8;
          s = s >= 0 ? Math.floor(s / 8) : Math.floor((s + 7) / 8);
          s = max(min(s, smax), -smax);
          a[s00 + 1] = a[s00 + 1] + s;
        }
        s00 += 2; s10 += 2;
      }
    }
    for (i = 2; i < nxtop - 2; i += 2) {
      s00 = ny * i + 2; s10 = s00 + ny;
      for (j = 2; j < nytop - 2; j += 2) {
        const hmm = a[s00 - ny2 - 2], hpm = a[s00 + ny2 - 2], hmp = a[s00 - ny2 + 2], hpp = a[s00 + ny2 + 2];
        h0 = a[s00];
        diff = hpp + hmm - hmp - hpm;
        const hx2 = a[s10] * 2, hy2 = a[s00 + 1] * 2;
        let m1 = min(max(hpp - h0, 0) - hx2 - hy2, max(h0 - hpm, 0) + hx2 - hy2);
        let m2 = min(max(h0 - hmp, 0) - hx2 + hy2, max(hmm - h0, 0) + hx2 + hy2);
        dmax = min(m1, m2) * 16;
        m1 = max(min(hpp - h0, 0) - hx2 - hy2, min(h0 - hpm, 0) + hx2 - hy2);
        m2 = max(min(h0 - hmp, 0) - hx2 + hy2, min(hmm - h0, 0) + hx2 + hy2);
        dmin = max(m1, m2) * 16;
        if (dmin < dmax) {
          diff = max(min(diff, dmax), dmin);
          s = diff - a[s10 + 1] * 64;
          s = s >= 0 ? Math.floor(s / 64) : Math.floor((s + 63) / 64);
          s = max(min(s, smax), -smax);
          a[s10 + 1] = a[s10 + 1] + s;
        }
        s00 += 2; s10 += 2;
      }
    }
  }

  function hinv(a, nx, ny, smooth, scale) {
    const nmax = Math.max(nx, ny);
    let log2n = Math.trunc(Math.log(nmax) / Math.log(2.0) + 0.5);
    if (nmax > 1 << log2n) log2n++;
    if (log2n === 0) return;
    const tmp = new Float64Array((nmax + 1) >> 1);
    let shift = 1;
    let bit0 = POW2[log2n - 1], bit1 = bit0 * 2, bit2 = bit0 * 4;
    let prnd0 = Math.floor(bit0 / 2), prnd1 = Math.floor(bit1 / 2), prnd2 = Math.floor(bit2 / 2);
    let nrnd0 = prnd0 - 1, nrnd1 = prnd1 - 1;
    const nrnd2 = prnd2 - 1;
    a[0] = floorTo(a[0] + (a[0] >= 0 ? prnd2 : nrnd2), bit2);
    let nxtop = 1, nytop = 1, nxf = nx, nyf = ny, c = 1 << log2n;
    for (let k = log2n - 1; k >= 0; k--) {
      c >>= 1;
      nxtop <<= 1; nytop <<= 1;
      if (nxf <= c) nxtop -= 1; else nxf -= c;
      if (nyf <= c) nytop -= 1; else nyf -= c;
      if (k === 0) { nrnd0 = 0; shift = 2; }
      const div = shift === 1 ? 2 : 4;
      for (let i = 0; i < nxtop; i++) unshuffle(a, ny * i, nytop, 1, tmp);
      for (let j = 0; j < nytop; j++) unshuffle(a, j, nxtop, ny, tmp);
      if (smooth) hsmooth(a, nxtop, nytop, ny, scale);
      const oddx = nxtop % 2, oddy = nytop % 2;
      let i, j, s00, s10;
      for (i = 0; i < nxtop - oddx; i += 2) {
        s00 = ny * i; s10 = s00 + ny;
        for (j = 0; j < nytop - oddy; j += 2) {
          let h0 = a[s00], hx = a[s10], hy = a[s00 + 1], hc = a[s10 + 1];
          hx = floorTo(hx + (hx >= 0 ? prnd1 : nrnd1), bit1);
          hy = floorTo(hy + (hy >= 0 ? prnd1 : nrnd1), bit1);
          hc = floorTo(hc + (hc >= 0 ? prnd0 : nrnd0), bit0);
          const lowbit0 = bitOf(hc, bit0) ? bit0 : 0;
          hx = hx >= 0 ? hx - lowbit0 : hx + lowbit0;
          hy = hy >= 0 ? hy - lowbit0 : hy + lowbit0;
          const lowbit1 = (bitOf(hc, bit1) ^ bitOf(hx, bit1) ^ bitOf(hy, bit1)) ? bit1 : 0;
          h0 = h0 >= 0 ? h0 + lowbit0 - lowbit1 : h0 + (lowbit0 === 0 ? lowbit1 : lowbit0 - lowbit1);
          a[s10 + 1] = Math.floor((h0 + hx + hy + hc) / div);
          a[s10] = Math.floor((h0 + hx - hy - hc) / div);
          a[s00 + 1] = Math.floor((h0 - hx + hy - hc) / div);
          a[s00] = Math.floor((h0 - hx - hy + hc) / div);
          s00 += 2; s10 += 2;
        }
        if (oddy) {
          let h0 = a[s00], hx = a[s10];
          hx = floorTo(hx >= 0 ? hx + prnd1 : hx + nrnd1, bit1);
          const lowbit1 = bitOf(hx, bit1) ? bit1 : 0;
          h0 = h0 >= 0 ? h0 - lowbit1 : h0 + lowbit1;
          a[s10] = Math.floor((h0 + hx) / div);
          a[s00] = Math.floor((h0 - hx) / div);
        }
      }
      if (oddx) {
        s00 = ny * i;
        for (j = 0; j < nytop - oddy; j += 2) {
          let h0 = a[s00], hy = a[s00 + 1];
          hy = floorTo(hy >= 0 ? hy + prnd1 : hy + nrnd1, bit1);
          const lowbit1 = bitOf(hy, bit1) ? bit1 : 0;
          h0 = h0 >= 0 ? h0 - lowbit1 : h0 + lowbit1;
          a[s00 + 1] = Math.floor((h0 + hy) / div);
          a[s00] = Math.floor((h0 - hy) / div);
          s00 += 2;
        }
        if (oddy) a[s00] = Math.floor(a[s00] / div);
      }
      bit2 = bit1; bit1 = bit0; bit0 = Math.floor(bit0 / 2);
      prnd1 = prnd0; prnd0 = Math.floor(prnd0 / 2);
      nrnd1 = nrnd0; nrnd0 = prnd0 - 1;
    }
  }

  // ------------------------------------------------------------------ misc tile helpers
  async function inflate(ctx, bytes) {
    const ff = await getFflate(ctx);
    try {
      if (bytes[0] === 0x1f && bytes[1] === 0x8b) return ff.gunzipSync(bytes);
      return ff.decompressSync(bytes);
    } catch (e) {
      throw new Error("A GZIP-compressed tile could not be decompressed (" + (e && e.message) + ").");
    }
  }
  let FF = null;
  async function getFflate(ctx) {
    if (FF) return FF;
    if (ctx && typeof ctx.fflate === "function") FF = await ctx.fflate();
    else if (ctx && typeof ctx.importModule === "function") FF = await ctx.importModule("https://esm.sh/fflate@0.8.2");
    else throw new Error("GZIP decompression library (fflate) is not available.");
    return FF;
  }

  // Interpret big-endian bytes as `n` values of `itemsize` bytes (int or float).
  function bytesToValues(bytes, n, itemsize, isFloat) {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let out;
    if (itemsize === 1) { out = new Int32Array(n); for (let i = 0; i < n; i++) out[i] = bytes[i]; }
    else if (itemsize === 2) { out = new Int32Array(n); for (let i = 0; i < n; i++) out[i] = dv.getInt16(2 * i); }
    else if (itemsize === 4) {
      if (isFloat) { out = new Float32Array(n); for (let i = 0; i < n; i++) out[i] = dv.getFloat32(4 * i); }
      else { out = new Int32Array(n); for (let i = 0; i < n; i++) out[i] = dv.getInt32(4 * i); }
    } else if (itemsize === 8) {
      out = new Float64Array(n);
      if (isFloat) for (let i = 0; i < n; i++) out[i] = dv.getFloat64(8 * i);
      else for (let i = 0; i < n; i++) out[i] = Number(dv.getBigInt64(8 * i));
    } else throw new Error("Unexpected tile pixel size of " + itemsize + " bytes.");
    return out;
  }

  function elemValues(bytes, code, count) {
    const sz = TSIZE[code] || 1;
    const n = Math.min(count, Math.floor(bytes.length / sz));
    if (code === "E") return bytesToValues(bytes, n, 4, true);
    if (code === "D") return bytesToValues(bytes, n, 8, true);
    if (code === "K") return bytesToValues(bytes, n, 8, false);
    if (code === "J") return bytesToValues(bytes, n, 4, false);
    if (code === "I") return bytesToValues(bytes, n, 2, false);
    return bytesToValues(bytes, n, 1, false);
  }

  function setting(kv, name, dflt) {
    for (let i = 1; i < 1000; i++) {
      const k = kv["ZNAME" + i];
      if (k === undefined) break;
      if (String(strv(k)).toUpperCase() === name) return kv["ZVAL" + i];
    }
    return dflt;
  }

  // ------------------------------------------------------------------ header reconstruction
  const ZMAP = {
    ZSIMPLE: "SIMPLE", ZTENSION: "XTENSION", ZBITPIX: "BITPIX", ZNAXIS: "NAXIS", ZEXTEND: "EXTEND",
    ZBLOCKED: "BLOCKED", ZPCOUNT: "PCOUNT", ZGCOUNT: "GCOUNT", ZHECKSUM: "CHECKSUM", ZDATASUM: "DATASUM",
  };
  const DROP = /^(XTENSION|BITPIX|NAXIS\d*|PCOUNT|GCOUNT|TFIELDS|THEAP|ZIMAGE|ZCMPTYPE|ZTILE\d+|ZNAME\d+|ZVAL\d+|ZQUANTIZ|ZDITHER0|ZMASKCMP|ZBLANK|ZSCALE|ZZERO|T(TYPE|FORM|UNIT|SCAL|ZERO|NULL|DISP|DIM)\d+|CHECKSUM|DATASUM|EXTEND|SIMPLE|END)$/;

  function imageHeaderCards(cards) {
    const out = [];
    const kv = cardsToMap(cards);
    const head = [];
    if (kv.ZSIMPLE !== undefined) head.push(["SIMPLE", true]);
    else head.push(["XTENSION", kv.ZTENSION !== undefined ? strv(kv.ZTENSION) : "IMAGE"]);
    head.push(["BITPIX", kv.ZBITPIX]);
    head.push(["NAXIS", kv.ZNAXIS]);
    for (let i = 1; i <= (kv.ZNAXIS | 0); i++) head.push(["NAXIS" + i, kv["ZNAXIS" + i]]);
    if (kv.ZSIMPLE === undefined) { head.push(["PCOUNT", kv.ZPCOUNT !== undefined ? kv.ZPCOUNT : 0]); head.push(["GCOUNT", kv.ZGCOUNT !== undefined ? kv.ZGCOUNT : 1]); }
    else if (kv.ZEXTEND !== undefined) head.push(["EXTEND", kv.ZEXTEND]);
    for (const [k, v] of head) out.push({ key: k, value: v, comment: "" });
    for (const c of cards) {
      if (c.key === "END") continue;
      if (/^ZNAXIS\d*$/.test(c.key) || c.key === "ZBITPIX" || c.key === "ZSIMPLE" || c.key === "ZTENSION" ||
          c.key === "ZPCOUNT" || c.key === "ZGCOUNT" || c.key === "ZEXTEND") continue;
      if (ZMAP[c.key]) { out.push(Object.assign({}, c, { key: ZMAP[c.key] })); continue; }
      if (c.value !== undefined && DROP.test(c.key)) continue;
      if (c.key === "EXTNAME" && strv(c.value) === "COMPRESSED_IMAGE") continue;
      out.push(c);
    }
    return out;
  }

  function fmtVal(v) {
    if (typeof v === "string") return "'" + v.replace(/'/g, "''").padEnd(8) + "'";
    if (v === true) return "T".padStart(20);
    if (v === false) return "F".padStart(20);
    if (v === null || v === undefined) return "";
    return String(v).padStart(20);
  }
  function cardText(c) {
    if (c.raw) return c.raw.replace(/\s+$/, "");
    const s = (c.key.padEnd(8) + "= " + fmtVal(c.value) + (c.comment ? " / " + c.comment : ""));
    return s;
  }

  // ------------------------------------------------------------------ main decode
  async function decodeCompressed(file, hdu, ctx) {
    const kv = hdu.kv;
    const zbitpix = kv.ZBITPIX | 0;
    if (![8, 16, 32, 64, -32, -64].includes(zbitpix)) throw new Error("Compressed image has an invalid ZBITPIX (" + kv.ZBITPIX + ").");
    const znaxis = kv.ZNAXIS | 0;
    const zn = [], zt = [];
    for (let i = 1; i <= znaxis; i++) {
      const n = Number(kv["ZNAXIS" + i]);
      if (!(n >= 0)) throw new Error("Compressed image is missing ZNAXIS" + i + ".");
      zn.push(n);
      const t = kv["ZTILE" + i];
      zt.push(t !== undefined ? Math.max(1, Number(t)) : i === 1 ? n : 1);
    }
    const total = zn.reduce((x, y) => x * y, znaxis ? 1 : 0);
    if (total > MAX_VALUES) throw new Error("This image has " + total + " pixels, which is too large for this browser tab. Use " + TOOL + ".");
    const cmp = String(strv(kv.ZCMPTYPE) || "").toUpperCase();
    if (!["RICE_1", "RICE_ONE", "GZIP_1", "GZIP_2", "NOCOMPRESS", "PLIO_1", "HCOMPRESS_1"].includes(cmp)) {
      throw new Error("Unsupported tile compression '" + cmp + "'.");
    }
    const notes = [];
    const nrow = kv.NAXIS2 | 0, rowlen = kv.NAXIS1 | 0;
    const cols = parseColumns(kv);
    const col = (name) => cols.find((c) => c.name === name);
    const cData = col("COMPRESSED_DATA"), cGzip = col("GZIP_COMPRESSED_DATA"), cUnc = col("UNCOMPRESSED_DATA");
    const cScale = col("ZSCALE"), cZero = col("ZZERO"), cBlank = col("ZBLANK");
    if (!cData && !cUnc && !cGzip) throw new Error("Compressed image table has no COMPRESSED_DATA column.");

    const raw = new Uint8Array(await file.slice(hdu.dataStart, hdu.dataStart + hdu.dataSize).arrayBuffer());
    if (raw.length < hdu.dataSize) throw new Error("The file is truncated (compressed image data is incomplete).");
    const dv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
    const theap = kv.THEAP !== undefined ? Number(kv.THEAP) : rowlen * nrow;

    const descriptor = (c, r) => {
      const p = r * rowlen + c.offset;
      if (c.code === "P") return [dv.getInt32(p), dv.getInt32(p + 4)];
      if (c.code === "Q") return [Number(dv.getBigInt64(p)), Number(dv.getBigInt64(p + 8))];
      return null;
    };
    const heapBytes = (c, r) => {
      const d = descriptor(c, r);
      if (!d) { // fixed-width column holding the data directly
        const p = r * rowlen + c.offset;
        return { bytes: raw.subarray(p, p + c.width), count: c.repeat, elem: c.code };
      }
      const sz = TSIZE[c.elem] || 1;
      const start = theap + d[1], end = start + d[0] * sz;
      if (d[0] < 0 || end > raw.length) throw new Error("Compressed tile " + (r + 1) + " points outside the file (corrupt heap).");
      return { bytes: raw.subarray(start, end), count: d[0], elem: c.elem };
    };
    const scalarCol = (c, r) => readScalar(dv, r * rowlen + c.offset, c.code);

    const quantized = zbitpix < 0 && (!!cScale || kv.ZSCALE !== undefined);
    const qname = String(strv(kv.ZQUANTIZ) || "NO_DITHER").toUpperCase();
    const dither = qname === "SUBTRACTIVE_DITHER_1" ? 1 : qname === "SUBTRACTIVE_DITHER_2" ? 2 : qname === "NONE" ? 0 : -1;
    const zdither0 = kv.ZDITHER0 !== undefined ? Number(kv.ZDITHER0) : 1;
    let zblankHdr = kv.ZBLANK !== undefined ? Number(kv.ZBLANK) : kv.BLANK !== undefined ? Number(kv.BLANK) : null;
    const blocksize = Number(setting(kv, "BLOCKSIZE", 32)) || 32;
    const bytepixRice = Number(setting(kv, "BYTEPIX", 4)) || 4;
    const smooth = Number(setting(kv, "SMOOTH", 0)) || 0;
    const rand = quantized && dither >= 0 ? randTable() : null;

    // stored-value buffer (before BSCALE/BZERO) and blank mask
    const Stored = { 8: Uint8Array, 16: Int16Array, 32: Int32Array, 64: Float64Array, "-32": Float32Array, "-64": Float64Array }[zbitpix];
    const store = new Stored(total);
    let blank = null; // Uint8Array mask, for integer images
    let nBlank = 0;

    // tile geometry
    const nt = zn.map((n, d) => Math.ceil(n / zt[d]));
    const ntiles = nt.reduce((x, y) => x * y, 1);
    if (ntiles > nrow) throw new Error("Compressed table has " + nrow + " rows but " + ntiles + " tiles are needed.");
    const stride = [];
    let s = 1;
    for (let d = 0; d < znaxis; d++) { stride.push(s); s *= zn[d]; }

    let nGzipFallback = 0, nUnc = 0, big = false;
    const tIdx = new Array(znaxis).fill(0);
    for (let r = 0; r < ntiles; r++) {
      // tile origin and size (FITS order, axis 0 fastest)
      let rem = r;
      for (let d = 0; d < znaxis; d++) { tIdx[d] = rem % nt[d]; rem = Math.floor(rem / nt[d]); }
      const org = tIdx.map((t, d) => t * zt[d]);
      const sz = org.map((o, d) => Math.min(zt[d], zn[d] - o));
      const tsize = sz.reduce((x, y) => x * y, 1);

      let vals = null; // tile values: Int32Array / Float32Array / Float64Array
      let lossless = false; // already final floats
      const cdesc = cData ? descriptor(cData, r) : null;
      if (!cData || (cdesc && cdesc[0] === 0)) {
        if (cGzip && heapBytes(cGzip, r).count > 0) {
          const ub = await inflate(ctx, heapBytes(cGzip, r).bytes);
          const isz = Math.round(ub.length / tsize);
          vals = bytesToValues(ub, tsize, isz, zbitpix < 0);
          lossless = zbitpix < 0;
          nGzipFallback++;
        } else if (cUnc) {
          const h = heapBytes(cUnc, r);
          vals = elemValues(h.bytes, h.elem, h.count);
          lossless = zbitpix < 0;
          nUnc++;
        } else if (!cdesc || cdesc[0] === 0) {
          throw new Error("Tile " + (r + 1) + " has no data and no fallback column.");
        }
      }
      if (!vals) {
        const h = heapBytes(cData, r);
        const cb = h.bytes;
        if (cmp === "RICE_1" || cmp === "RICE_ONE") {
          const bp = quantized ? 4 : bytepixRice;
          const out = bp === 1 ? new Int8Array(tsize) : bp === 2 ? new Int16Array(tsize) : new Int32Array(tsize);
          riceDecode(cb, tsize, blocksize, bp, out);
          vals = out;
        } else if (cmp === "PLIO_1") {
          vals = plioDecode(cb, tsize);
        } else if (cmp === "HCOMPRESS_1") {
          const res = hDecompress(cb, smooth);
          if (res.nx * res.ny !== tsize) throw new Error("HCOMPRESS_1 tile size does not match the tile grid.");
          const out = new Int32Array(tsize);
          for (let i = 0; i < tsize; i++) out[i] = res.a[i]; // CFITSIO keeps the low 32 bits
          vals = out;
        } else {
          let ub = cmp === "NOCOMPRESS" ? cb : await inflate(ctx, cb);
          const isz = ub.length / tsize;
          if (cmp === "GZIP_2" && isz > 1 && Number.isInteger(isz)) {
            const sh = new Uint8Array(ub.length);
            for (let bb = 0; bb < isz; bb++) for (let i = 0; i < tsize; i++) sh[i * isz + bb] = ub[bb * tsize + i];
            ub = sh;
          }
          if (![1, 2, 4, 8].includes(isz)) throw new Error("Tile " + (r + 1) + " decompressed to an unexpected size.");
          vals = bytesToValues(ub, tsize, isz, zbitpix < 0 && !quantized);
          lossless = zbitpix < 0 && !quantized;
          if (isz === 8 && !lossless) for (let i = 0; i < tsize; i++) if (Math.abs(vals[i]) > 9007199254740992) { big = true; break; }
        }
      }
      if (vals.length < tsize) throw new Error("Tile " + (r + 1) + " holds fewer pixels than expected.");

      // convert tile values to stored values
      let tv; // array of length tsize in stored units (numbers), NaN for blanks in float images
      const zblank = cBlank ? scalarCol(cBlank, r) : zblankHdr;
      if (zbitpix < 0 && quantized && !lossless) {
        const zscale = cScale ? scalarCol(cScale, r) : Number(kv.ZSCALE);
        const zzero = cZero ? scalarCol(cZero, r) : Number(kv.ZZERO || 0);
        tv = zbitpix === -32 ? new Float32Array(tsize) : new Float64Array(tsize);
        if (dither < 0) {
          for (let i = 0; i < tsize; i++) {
            const q = vals[i];
            tv[i] = zblank !== null && q === zblank ? NaN : q * zscale + zzero;
          }
        } else {
          let iseed = (((r + zdither0 - 1) % N_RANDOM) + N_RANDOM) % N_RANDOM;
          let nextrand = Math.trunc(Math.fround(rand[iseed] * 500));
          for (let i = 0; i < tsize; i++) {
            const q = vals[i];
            if (zblank !== null && q === zblank) tv[i] = NaN;
            else if (dither === 2 && q === -2147483646) tv[i] = 0.0;
            else tv[i] = (q - rand[nextrand] + 0.5) * zscale + zzero;
            nextrand++;
            if (nextrand === N_RANDOM) {
              iseed++;
              if (iseed === N_RANDOM) iseed = 0;
              nextrand = Math.trunc(Math.fround(rand[iseed] * 500));
            }
          }
        }
      } else {
        tv = vals;
      }

      // place the tile into the image
      const isInt = zbitpix > 0;
      const run = sz[0];
      const nRuns = tsize / run;
      const ri = new Array(znaxis).fill(0);
      for (let k = 0; k < nRuns; k++) {
        let rem2 = k, base = org[0];
        for (let d = 1; d < znaxis; d++) { ri[d] = rem2 % sz[d]; rem2 = Math.floor(rem2 / sz[d]); base += (org[d] + ri[d]) * stride[d]; }
        const t0 = k * run;
        if (isInt) {
          for (let i = 0; i < run; i++) {
            store[base + i] = tv[t0 + i];
            if (zblank !== null && store[base + i] === zblank) {
              if (!blank) blank = new Uint8Array(total);
              blank[base + i] = 1; nBlank++;
            }
          }
        } else {
          for (let i = 0; i < run; i++) store[base + i] = tv[t0 + i];
        }
      }
    }

    notes.push("Decompressed " + ntiles + " " + cmp + " tile" + (ntiles === 1 ? "" : "s") + " (tile size " + zt.join(" x ") + ").");
    if (cmp === "HCOMPRESS_1" && smooth) notes.push("HCOMPRESS smoothing applied, as requested by the file.");
    if (quantized) {
      notes.push(dither < 0 ? "Restored quantized floating-point values (NO_DITHER)."
        : "Restored quantized floating-point values (" + qname + ", ZDITHER0 = " + zdither0 + ").");
    }
    if (nGzipFallback) notes.push(nGzipFallback + " tile(s) were stored losslessly (GZIP_COMPRESSED_DATA).");
    if (nUnc) notes.push(nUnc + " tile(s) were stored uncompressed (UNCOMPRESSED_DATA).");
    if (big) notes.push("Some 64-bit integers exceed 2^53 and lost precision.");
    if (zbitpix === 64) notes.push("64-bit integers were converted to double precision.");

    // physical values
    const bscale = kv.BSCALE !== undefined ? Number(kv.BSCALE) : 1;
    const bzero = kv.BZERO !== undefined ? Number(kv.BZERO) : 0;
    let values = store, dtype;
    if (zbitpix < 0) {
      dtype = zbitpix === -32 ? "float32" : "float64";
      if (bscale !== 1 || bzero !== 0) {
        for (let i = 0; i < total; i++) values[i] = values[i] * bscale + bzero;
        notes.push("Applied BSCALE = " + bscale + " and BZERO = " + bzero + ".");
      }
      let nn = 0;
      for (let i = 0; i < total; i++) if (values[i] !== values[i]) nn++;
      if (nn) notes.push(nn + " blank pixel(s) are NaN.");
    } else {
      const unsigned16 = zbitpix === 16 && bscale === 1 && bzero === 32768;
      const unsigned32 = zbitpix === 32 && bscale === 1 && bzero === 2147483648;
      const signed8 = zbitpix === 8 && bscale === 1 && bzero === -128;
      if (!blank && bscale === 1 && bzero === 0) {
        dtype = { 8: "uint8", 16: "int16", 32: "int32", 64: "float64" }[zbitpix];
      } else if (!blank && (unsigned16 || unsigned32 || signed8)) {
        const T = unsigned16 ? Uint16Array : unsigned32 ? Uint32Array : Int8Array;
        values = new T(total);
        for (let i = 0; i < total; i++) values[i] = store[i] + bzero;
        dtype = unsigned16 ? "uint16" : unsigned32 ? "uint32" : "int8";
        notes.push("Applied BZERO = " + bzero + " (" + dtype + " data).");
      } else {
        const F = zbitpix <= 16 ? Float32Array : Float64Array;
        dtype = zbitpix <= 16 ? "float32" : "float64";
        values = new F(total);
        for (let i = 0; i < total; i++) values[i] = blank && blank[i] ? NaN : store[i] * bscale + bzero;
        if (bscale !== 1 || bzero !== 0) notes.push("Applied BSCALE = " + bscale + " and BZERO = " + bzero + ".");
        if (nBlank) notes.push(nBlank + " blank pixel(s) (value " + zblankHdr + ") set to NaN.");
      }
    }
    return { values, dtype, shape: zn.slice().reverse(), notes };
  }

  // plain (uncompressed) image HDU, e.g. a primary image next to compressed extensions
  async function decodePlain(file, hdu) {
    const kv = hdu.kv;
    const bitpix = kv.BITPIX | 0, naxis = kv.NAXIS | 0;
    const dims = [];
    for (let i = 1; i <= naxis; i++) dims.push(Number(kv["NAXIS" + i]));
    const total = dims.reduce((x, y) => x * y, 1);
    if (total > MAX_VALUES) throw new Error("This image is too large for this browser tab. Use " + TOOL + ".");
    const isz = Math.abs(bitpix) / 8;
    const bytes = new Uint8Array(await file.slice(hdu.dataStart, hdu.dataStart + total * isz).arrayBuffer());
    if (bytes.length < total * isz) throw new Error("The file is truncated (image data is incomplete).");
    let v = bytesToValues(bytes, total, isz, bitpix < 0);
    const bscale = kv.BSCALE !== undefined ? Number(kv.BSCALE) : 1, bzero = kv.BZERO !== undefined ? Number(kv.BZERO) : 0;
    const blankV = bitpix > 0 && kv.BLANK !== undefined ? Number(kv.BLANK) : null;
    const notes = [];
    let dtype;
    let hasBlank = false;
    if (blankV !== null) for (let i = 0; i < total; i++) if (v[i] === blankV) { hasBlank = true; break; }
    if (bitpix > 0 && bitpix !== 64 && !hasBlank && bscale === 1 && (bzero === 0 || (bitpix === 16 && bzero === 32768) || (bitpix === 32 && bzero === 2147483648) || (bitpix === 8 && bzero === -128))) {
      const T = { "8:0": Uint8Array, "8:-128": Int8Array, "16:0": Int16Array, "16:32768": Uint16Array, "32:0": Int32Array, "32:2147483648": Uint32Array }[bitpix + ":" + bzero];
      const out = new T(total);
      for (let i = 0; i < total; i++) out[i] = v[i] + bzero;
      dtype = T.name.replace("Array", "").toLowerCase();
      v = out;
    } else {
      const F = (bitpix > 0 && bitpix <= 16) || bitpix === -32 ? Float32Array : Float64Array;
      const out = new F(total);
      for (let i = 0; i < total; i++) out[i] = blankV !== null && v[i] === blankV ? NaN : v[i] * bscale + bzero;
      if (bscale !== 1 || bzero !== 0) notes.push("Applied BSCALE = " + bscale + " and BZERO = " + bzero + ".");
      if (hasBlank) notes.push("BLANK pixels set to NaN.");
      dtype = F === Float32Array ? "float32" : "float64";
      v = out;
    }
    notes.push("Uncompressed image HDU.");
    return { values: v, dtype, shape: dims.slice().reverse(), notes };
  }

  function dimNames(n) {
    const base = ["z", "y", "x"];
    if (n <= 3) return base.slice(3 - n);
    const out = [];
    for (let i = n; i > 3; i--) out.push("axis" + i);
    return out.concat(base);
  }

  function headerObject(cards) {
    return cardsToMap(cards);
  }

  // ------------------------------------------------------------------ reader
  R.fz = {
    extensions: [".fz", ".fits.fz"],
    sniff(head) {
      if (!head || head.length < 9) return false;
      if (latin1(head, 0, 9) !== "SIMPLE  =") return false;
      // True when a compressed image (ZIMAGE = T) is visible in the first bytes, or when the
      // primary HDU is empty and the first extension is a binary table whose header does not
      // end inside `head` (the usual .fz layout, where ZIMAGE may lie past byte 4096).
      const n = Math.min(head.length, 4096);
      const txt = latin1(head, 0, n);
      let primaryEnd = -1, naxis0 = null;
      for (let p = 0; p + 80 <= n; p += 80) {
        const card = txt.slice(p, p + 80);
        if (/^ZIMAGE  = +T\b/.test(card)) return true;
        if (primaryEnd < 0) {
          if (/^NAXIS   = /.test(card)) naxis0 = parseInt(card.slice(10, 30), 10);
          if (/^END {77}$/.test(card)) primaryEnd = p;
        }
      }
      if (primaryEnd < 0 || naxis0 !== 0) return false;
      const ext = Math.ceil((primaryEnd + 80) / BLOCK) * BLOCK;
      if (ext + 80 > n) return true; // cannot see the extension: let the caller decide by extension
      if (!/^XTENSION= 'BINTABLE'/.test(txt.slice(ext, ext + 80))) return false;
      for (let p = ext; p + 80 <= n; p += 80) if (/^END {77}$/.test(txt.slice(p, p + 80))) return false;
      return true;
    },
    async read(file, ctx) {
      if (file.size > MAX_FILE) throw new Error("This file is " + Math.round(file.size / 1048576) + " MB, which is too large for this browser tab. Use " + TOOL + ".");
      const hdus = await scanHdus(file);
      const items = [];
      const images = [];
      const textParts = [];
      for (const h of hdus) {
        const kind = h.index === 0 ? "PRIMARY" : String(strv(h.kv.XTENSION) || "?");
        textParts.push("=== HDU " + h.index + " (" + (isCompressed(h) ? "compressed image" : kind) + ") ===\n" +
          h.cards.filter((c) => c.key !== "END" || c.value !== undefined).map(cardText).filter((t) => t.trim()).join("\n") + "\nEND");
        if (isCompressed(h)) {
          const imgCards = imageHeaderCards(h.cards);
          const imgHdr = headerObject(imgCards);
          const compHdr = headerObject(h.cards);
          textParts.push("--- HDU " + h.index + " reconstructed image header ---\n" + imgCards.map(cardText).join("\n") + "\nEND");
          const extname = h.kv.EXTNAME !== undefined && strv(h.kv.EXTNAME) !== "COMPRESSED_IMAGE" ? String(strv(h.kv.EXTNAME)) : "";
          const name = extname || "HDU" + h.index;
          const zn = [];
          for (let i = 1; i <= (h.kv.ZNAXIS | 0); i++) zn.push(Number(h.kv["ZNAXIS" + i]));
          const shape = zn.slice().reverse();
          const cmp = String(strv(h.kv.ZCMPTYPE) || "");
          const bitpix = h.kv.ZBITPIX | 0;
          const bscale = h.kv.BSCALE !== undefined ? Number(h.kv.BSCALE) : 1, bzero = h.kv.BZERO !== undefined ? Number(h.kv.BZERO) : 0;
          let dtype = bitpix === -32 ? "float32" : bitpix === -64 || bitpix === 64 ? "float64" : (bscale !== 1 || (bzero !== 0 && ![32768, 2147483648, -128].includes(bzero))) ? (bitpix <= 16 ? "float32" : "float64") : bitpix === 8 ? (bzero === -128 ? "int8" : "uint8") : bitpix === 16 ? (bzero === 32768 ? "uint16" : "int16") : bzero === 2147483648 ? "uint32" : "int32";
          images.push({ hdu: h.index, name, compression: cmp, shape, imageHeader: imgHdr, compressedHeader: compHdr });
          items.push({
            kind: "dataset",
            id: "fz:hdu" + h.index + ":" + name,
            name,
            label: name + " (HDU " + h.index + ", " + cmp + ", " + shape.join(" x ") + ")",
            shape,
            dims: dimNames(shape.length),
            dtype,
            units: h.kv.BUNIT !== undefined ? String(strv(h.kv.BUNIT)) : "",
            attrs: Object.assign({}, imgHdr, { _compression: cmp, _hdu: h.index }),
            isCoordinate: false,
            numeric: true,
            flipY: true,
            read: async () => {
              const r = await decodeCompressed(file, h, ctx);
              r.notes.push("Row 0 is the bottom of the image (FITS convention).");
              return { values: r.values, shape: r.shape, dims: dimNames(r.shape.length), coords: r.shape.map(() => null), notes: r.notes, dtype: r.dtype };
            },
          });
        } else if ((h.index === 0 || String(strv(h.kv.XTENSION) || "").toUpperCase() === "IMAGE") && (h.kv.NAXIS | 0) > 0 && h.dataSize > 0) {
          const name = h.kv.EXTNAME !== undefined ? String(strv(h.kv.EXTNAME)) : h.index === 0 ? "PRIMARY" : "HDU" + h.index;
          const shape = [];
          for (let i = h.kv.NAXIS | 0; i >= 1; i--) shape.push(Number(h.kv["NAXIS" + i]));
          const bitpix = h.kv.BITPIX | 0;
          images.push({ hdu: h.index, name, compression: "none", shape, imageHeader: headerObject(h.cards) });
          items.push({
            kind: "dataset", id: "fz:hdu" + h.index + ":" + name, name,
            label: name + " (HDU " + h.index + ", uncompressed, " + shape.join(" x ") + ")",
            shape, dims: dimNames(shape.length),
            dtype: bitpix === -32 ? "float32" : bitpix === -64 ? "float64" : "int" + bitpix,
            units: h.kv.BUNIT !== undefined ? String(strv(h.kv.BUNIT)) : "",
            attrs: headerObject(h.cards), isCoordinate: false, numeric: true, flipY: true,
            read: async () => {
              const r = await decodePlain(file, h);
              r.notes.push("Row 0 is the bottom of the image (FITS convention).");
              return { values: r.values, shape: r.shape, dims: dimNames(r.shape.length), coords: r.shape.map(() => null), notes: r.notes, dtype: r.dtype };
            },
          });
        }
      }
      if (!images.some((im) => im.compression !== "none")) {
        if (!items.length) throw new Error("No tile-compressed image (ZIMAGE = T) was found in this FITS file.");
      }
      return {
        format: "Tile-compressed FITS",
        metadata: {
          file: file.name,
          hduCount: hdus.length,
          primaryHeader: headerObject(hdus[0].cards),
          images,
        },
        headerText: textParts.join("\n\n"),
        items,
      };
    },
  };
})();
