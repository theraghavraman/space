/* HDF4 reader for the SPACE viewer.
 * Pure-JS parser for HDF4 (HDF 4.x) files: DD blocks, SD interface (Scientific Data Sets with
 * netCDF-style attributes in Vgroups/Vdatas), DFSD-style NDG/SDG fallbacks, dimension scales,
 * compressed (deflate, RLE), chunked and linked-block special elements, and standalone Vdatas.
 * MODIS / HDF-EOS2 .hdf files are SD files and are read the same way. */
(function () {
  "use strict";
  const R = (window.SpaceReaders = window.SpaceReaders || {});

  const MAX_FILE = 400 * 1024 * 1024;
  const MAX_VALUES = 60000000;
  const TOOL = "HDFView, GDAL (gdal_translate) or Python pyhdf";

  // ---- tags ----
  const DFTAG_NULL = 1, DFTAG_LINKED = 20, DFTAG_VERSION = 30, DFTAG_COMPRESSED = 40, DFTAG_CHUNK = 61;
  const DFTAG_NT = 106;
  const DFTAG_SDG = 700, DFTAG_SDD = 701, DFTAG_SD = 702, DFTAG_SDS = 703, DFTAG_SDL = 704, DFTAG_SDU = 705,
    DFTAG_SDF = 706, DFTAG_SDM = 707, DFTAG_NDG = 720, DFTAG_CAL = 731, DFTAG_FV = 732;
  const DFTAG_VH = 1962, DFTAG_VS = 1963, DFTAG_VG = 1965;
  const SPECIAL_BIT = 0x4000;
  const SPECIAL_LINKED = 1, SPECIAL_EXT = 2, SPECIAL_COMP = 3, SPECIAL_VLINKED = 4, SPECIAL_CHUNKED = 5,
    SPECIAL_BUFFERED = 6, SPECIAL_COMPRAS = 7;
  const CODER_NAMES = { 0: "none", 1: "RLE", 2: "N-bit", 3: "Skipping Huffman", 4: "deflate", 5: "SZIP", 6: "JPEG", 7: "JPEG" };

  // ---- number types ----
  const NT = {
    3: { name: "uint8", size: 1, arr: Uint8Array, get: "getUint8", char: true },   // DFNT_UCHAR8
    4: { name: "char", size: 1, arr: Uint8Array, get: "getUint8", char: true },    // DFNT_CHAR8
    5: { name: "float32", size: 4, arr: Float32Array, get: "getFloat32", float: true },
    6: { name: "float64", size: 8, arr: Float64Array, get: "getFloat64", float: true },
    20: { name: "int8", size: 1, arr: Int8Array, get: "getInt8" },
    21: { name: "uint8", size: 1, arr: Uint8Array, get: "getUint8" },
    22: { name: "int16", size: 2, arr: Int16Array, get: "getInt16" },
    23: { name: "uint16", size: 2, arr: Uint16Array, get: "getUint16" },
    24: { name: "int32", size: 4, arr: Int32Array, get: "getInt32" },
    25: { name: "uint32", size: 4, arr: Uint32Array, get: "getUint32" },
    26: { name: "int64", size: 8, arr: Float64Array, get: "getBigInt64", big: true },
    27: { name: "uint64", size: 8, arr: Float64Array, get: "getBigUint64", big: true },
  };
  function ntInfo(code) {
    const base = code & 0xfff;
    const t = NT[base];
    if (!t) return null;
    // DFNT_LITEND (0x4000) marks little-endian data; DFNT_NATIVE (0x1000) is machine order (assume little-endian).
    return Object.assign({ code: base, little: !!(code & 0x4000) || !!(code & 0x1000) }, t);
  }

  // Default netCDF/HDF fill values (as in mfhdf)
  const DEFAULT_FILL = { 3: 0, 4: 0, 20: -127, 21: 255, 22: -32767, 23: 65535, 24: -2147483647, 25: 4294967295,
    5: 9.969209968386869e36, 6: 9.969209968386869e36 };

  // ---------- byte source ----------
  async function openSource(file) {
    const size = file.size;
    const whole = typeof R.hdf4._wholeFileLimit === "number" ? R.hdf4._wholeFileLimit : 192 * 1024 * 1024;
    if (size <= whole) {
      const all = new Uint8Array(await file.arrayBuffer());
      return { size, read: async (off, len) => all.subarray(Math.max(0, off), Math.min(size, off + len)) };
    }
    return {
      size,
      read: async (off, len) => new Uint8Array(await file.slice(Math.max(0, off), Math.min(size, off + len)).arrayBuffer()),
    };
  }

  function dv(u8) { return new DataView(u8.buffer, u8.byteOffset, u8.byteLength); }
  function latin1(u8, a, b) {
    let s = "";
    for (let i = a; i < b; i++) { const c = u8[i]; if (c === 0) break; s += String.fromCharCode(c); }
    return s;
  }
  function trimNul(s) { return s.replace(/\0+$/g, ""); }

  // ---------- HDF4 file ----------
  class HDF4File {
    constructor(src, ctx) {
      this.src = src; this.ctx = ctx || {};
      this.dds = new Map(); // key tag*65536+ref -> {tag, ref, offset, length}
      this.byTag = new Map();
      this.vgCache = new Map(); this.vhCache = new Map();
    }
    key(tag, ref) { return tag * 65536 + ref; }
    async parseDDs() {
      let off = 4; const seen = new Set();
      while (off > 0 && off < this.src.size) {
        if (seen.has(off)) break; seen.add(off);
        const h = await this.src.read(off, 6);
        if (h.length < 6) break;
        const d = dv(h); const n = d.getInt16(0, false); const next = d.getInt32(2, false);
        if (n < 0 || n > 1e6) throw new Error("Corrupt HDF4 data descriptor block.");
        const blk = await this.src.read(off + 6, n * 12);
        const b = dv(blk);
        for (let i = 0; i < n && (i + 1) * 12 <= blk.length; i++) {
          const tag = b.getUint16(i * 12, false), ref = b.getUint16(i * 12 + 2, false);
          const offset = b.getInt32(i * 12 + 4, false), length = b.getInt32(i * 12 + 8, false);
          if (tag === DFTAG_NULL || tag === 0) continue;
          const dd = { tag, ref, offset, length };
          this.dds.set(this.key(tag, ref), dd);
          const base = tag & ~SPECIAL_BIT;
          if (!this.byTag.has(base)) this.byTag.set(base, []);
          this.byTag.get(base).push(dd);
        }
        off = next;
      }
    }
    dd(tag, ref) {
      return this.dds.get(this.key(tag, ref)) || this.dds.get(this.key(tag | SPECIAL_BIT, ref)) || null;
    }
    has(tag, ref) { return !!this.dd(tag, ref); }
    async raw(dd) { return this.src.read(dd.offset, dd.length); }

    async specialInfo(tag, ref) {
      const dd = this.dd(tag, ref);
      if (!dd || !(dd.tag & SPECIAL_BIT)) return null;
      const hdr = await this.raw(dd);
      return { dd, hdr, code: dv(hdr).getInt16(0, false) };
    }

    // Logical bytes of an element (decompressing / joining blocks as needed). Chunked elements are handled elsewhere.
    async readElement(tag, ref, what) {
      const dd = this.dd(tag, ref);
      if (!dd) return null;
      if (!(dd.tag & SPECIAL_BIT)) return this.raw(dd);
      const hdr = await this.raw(dd); const d = dv(hdr);
      const code = d.getInt16(0, false);
      if (code === SPECIAL_LINKED) {
        const length = d.getInt32(2, false), blockLen = d.getInt32(6, false), nblocks = d.getInt32(10, false);
        let linkRef = d.getUint16(14, false);
        const out = new Uint8Array(Math.max(0, length));
        let pos = 0, first = true; const seen = new Set();
        while (linkRef && pos < length && !seen.has(linkRef)) {
          seen.add(linkRef);
          const tbl = await this.readElement(DFTAG_LINKED, linkRef);
          if (!tbl) break;
          const t = dv(tbl); const next = t.getUint16(0, false);
          for (let i = 0; i < nblocks && 2 + 2 * i + 2 <= tbl.length && pos < length; i++) {
            const bref = t.getUint16(2 + 2 * i, false);
            const bdd = bref ? this.dd(DFTAG_LINKED, bref) : null;
            const step = first && bdd ? bdd.length : blockLen;
            if (bdd) {
              const data = await this.readElement(DFTAG_LINKED, bref);
              out.set(data.subarray(0, Math.min(data.length, length - pos)), pos);
            }
            pos += step; first = false;
          }
          linkRef = next;
        }
        return out;
      }
      if (code === SPECIAL_COMP) {
        const length = d.getInt32(4, false), compRef = d.getUint16(8, false);
        const model = d.getUint16(10, false), coder = d.getUint16(12, false);
        const comp = await this.readElement(DFTAG_COMPRESSED, compRef);
        if (!comp) return new Uint8Array(0);
        if (model !== 0) throw new Error(`${what || "Element"} uses an unsupported HDF4 compression model (${model}).`);
        if (coder === 0) return comp.subarray(0, length);
        if (coder === 4) {
          const ff = await this.ctx.fflate();
          let out;
          try { out = ff.unzlibSync(comp); } catch (e) {
            try { out = ff.inflateSync(comp); } catch (e2) { throw new Error(`Could not inflate deflate-compressed data of ${what || "an element"}: ${e.message}`); }
          }
          return out.length > length ? out.subarray(0, length) : out;
        }
        if (coder === 1) return rleDecode(comp, length);
        const nm = CODER_NAMES[coder] || `code ${coder}`;
        throw new Error(`${what || "This element"} is compressed with ${nm}, which this browser reader does not decode. Convert the file with hrepack (hrepack -i in.hdf -o out.hdf -t '*:NONE'), or open it with ${TOOL}.`);
      }
      if (code === SPECIAL_EXT) {
        throw new Error(`${what || "This element"} is stored in an external file, which a browser tab cannot open. Use ${TOOL} with the external file present.`);
      }
      if (code === SPECIAL_CHUNKED) throw new Error("internal: chunked element must be read via readChunked");
      const names = { [SPECIAL_VLINKED]: "variable-length linked blocks", [SPECIAL_BUFFERED]: "buffered", [SPECIAL_COMPRAS]: "compressed raster" };
      throw new Error(`${what || "This element"} uses an unsupported HDF4 special storage (${names[code] || code}). Use ${TOOL}.`);
    }

    // ---- Vgroups / Vdatas ----
    async vgroup(ref) {
      if (this.vgCache.has(ref)) return this.vgCache.get(ref);
      const u = await this.readElement(DFTAG_VG, ref);
      let vg = null;
      if (u && u.length >= 2) {
        const d = dv(u); let p = 0;
        const n = d.getUint16(p, false); p += 2;
        const tags = [], refs = [];
        for (let i = 0; i < n; i++) tags.push(d.getUint16(p + 2 * i, false));
        p += 2 * n;
        for (let i = 0; i < n; i++) refs.push(d.getUint16(p + 2 * i, false));
        p += 2 * n;
        let ln = d.getUint16(p, false); p += 2; const name = latin1(u, p, p + ln); p += ln;
        ln = d.getUint16(p, false); p += 2; const cls = latin1(u, p, p + ln); p += ln;
        vg = { ref, name, cls, tags, refs };
      }
      this.vgCache.set(ref, vg);
      return vg;
    }
    async vdataHeader(ref) {
      if (this.vhCache.has(ref)) return this.vhCache.get(ref);
      const u = await this.readElement(DFTAG_VH, ref);
      let vh = null;
      if (u && u.length >= 10) {
        const d = dv(u); let p = 0;
        const interlace = d.getInt16(0, false), nvert = d.getInt32(2, false), ivsize = d.getUint16(6, false), nf = d.getInt16(8, false);
        p = 10;
        const fields = [];
        for (let i = 0; i < nf; i++) fields.push({ type: d.getInt16(p + 2 * i, false) });
        p += 2 * nf;
        for (let i = 0; i < nf; i++) fields[i].isize = d.getUint16(p + 2 * i, false);
        p += 2 * nf;
        for (let i = 0; i < nf; i++) fields[i].offset = d.getUint16(p + 2 * i, false);
        p += 2 * nf;
        for (let i = 0; i < nf; i++) fields[i].order = d.getUint16(p + 2 * i, false);
        p += 2 * nf;
        for (let i = 0; i < nf; i++) { const ln = d.getUint16(p, false); p += 2; fields[i].name = latin1(u, p, p + ln); p += ln; }
        let ln = d.getUint16(p, false); p += 2; const name = latin1(u, p, p + ln); p += ln;
        ln = p + 2 <= u.length ? d.getUint16(p, false) : 0; p += 2; const cls = latin1(u, p, p + ln); p += ln;
        vh = { ref, interlace, nvert, ivsize, fields, name, cls };
      }
      this.vhCache.set(ref, vh);
      return vh;
    }
    // Returns array (per field) of flat arrays of values (length nvert*order), char fields as per-record strings.
    async vdataColumns(vh, opts) {
      const data = (await this.readElement(DFTAG_VS, vh.ref, `Vdata "${vh.name}"`)) || new Uint8Array(0);
      const d = dv(data);
      const n = vh.nvert;
      const cols = [];
      let noninterBase = 0;
      for (const f of vh.fields) {
        const t = ntInfo(f.type);
        const order = Math.max(1, f.order);
        const esize = t ? t.size : f.isize / order;
        const fsize = f.isize || esize * order;
        const isChar = !!t && !!opts && opts.charAsString !== false && (t.code === 4 || (t.code === 3 && !!opts.ucharAsString));
        const out = isChar ? new Array(n) : [];
        for (let r = 0; r < n; r++) {
          const base = vh.interlace === 1 ? noninterBase + r * fsize : r * vh.ivsize + f.offset;
          if (base + fsize > data.length) { if (isChar) out[r] = ""; else for (let k = 0; k < order; k++) out.push(NaN); continue; }
          if (isChar) { out[r] = trimNul(latin1Full(data, base, base + order)); continue; }
          if (!t) { for (let k = 0; k < order; k++) out.push(NaN); continue; }
          for (let k = 0; k < order; k++) {
            const v = d[t.get](base + k * t.size, t.little);
            out.push(t.big ? Number(v) : v);
          }
        }
        cols.push({ name: f.name, type: f.type, order, isChar: !!isChar, values: out, nt: t });
        noninterBase += fsize * n;
      }
      return cols;
    }
    // netCDF-style attribute stored as a Vdata (class Attr0.0): one field "VALUES".
    async attribute(ref) {
      const vh = await this.vdataHeader(ref);
      if (!vh || !vh.fields.length) return null;
      const f = vh.fields[0];
      const t = ntInfo(f.type);
      const data = (await this.readElement(DFTAG_VS, ref)) || new Uint8Array(0);
      let value;
      if (t && t.char) {
        value = trimNul(latin1Full(data, 0, data.length));
      } else if (t) {
        const d = dv(data); const n = Math.floor(data.length / t.size); const arr = [];
        for (let i = 0; i < n; i++) { const v = d[t.get](i * t.size, t.little); arr.push(t.big ? Number(v) : v); }
        value = arr.length === 1 ? arr[0] : arr;
      } else value = null;
      return { name: vh.name, value, type: f.type & 0xfff, cls: vh.cls };
    }
  }
  function latin1Full(u8, a, b) {
    let s = ""; b = Math.min(b, u8.length);
    for (let i = a; i < b; i += 8192) s += String.fromCharCode.apply(null, u8.subarray(i, Math.min(b, i + 8192)));
    return s;
  }

  // HDF4 run-length decoding (crle.c): control byte with 0x80 = run of (c&0x7f)+3 copies of next byte,
  // otherwise (c&0x7f)+1 literal bytes follow.
  function rleDecode(src, length) {
    const out = new Uint8Array(length);
    let i = 0, o = 0;
    while (o < length && i < src.length) {
      const c = src[i++];
      if (c & 0x80) {
        const n = (c & 0x7f) + 3; const v = src[i++];
        const e = Math.min(length, o + n); out.fill(v, o, e); o = e;
      } else {
        const n = (c & 0x7f) + 1;
        const e = Math.min(length, o + n);
        out.set(src.subarray(i, i + (e - o)), o); i += n; o = e;
      }
    }
    return out;
  }

  // ---------- SDS assembly ----------
  async function parseSDD(h, ref) {
    const u = await h.readElement(DFTAG_SDD, ref);
    if (!u || u.length < 2) return null;
    const d = dv(u);
    const rank = d.getInt16(0, false);
    const dims = [];
    for (let i = 0; i < rank; i++) dims.push(d.getInt32(2 + 4 * i, false));
    let p = 2 + 4 * rank;
    const ntRef = d.getUint16(p + 2, false); p += 4;
    const scaleNtRefs = [];
    for (let i = 0; i < rank && p + 4 <= u.length; i++, p += 4) scaleNtRefs.push(d.getUint16(p + 2, false));
    return { rank, dims, ntRef, scaleNtRefs };
  }
  function ntCodeFromNTElement(u) {
    // NT element: version, type, width, class. class 4 (DFNTF_PC) / little-endian marked by DFNT_LITEND in older files
    if (!u || u.length < 4) return null;
    let code = u[1];
    if (u[3] === 4 /* DFNTF_PC: little-endian */) code |= 0x4000;
    return code;
  }
  function nulStrings(u) {
    const out = []; let s = "";
    for (let i = 0; i < u.length; i++) { if (u[i] === 0) { out.push(s); s = ""; } else s += String.fromCharCode(u[i]); }
    if (s) out.push(s);
    return out;
  }

  function prod(a) { let p = 1; for (const x of a) p *= x; return p; }

  // decode big-endian raw bytes into typed array
  function decodeRaw(bytes, t, n) {
    if (t.size === 1) {
      const out = new t.arr(n);
      out.set(new t.arr(bytes.buffer, bytes.byteOffset, Math.min(n, bytes.length)));
      return out;
    }
    const out = new t.arr(n);
    const d = dv(bytes); const m = Math.min(n, Math.floor(bytes.length / t.size));
    const g = d[t.get].bind(d); const sz = t.size; const le = t.little;
    if (t.big) { for (let i = 0; i < m; i++) out[i] = Number(g(i * sz, le)); }
    else { for (let i = 0; i < m; i++) out[i] = g(i * sz, le); }
    return out;
  }
  function encodeValue(t, v) {
    const b = new Uint8Array(t.size); const d = dv(b);
    if (t.big) d[t.get.replace("get", "set")](0, BigInt(Math.round(v)), t.little);
    else d[t.get.replace("get", "set")](0, v, t.little);
    return b;
  }
  function fillPattern(buf, pat) {
    if (!pat || pat.every((x) => x === 0)) return;
    const n = pat.length;
    for (let i = 0; i + n <= buf.length; i += n) buf.set(pat, i);
  }

  async function readChunked(h, info, shape, t, fillBytes, what) {
    const d = dv(info.hdr); let p = 2;
    p += 4; // header length
    p += 1; // version
    const flag = d.getInt32(p, false); p += 4;
    p += 4; // length
    const chunkSize = d.getInt32(p, false); p += 4;
    const ntSize = d.getInt32(p, false); p += 4;
    const tblTag = d.getUint16(p, false); p += 2;
    const tblRef = d.getUint16(p, false); p += 2;
    p += 4; // sp tag/ref
    const ndims = d.getInt32(p, false); p += 4;
    const dimLen = [], chunkLen = [];
    for (let i = 0; i < ndims; i++) { p += 4; dimLen.push(d.getInt32(p, false)); p += 4; chunkLen.push(d.getInt32(p, false)); p += 4; }
    const fvLen = d.getInt32(p, false); p += 4;
    const hdrFill = info.hdr.subarray(p, p + fvLen);
    void flag; void chunkSize;
    const esz = ntSize || t.size;
    const shp = shape.map((s, i) => (s > 0 ? s : dimLen[i]));
    const total = prod(shp);
    const out = new Uint8Array(total * esz);
    fillPattern(out, fillBytes && fillBytes.length === esz ? fillBytes : (hdrFill.length === esz ? hdrFill : null));
    const vh = await h.vdataHeader(tblRef);
    if (!vh) return { bytes: out, shape: shp };
    if (tblTag !== DFTAG_VH) throw new Error(`${what}: unexpected chunk table tag ${tblTag}.`);
    const cols = await h.vdataColumns(vh, { charAsString: false });
    const col = (nm) => cols.find((c) => c.name === nm);
    const cOrigin = col("origin"), cTag = col("chk_tag"), cRef = col("chk_ref");
    if (!cOrigin || !cTag || !cRef) throw new Error(`${what}: chunk table is missing expected fields.`);
    const nd = ndims;
    const strides = new Array(nd); strides[nd - 1] = 1;
    for (let i = nd - 2; i >= 0; i--) strides[i] = strides[i + 1] * shp[i + 1];
    const cstr = new Array(nd); cstr[nd - 1] = 1;
    for (let i = nd - 2; i >= 0; i--) cstr[i] = cstr[i + 1] * chunkLen[i + 1];
    const chunkElems = prod(chunkLen);
    for (let r = 0; r < vh.nvert; r++) {
      const origin = cOrigin.values.slice(r * nd, r * nd + nd);
      const ctag = cTag.values[r], cref = cRef.values[r];
      let data = await h.readElement(ctag, cref, what);
      if (!data) continue;
      if (data.length < chunkElems * esz) { const tmp = new Uint8Array(chunkElems * esz); tmp.set(data); data = tmp; }
      const start = origin.map((o, i) => o * chunkLen[i]);
      const ext = start.map((s, i) => Math.max(0, Math.min(chunkLen[i], shp[i] - s)));
      if (ext.some((e) => e <= 0)) continue;
      const rowLen = ext[nd - 1];
      const idx = new Array(nd - 1).fill(0);
      const nrows = prod(ext.slice(0, nd - 1));
      for (let k = 0; k < nrows; k++) {
        let src = 0, dst = start[nd - 1];
        for (let i = 0; i < nd - 1; i++) { src += idx[i] * cstr[i]; dst += (start[i] + idx[i]) * strides[i]; }
        out.set(data.subarray(src * esz, (src + rowLen) * esz), dst * esz);
        for (let i = nd - 2; i >= 0; i--) { if (++idx[i] < ext[i]) break; idx[i] = 0; }
      }
    }
    return { bytes: out, shape: shp };
  }

  const INTERNAL_VG = new Set(["Var0.0", "Dim0.0", "UDim0.0", "CDF0.0", "Attr0.0", "RIG0.0", "RI0.0"]);
  const INTERNAL_VS = /^(Attr0\.0|DimVal0\.[01]|SDSVar|CoordVar|_HDF_CHK_TBL_.*|RIATTR0\.0[NC]?|Var0\.0|CDF0\.0)$/;

  function sniff(head) {
    return !!head && head.length >= 4 && head[0] === 0x0e && head[1] === 0x03 && head[2] === 0x13 && head[3] === 0x01;
  }

  function jsonable(v) {
    if (typeof v === "number" && !Number.isFinite(v)) return String(v);
    if (Array.isArray(v)) return v.map(jsonable);
    return v;
  }

  async function read(file, ctx) {
    ctx = ctx || {};
    if (file.size > MAX_FILE) throw new Error(`This HDF4 file is ${(file.size / 1048576).toFixed(0)} MB, too large for this browser tab (limit 400 MB). Use ${TOOL}.`);
    const src = await openSource(file);
    const head = await src.read(0, 4);
    if (!sniff(head)) throw new Error("Not an HDF4 file (missing the HDF4 signature 0E 03 13 01). HDF5/netCDF-4 files need a different reader.");
    const h = new HDF4File(src, ctx);
    await h.parseDDs();

    // ---- all vgroups ----
    const vgRefs = (h.byTag.get(DFTAG_VG) || []).map((d) => d.ref);
    const vgs = [];
    for (const r of vgRefs) { const g = await h.vgroup(r); if (g) vgs.push(g); }
    const parents = new Map(); // key -> [vg]
    for (const g of vgs) for (let i = 0; i < g.tags.length; i++) {
      const k = h.key(g.tags[i], g.refs[i]);
      if (!parents.has(k)) parents.set(k, []);
      parents.get(k).push(g);
    }
    function pathOf(tag, ref) {
      // HDF-EOS / user vgroup path (skipping SD-internal vgroups)
      const parts = []; let k = h.key(tag, ref); const seen = new Set();
      for (let depth = 0; depth < 16; depth++) {
        const ps = (parents.get(k) || []).filter((g) => !INTERNAL_VG.has(g.cls));
        if (!ps.length) break;
        const g = ps[0];
        if (seen.has(g.ref)) break; seen.add(g.ref);
        parts.unshift(g.name);
        k = h.key(DFTAG_VG, g.ref);
      }
      return parts;
    }

    const metadata = {};
    const info = { fileName: file.name };
    const globalAttrs = {};
    const notesGlobal = [];
    const items = [];
    const sdsList = []; // descriptors
    const usedNDG = new Set(), usedVH = new Set();

    // ---- version ----
    const ver = (h.byTag.get(DFTAG_VERSION) || [])[0];
    if (ver) {
      const u = await h.raw(ver);
      if (u.length >= 12) { const d = dv(u); info.libraryVersion = `${d.getUint32(0, false)}.${d.getUint32(4, false)}.${d.getUint32(8, false)} ${trimNul(latin1(u, 12, u.length)).trim()}`; }
    }

    // ---- SD interface (CDF0.0 + Var0.0 vgroups) ----
    const cdfs = vgs.filter((g) => g.cls === "CDF0.0");
    for (const g of cdfs) {
      for (let i = 0; i < g.tags.length; i++) if (g.tags[i] === DFTAG_VH) {
        const a = await h.attribute(g.refs[i]);
        if (a && a.cls === "Attr0.0") { globalAttrs[a.name] = a.value; usedVH.add(g.refs[i]); }
      }
    }
    const varVGs = vgs.filter((g) => g.cls === "Var0.0");
    // order variables as listed in the CDF vgroup when present
    if (cdfs.length) {
      const order = new Map(); let n = 0;
      for (const g of cdfs) for (let i = 0; i < g.tags.length; i++) if (g.tags[i] === DFTAG_VG) order.set(g.refs[i], n++);
      varVGs.sort((a, b) => (order.has(a.ref) ? order.get(a.ref) : 1e9 + a.ref) - (order.has(b.ref) ? order.get(b.ref) : 1e9 + b.ref));
    }
    for (const g of varVGs) {
      const desc = { name: g.name, vgRef: g.ref, dimNames: [], dimVGs: [], attrs: {}, attrTypes: {}, isCoord: null, dataRef: 0, sddRef: 0, ntRef: 0, ndgRef: 0 };
      for (let i = 0; i < g.tags.length; i++) {
        const tag = g.tags[i], ref = g.refs[i];
        if (tag === DFTAG_VG) {
          const dg = await h.vgroup(ref);
          if (dg && (dg.cls === "Dim0.0" || dg.cls === "UDim0.0")) {
            desc.dimNames.push(dg.name); desc.dimVGs.push(dg);
          }
        } else if (tag === DFTAG_VH) {
          const vh = await h.vdataHeader(ref);
          usedVH.add(ref);
          if (!vh) continue;
          if (vh.cls === "Attr0.0") {
            const a = await h.attribute(ref);
            if (a) { desc.attrs[a.name] = a.value; desc.attrTypes[a.name] = a.type; }
          } else if (vh.cls === "CoordVar") desc.isCoord = true;
          else if (vh.cls === "SDSVar") desc.isCoord = false;
        } else if (tag === DFTAG_SD) desc.dataRef = ref;
        else if (tag === DFTAG_SDD) desc.sddRef = ref;
        else if (tag === DFTAG_NT) desc.ntRef = ref;
        else if (tag === DFTAG_NDG || tag === DFTAG_SDG) { desc.ndgRef = ref; desc.ndgTag = tag; usedNDG.add(h.key(tag, ref)); }
      }
      if (desc.ndgRef) {
        // NDG lists the SDD / SD (and labels) if not found directly
        const u = await h.readElement(desc.ndgTag, desc.ndgRef);
        if (u) {
          const d = dv(u);
          for (let p = 0; p + 4 <= u.length; p += 4) {
            const tg = d.getUint16(p, false), rf = d.getUint16(p + 2, false);
            if (tg === DFTAG_SDD && !desc.sddRef) desc.sddRef = rf;
            if (tg === DFTAG_SD && !desc.dataRef) desc.dataRef = rf;
          }
        }
      }
      if (!desc.sddRef) continue; // not a real SDS
      const sdd = await parseSDD(h, desc.sddRef);
      if (!sdd) continue;
      desc.sdd = sdd;
      const ntU = await h.readElement(DFTAG_NT, desc.ntRef || sdd.ntRef);
      desc.ntCode = ntCodeFromNTElement(ntU);
      // dims: dim vgroups give sizes for unlimited dims (DimVal0.1 'Values' holds the size)
      desc.shape = sdd.dims.slice();
      desc.unlimited = [];
      for (let i = 0; i < desc.dimVGs.length && i < sdd.rank; i++) {
        const dg = desc.dimVGs[i];
        desc.unlimited[i] = dg.cls === "UDim0.0";
        const dimAttrs = {};
        for (let j = 0; j < dg.tags.length; j++) if (dg.tags[j] === DFTAG_VH) {
          const vh = await h.vdataHeader(dg.refs[j]);
          usedVH.add(dg.refs[j]);
          if (vh && vh.cls === "Attr0.0") { const a = await h.attribute(dg.refs[j]); if (a) dimAttrs[a.name] = a.value; }
          else if (vh && vh.cls === "DimVal0.1" && desc.unlimited[i]) {
            const c = await h.vdataColumns(vh, { charAsString: false });
            if (c[0] && c[0].values.length) desc.udimSize = c[0].values[0];
          }
        }
        if (Object.keys(dimAttrs).length) (desc.dimAttrs = desc.dimAttrs || {})[dg.name] = dimAttrs;
      }
      while (desc.dimNames.length < sdd.rank) desc.dimNames.push(`fakeDim${desc.dimNames.length}`);
      if (desc.isCoord === null) desc.isCoord = sdd.rank === 1 && desc.dimNames[0] === desc.name;
      desc.path = pathOf(DFTAG_NDG, desc.ndgRef || 0).concat(desc.ndgRef ? [] : pathOf(DFTAG_VG, desc.vgRef));
      if (!desc.path.length) desc.path = pathOf(DFTAG_VG, desc.vgRef);
      sdsList.push(desc);
    }

    // ---- DFSD fallback: NDG / SDG not covered by a Var vgroup ----
    let fakeDim = 0;
    const seenOffsets = new Set();
    for (const g of sdsList) { const dd = g.ndgRef ? h.dd(g.ndgTag || DFTAG_NDG, g.ndgRef) : null; if (dd) seenOffsets.add(dd.offset); }
    for (const tag of [DFTAG_NDG, DFTAG_SDG]) {
      for (const dd of h.byTag.get(tag) || []) {
        if (usedNDG.has(h.key(tag, dd.ref)) || seenOffsets.has(dd.offset)) continue;
        seenOffsets.add(dd.offset);
        const u = await h.readElement(tag, dd.ref);
        if (!u) continue;
        const d = dv(u); const m = {};
        for (let p = 0; p + 4 <= u.length; p += 4) m[d.getUint16(p, false)] = d.getUint16(p + 2, false);
        if (!m[DFTAG_SDD] || !m[DFTAG_SD]) continue;
        const sdd = await parseSDD(h, m[DFTAG_SDD]);
        if (!sdd) continue;
        // named as the HDF4 SD library names such data sets
        const desc = { name: `Data-Set-${dd.ref}`, dimNames: [], attrs: {}, attrTypes: {}, isCoord: false, dataRef: m[DFTAG_SD],
          sdd, shape: sdd.dims.slice(), unlimited: [], ndgRef: dd.ref, dfsd: true };
        desc.ntCode = ntCodeFromNTElement(await h.readElement(DFTAG_NT, sdd.ntRef));
        const strs = async (t) => (m[t] ? nulStrings(await h.readElement(t, m[t])) : []);
        const labels = await strs(DFTAG_SDL), units = await strs(DFTAG_SDU), fmts = await strs(DFTAG_SDF);
        if (labels[0]) desc.attrs.long_name = labels[0];
        if (units[0]) desc.attrs.units = units[0];
        if (fmts[0]) desc.attrs.format = fmts[0];
        desc.dimAttrs = {};
        for (let i = 0; i < sdd.rank; i++) {
          const dn = `fakeDim${fakeDim++}`;
          desc.dimNames.push(dn);
          const da = {};
          if (labels[i + 1]) da.long_name = labels[i + 1];
          if (units[i + 1]) da.units = units[i + 1];
          if (fmts[i + 1]) da.format = fmts[i + 1];
          if (Object.keys(da).length) desc.dimAttrs[dn] = da;
        }
        if (m[DFTAG_CAL]) {
          const c = await h.readElement(DFTAG_CAL, m[DFTAG_CAL]);
          if (c && c.length >= 32) {
            const cd = dv(c);
            desc.attrs.scale_factor = cd.getFloat64(0, false); desc.attrs.scale_factor_err = cd.getFloat64(8, false);
            desc.attrs.add_offset = cd.getFloat64(16, false); desc.attrs.add_offset_err = cd.getFloat64(24, false);
          }
        }
        const t = ntInfo(desc.ntCode);
        if (m[DFTAG_FV] && t) {
          const fv = await h.readElement(DFTAG_FV, m[DFTAG_FV]);
          if (fv && fv.length >= t.size) { const v = dv(fv)[t.get](0, t.little); desc.attrs._FillValue = t.big ? Number(v) : v; desc.attrTypes._FillValue = t.code; }
        }
        if (m[DFTAG_SDS]) {
          // scales: rank flag bytes then the values of each flagged scale
          const s = await h.readElement(DFTAG_SDS, m[DFTAG_SDS]);
          if (s) {
            const sd = dv(s); let p = sdd.rank; desc.dfsdScales = []; desc.scaleNt = [];
            for (let i = 0; i < sdd.rank; i++) {
              if (!s[i]) { desc.dfsdScales.push(null); desc.scaleNt.push(null); continue; }
              const stCode = ntCodeFromNTElement(await h.readElement(DFTAG_NT, sdd.scaleNtRefs[i] || sdd.ntRef));
              const st = ntInfo(stCode) || t;
              desc.scaleNt[i] = ntInfo(stCode) ? stCode : desc.ntCode;
              const arr = [];
              for (let k = 0; k < sdd.dims[i] && p + st.size <= s.length; k++, p += st.size) { const v = sd[st.get](p, st.little); arr.push(st.big ? Number(v) : v); }
              desc.dfsdScales.push(arr);
            }
          }
        }
        desc.path = pathOf(tag, dd.ref);
        sdsList.push(desc);
        // each dimension scale also becomes a 1-D coordinate data set (as the SD library shows it)
        if (desc.dfsdScales) desc.dfsdScales.forEach((sc, i) => {
          if (!sc) return;
          const dn = desc.dimNames[i];
          sdsList.push({ name: dn, dimNames: [dn], attrs: Object.assign({}, desc.dimAttrs[dn] || {}), attrTypes: {}, isCoord: true,
            shape: [sc.length], unlimited: [], ntCode: desc.scaleNt[i], inline: sc, path: desc.path });
        });
      }
    }

    // ---- dataset items ----
    const byName = new Map();
    for (const s of sdsList) if (s.isCoord) byName.set(s.name, s);
    const idCount = new Map();
    const dataCache = new Map();

    // Cheap shape: unlimited (record) dimensions take their length from the stored data.
    async function resolveShape(s) {
      const shape = s.shape.slice();
      if (!(s.unlimited && s.unlimited[0]) && shape[0] !== 0) return shape;
      const t = ntInfo(s.ntCode);
      const rowBytes = prod(shape.slice(1)) * (t ? t.size : 1);
      const dd = s.dataRef ? h.dd(DFTAG_SD, s.dataRef) : null;
      if (!dd) { shape[0] = s.udimSize || 0; return shape; }
      const sp = await h.specialInfo(DFTAG_SD, s.dataRef);
      if (sp && sp.code === SPECIAL_CHUNKED) {
        const d = dv(sp.hdr); const nd = d.getInt32(2 + 4 + 1 + 4 + 4 + 4 + 4 + 8, false);
        if (nd === shape.length) shape[0] = d.getInt32(2 + 4 + 1 + 4 + 4 + 4 + 4 + 8 + 4 + 4, false);
        return shape;
      }
      let len = dd.length;
      if (sp && sp.code === SPECIAL_LINKED) len = dv(sp.hdr).getInt32(2, false);
      else if (sp && sp.code === SPECIAL_COMP) len = dv(sp.hdr).getInt32(4, false);
      shape[0] = rowBytes > 0 ? Math.floor(len / rowBytes) : s.udimSize || 0;
      return shape;
    }

    async function loadSDS(s) {
      if (dataCache.has(s)) return dataCache.get(s);
      const p = (async () => {
        const t = ntInfo(s.ntCode);
        if (!t) throw new Error(`SDS "${s.name}" has an unsupported HDF number type (${s.ntCode}).`);
        const what = `SDS "${s.name}"`;
        const notes = [];
        let shape = await resolveShape(s);
        const fillAttr = s.attrs._FillValue;
        const fillNum = typeof fillAttr === "number" ? fillAttr : Array.isArray(fillAttr) && typeof fillAttr[0] === "number" ? fillAttr[0] : null;
        const fillBytes = fillNum !== null ? encodeValue(t, fillNum) : (DEFAULT_FILL[t.code] !== undefined && !t.big ? encodeValue(t, DEFAULT_FILL[t.code]) : null);
        let bytes = null; let noData = false;
        const sp = s.dataRef ? await h.specialInfo(DFTAG_SD, s.dataRef) : null;
        if (sp && sp.code === SPECIAL_CHUNKED) {
          const known = shape.map((x) => (x > 0 ? x : 0));
          if (prod(known) > MAX_VALUES) throw new Error(`${what} has ${prod(known)} values, too large for this browser tab. Use ${TOOL}.`);
          const r = await readChunked(h, sp, known, t, fillBytes, what);
          bytes = r.bytes; shape = r.shape;
          if (prod(shape) > MAX_VALUES) throw new Error(`${what} has ${prod(shape)} values, too large for this browser tab. Use ${TOOL}.`);
        } else {
          if (s.dataRef && h.has(DFTAG_SD, s.dataRef)) {
            const total = prod(shape);
            if (total > MAX_VALUES) throw new Error(`${what} has ${total} values, too large for this browser tab. Use ${TOOL}.`);
            const raw = await h.readElement(DFTAG_SD, s.dataRef, what);
            if (raw.length >= total * t.size) bytes = raw.subarray(0, total * t.size);
            else {
              bytes = new Uint8Array(total * t.size); fillPattern(bytes, fillBytes); bytes.set(raw);
              notes.push("Part of the array was never written; those values are the fill value.");
            }
          } else {
            const total = prod(shape);
            if (total > MAX_VALUES) throw new Error(`${what} has ${total} values, too large for this browser tab. Use ${TOOL}.`);
            bytes = new Uint8Array(total * t.size); fillPattern(bytes, fillBytes); noData = true;
            notes.push("No data were ever written to this SDS; every value is missing.");
          }
        }
        const total = prod(shape);
        return { t, shape, bytes, total, notes, noData };
      })();
      dataCache.set(s, p);
      p.catch(() => dataCache.delete(s));
      return p;
    }

    function convention(attrs) {
      const hasScale = typeof attrs.scale_factor === "number", hasOff = typeof attrs.add_offset === "number";
      if (!hasScale && !hasOff) return null;
      const sf = hasScale ? attrs.scale_factor : 1, off = hasOff ? attrs.add_offset : 0;
      const hdf4 = "scale_factor_err" in attrs || "add_offset_err" in attrs;
      return { sf, off, hdf4 };
    }

    async function physical(s) {
      if (s.inline) {
        const t = ntInfo(s.ntCode);
        return { values: t && !t.big ? t.arr.from(s.inline) : Float64Array.from(s.inline), shape: [s.inline.length], notes: ["Dimension scale values."] };
      }
      const L = await loadSDS(s);
      const { t } = L;
      const notes = L.notes.slice();
      if (t.code === 4) {
        // char data: strings along the last dimension
        const last = L.shape.length ? L.shape[L.shape.length - 1] : L.total;
        const outShape = L.shape.length > 1 ? L.shape.slice(0, -1) : [1];
        const n = prod(outShape); const vals = new Array(n);
        for (let i = 0; i < n; i++) vals[i] = trimNul(latin1Full(L.bytes, i * last, (i + 1) * last));
        notes.push("Character data: each string runs along the last dimension.");
        return { values: vals, shape: outShape, notes, strings: true };
      }
      let raw = decodeRaw(L.bytes, t, L.total);
      if (t.big) {
        let big = false; for (let i = 0; i < raw.length; i++) if (Math.abs(raw[i]) > 9007199254740992) { big = true; break; }
        notes.push(big ? "64-bit integers converted to float64; some exceed 2^53 and lost precision." : "64-bit integers converted to float64.");
      }
      const a = s.attrs;
      const fill = typeof a._FillValue === "number" ? a._FillValue : Array.isArray(a._FillValue) ? a._FillValue[0] : null;
      let vr = null;
      const vrAttr = a.valid_range;
      const sameType = (nm) => s.attrTypes[nm] === undefined || s.attrTypes[nm] === t.code;
      if (Array.isArray(vrAttr) && vrAttr.length === 2 && vrAttr[0] <= vrAttr[1] && sameType("valid_range")) vr = [vrAttr[0], vrAttr[1]];
      else {
        const lo = typeof a.valid_min === "number" && sameType("valid_min") ? a.valid_min : -Infinity;
        const hi = typeof a.valid_max === "number" && sameType("valid_max") ? a.valid_max : Infinity;
        if (lo !== -Infinity || hi !== Infinity) vr = [lo, hi];
      }
      const conv = convention(a);
      const needFloat = L.noData || fill !== null || vr || conv;
      if (!needFloat) return { values: raw, shape: L.shape, notes };
      let out;
      if (t.code === 6 || t.code === 24 || t.code === 25 || t.big) out = raw instanceof Float64Array ? raw : Float64Array.from(raw);
      else out = raw instanceof Float32Array ? raw : new Float32Array(raw.length);
      let nFill = 0, nRange = 0;
      const isF = t.float;
      const sf = conv ? conv.sf : 1, off = conv ? conv.off : 0;
      for (let i = 0; i < raw.length; i++) {
        const v = raw[i];
        if (L.noData) { out[i] = NaN; continue; }
        if (fill !== null && (v === fill || (isF && t.code === 5 && Math.fround(fill) === v))) { out[i] = NaN; nFill++; continue; }
        if (isF && Number.isNaN(v)) { out[i] = NaN; continue; }
        if (vr && (v < vr[0] || v > vr[1])) { out[i] = NaN; nRange++; continue; }
        out[i] = conv ? (conv.hdf4 ? sf * (v - off) : v * sf + off) : v;
      }
      if (fill !== null && !L.noData) notes.push(`_FillValue ${fill} → NaN (${nFill} value${nFill === 1 ? "" : "s"}).`);
      if (vr && !L.noData) notes.push(`Values outside valid range [${vr[0]}, ${vr[1]}] (stored units) → NaN (${nRange} value${nRange === 1 ? "" : "s"}).`);
      if (conv) {
        if (conv.hdf4) notes.push(`Applied HDF4/MODIS calibration convention (scale_factor_err/add_offset_err present): value = scale_factor × (stored − add_offset), scale_factor=${sf}, add_offset=${off}.`);
        else notes.push(`Applied CF convention: value = stored × scale_factor + add_offset, scale_factor=${sf}, add_offset=${off}.`);
      }
      return { values: out, shape: L.shape, notes };
    }

    const physCache = new Map();
    function physOnce(s) {
      if (!physCache.has(s)) { const p = physical(s); physCache.set(s, p); p.catch(() => physCache.delete(s)); }
      return physCache.get(s);
    }

    for (const s of sdsList) {
      const t = ntInfo(s.ntCode);
      let id = `hdf4:${s.path.length ? s.path.join("/") + "/" : ""}${s.name}`;
      if (idCount.has(id)) { idCount.set(id, idCount.get(id) + 1); id += `#${idCount.get(id)}`; } else idCount.set(id, 1);
      const attrs = {};
      for (const [k, v] of Object.entries(s.attrs)) attrs[k] = jsonable(v);
      if (s.dimAttrs) attrs._dimension_attributes = jsonable(s.dimAttrs);
      const isChar = t && t.code === 4;
      const shape = s.shape.slice();
      const label = (s.path.length ? s.path.join(" / ") + " / " : "") + s.name + (s.attrs.long_name && s.attrs.long_name !== s.name ? ` (${s.attrs.long_name})` : "");
      const item = {
        kind: "dataset", id, name: s.name, label,
        shape: isChar ? (shape.length > 1 ? shape.slice(0, -1) : [1]) : shape,
        dims: isChar ? (shape.length > 1 ? s.dimNames.slice(0, -1) : ["string"]) : s.dimNames.slice(),
        dtype: t ? t.name : `nt${s.ntCode}`,
        units: typeof s.attrs.units === "string" ? s.attrs.units : undefined,
        attrs, isCoordinate: !!s.isCoord, numeric: !isChar, flipY: false,
        read: async () => {
          const P = await physOnce(s);
          const dims = P.strings ? item.dims.slice() : s.dimNames.slice();
          const coords = [];
          const notes = P.notes.slice();
          for (let i = 0; i < P.shape.length; i++) {
            let c = null;
            if (!P.strings || i < dims.length) {
              const cv = byName.get(dims[i]);
              if (cv && cv !== s && !P.strings) {
                try {
                  const C = await physOnce(cv);
                  if (!C.strings && C.values.length === P.shape[i]) c = Array.from(C.values);
                } catch (e) { notes.push(`Could not read dimension scale "${dims[i]}": ${e.message}`); }
              } else if (cv === s) c = null;
              if (!c && s.dfsdScales && s.dfsdScales[i] && s.dfsdScales[i].length === P.shape[i]) c = s.dfsdScales[i];
            }
            coords.push(c);
          }
          if (coords.some((c) => c)) notes.push("Coordinates taken from HDF4 dimension scales.");
          return { values: P.values, shape: P.shape.slice(), dims, coords, notes };
        },
      };
      if (s.unlimited && s.unlimited[0]) {
        try { const sh = await resolveShape(s); item.shape = isChar ? (sh.length > 1 ? sh.slice(0, -1) : [1]) : sh; }
        catch (e) { /* keep SDD shape */ }
      }
      items.push(item);
    }

    // ---- standalone Vdatas → tables ----
    let tcount = 0;
    for (const dd of h.byTag.get(DFTAG_VH) || []) {
      if (usedVH.has(dd.ref)) continue;
      const vh = await h.vdataHeader(dd.ref);
      if (!vh || INTERNAL_VS.test(vh.cls) || !vh.fields.length) continue;
      if (vh.nvert * vh.fields.reduce((a, f) => a + Math.max(1, f.order), 0) > MAX_VALUES) {
        items.push({ kind: "table", id: `hdf4:vdata:${dd.ref}`, name: vh.name || `Vdata_${dd.ref}`, label: `Vdata ${vh.name}`, rowCount: vh.nvert,
          read: async () => { throw new Error(`Vdata "${vh.name}" is too large for this browser tab. Use ${TOOL}.`); } });
        continue;
      }
      const path = pathOf(DFTAG_VH, dd.ref);
      const nm = vh.name || `Vdata_${dd.ref}`;
      tcount++;
      items.push({
        kind: "table", id: `hdf4:vdata:${path.concat([nm]).join("/")}#${dd.ref}`, name: nm,
        label: `${path.length ? path.join(" / ") + " / " : ""}${nm}${vh.cls ? ` [${vh.cls}]` : ""} (Vdata)`, rowCount: vh.nvert,
        read: async () => {
          const cols = await h.vdataColumns(vh, { charAsString: true });
          const fields = [];
          for (const c of cols) {
            if (c.isChar || c.order === 1) fields.push(c.name);
            else if (c.order <= 32) for (let k = 0; k < c.order; k++) fields.push(`${c.name}[${k}]`);
            else fields.push(c.name);
          }
          const rows = [];
          for (let r = 0; r < vh.nvert; r++) {
            const row = {};
            for (const c of cols) {
              if (c.isChar) row[c.name] = c.values[r];
              else if (c.order === 1) row[c.name] = c.values[r];
              else if (c.order <= 32) for (let k = 0; k < c.order; k++) row[`${c.name}[${k}]`] = c.values[r * c.order + k];
              else row[c.name] = c.values.slice(r * c.order, (r + 1) * c.order).join(" ");
            }
            rows.push(row);
          }
          return { fields, rows, totalRows: vh.nvert };
        },
      });
    }

    // ---- metadata ----
    for (const [k, v] of Object.entries(globalAttrs)) metadata[k] = jsonable(v);
    metadata.HDF4_file_info = info;
    const headerParts = [];
    const metaRe = /^(StructMetadata|CoreMetadata|ArchiveMetadata|ProductMetadata|coremetadata|archivemetadata|productmetadata)(\.\d+)?$/i;
    const groups = {};
    for (const [k, v] of Object.entries(globalAttrs)) {
      if (typeof v !== "string") continue;
      const m = k.match(metaRe);
      if (!m) continue;
      const base = m[1];
      (groups[base] = groups[base] || []).push([m[2] ? parseInt(m[2].slice(1), 10) : 0, v]);
    }
    for (const [base, parts] of Object.entries(groups)) {
      parts.sort((a, b) => a[0] - b[0]);
      headerParts.push(`===== ${base} =====\n${parts.map((p) => p[1]).join("")}`);
    }
    const isEOS = Object.keys(groups).some((g) => /^StructMetadata$/i.test(g));
    info.hdfeos = isEOS;
    if (isEOS) notesGlobal.push("HDF-EOS2 file: data fields are read as plain SDSs; grid/swath geolocation computed from StructMetadata projections is not generated.");
    const nRIG = (h.byTag.get(306) || []).length + vgs.filter((g) => g.cls === "RI0.0").length;
    if (nRIG) notesGlobal.push(`File also contains ${nRIG} raster image(s) (GR/RIG interface), which this reader does not list.`);
    info.counts = { sds: sdsList.length, vdataTables: tcount, vgroups: vgs.length, dataDescriptors: h.dds.size };
    if (notesGlobal.length) info.notes = notesGlobal;

    const summary = [`HDF4 file ${file.name}: ${sdsList.length} SDS, ${tcount} Vdata table(s).`];
    for (const s of sdsList) summary.push(`  ${s.isCoord ? "[coord] " : ""}${s.name}(${s.dimNames.map((d, i) => `${d}=${s.shape[i] || "unlimited"}`).join(", ")}) ${ntInfo(s.ntCode) ? ntInfo(s.ntCode).name : s.ntCode}`);
    const otherGlobals = Object.entries(globalAttrs).filter(([k]) => !metaRe.test(k));
    if (otherGlobals.length) { summary.push("Global attributes:"); for (const [k, v] of otherGlobals) summary.push(`  ${k} = ${Array.isArray(v) ? v.join(", ") : v}`); }
    const headerText = summary.join("\n") + (headerParts.length ? "\n\n" + headerParts.join("\n\n") : "");

    return { format: isEOS ? "HDF4 (HDF-EOS2)" : "HDF4", metadata, headerText, items };
  }

  R.hdf4 = {
    extensions: [".hdf", ".h4", ".hdf4", ".he4"],
    sniff,
    read,
  };
})();
