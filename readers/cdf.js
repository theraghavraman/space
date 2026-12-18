/* NASA CDF (Common Data Format) reader for the SPACE viewer.
 * Plain browser script. Parses the CDF v2.x / v3.x internal format directly:
 * CDR, GDR, rVDR/zVDR, VXR/VVR/CVVR, ADR/AgrEDR/AzEDR, CCR/CPR, SPR-less sparse records.
 * Supports big/little endian (and VAX/Alpha-VMS float) encodings, row/column majority,
 * GZIP and RLE compression (per variable and whole file).
 */
(function () {
  "use strict";
  const R = (window.SpaceReaders = window.SpaceReaders || {});

  const MAX_FILE_BYTES = 400 * 1024 * 1024;
  const MAX_VALUES = 60000000;
  const CFG = { wholeFileLimit: 48 * 1024 * 1024 }; // read smaller files in one go; larger ones in cached 1 MB blocks
  const TOOL_HINT = "Use cdflib (Python) or the NASA CDF tools (cdfdump/cdfconvert).";

  const NATIVE_LE = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;

  // ---------------------------------------------------------------- constants
  const TYPE_NAMES = {
    1: "CDF_INT1", 2: "CDF_INT2", 4: "CDF_INT4", 8: "CDF_INT8",
    11: "CDF_UINT1", 12: "CDF_UINT2", 14: "CDF_UINT4",
    21: "CDF_REAL4", 22: "CDF_REAL8", 31: "CDF_EPOCH", 32: "CDF_EPOCH16", 33: "CDF_TIME_TT2000",
    41: "CDF_BYTE", 44: "CDF_FLOAT", 45: "CDF_DOUBLE", 51: "CDF_CHAR", 52: "CDF_UCHAR",
  };
  const TYPE_SIZE = { 1: 1, 2: 2, 4: 4, 8: 8, 11: 1, 12: 2, 14: 4, 21: 4, 22: 8, 31: 8, 32: 16, 33: 8, 41: 1, 44: 4, 45: 8, 51: 1, 52: 1 };
  const ENCODINGS = {
    1: "NETWORK", 2: "SUN", 3: "VAX", 4: "DECSTATION", 5: "SGi", 6: "IBMPC", 7: "IBMRS", 8: "HOST", 9: "PPC",
    11: "HP", 12: "NeXT", 13: "ALPHAOSF1", 14: "ALPHAVMSd", 15: "ALPHAVMSg", 16: "ALPHAVMSi", 17: "ARM_LITTLE", 18: "ARM_BIG",
  };
  const LITTLE_ENDIAN_ENCODINGS = new Set([3, 4, 6, 8, 13, 14, 15, 16, 17]); // 8 = HOST (assume little-endian)
  const COMPRESSION_NAMES = { 0: "none", 1: "RLE", 2: "Huffman", 3: "Adaptive Huffman", 5: "GZIP" };
  const SCOPE_NAMES = { 1: "global", 2: "variable", 3: "global", 4: "variable" };

  function isTimeType(t) { return t === 31 || t === 32 || t === 33; }
  function isCharType(t) { return t === 51 || t === 52; }

  // ---------------------------------------------------------------- byte sources
  function memSource(buf) {
    return {
      size: buf.length,
      async read(off, len) {
        if (off < 0 || len < 0 || off + len > buf.length) throw new Error("This CDF file is truncated or corrupt (a record points past the end of the file).");
        return buf.subarray(off, off + len);
      },
    };
  }

  function blockSource(file) {
    const BLOCK = 1 << 20;
    const MAX_BLOCKS = 48;
    const cache = new Map();
    const size = file.size;
    async function block(i) {
      let b = cache.get(i);
      if (b) { cache.delete(i); cache.set(i, b); return b; }
      const a = i * BLOCK;
      b = new Uint8Array(await file.slice(a, Math.min(size, a + BLOCK)).arrayBuffer());
      cache.set(i, b);
      if (cache.size > MAX_BLOCKS) cache.delete(cache.keys().next().value);
      return b;
    }
    return {
      size,
      async read(off, len) {
        if (off < 0 || len < 0 || off + len > size) throw new Error("This CDF file is truncated or corrupt (a record points past the end of the file).");
        if (len > 4 * BLOCK) return new Uint8Array(await file.slice(off, off + len).arrayBuffer());
        const b0 = Math.floor(off / BLOCK), b1 = Math.floor((off + len - 1) / BLOCK);
        if (len === 0) return new Uint8Array(0);
        if (b0 === b1) { const b = await block(b0); const s = off - b0 * BLOCK; return b.subarray(s, s + len); }
        const out = new Uint8Array(len);
        let pos = 0;
        for (let i = b0; i <= b1; i++) {
          const b = await block(i);
          const s = i === b0 ? off - b0 * BLOCK : 0;
          const e = i === b1 ? off + len - b1 * BLOCK : b.length;
          out.set(b.subarray(s, e), pos);
          pos += e - s;
        }
        return out;
      },
    };
  }

  // ---------------------------------------------------------------- big-endian header helpers
  function u32(b, p) { return ((b[p] << 24) >>> 0) + (b[p + 1] << 16) + (b[p + 2] << 8) + b[p + 3]; }
  function i32(b, p) { return (b[p] << 24) | (b[p + 1] << 16) | (b[p + 2] << 8) | b[p + 3]; }
  function i64(b, p) {
    const hi = i32(b, p), lo = u32(b, p + 4);
    return hi * 4294967296 + lo;
  }
  function cstr(b, p, n) {
    let e = p;
    const end = Math.min(b.length, p + n);
    while (e < end && b[e] !== 0) e++;
    return latin1(b.subarray(p, e));
  }
  function latin1(bytes) {
    let s = "";
    for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192));
    return s;
  }
  let utf8Decoder = null;
  function decodeText(bytes) {
    // ASCII fast path, UTF-8 otherwise (CDF 3.8+ allows UTF-8 in CHAR/UCHAR)
    let ascii = true;
    for (let i = 0; i < bytes.length; i++) if (bytes[i] > 127) { ascii = false; break; }
    if (ascii) return latin1(bytes);
    if (!utf8Decoder && typeof TextDecoder !== "undefined") utf8Decoder = new TextDecoder("utf-8", { fatal: false });
    return utf8Decoder ? utf8Decoder.decode(bytes) : latin1(bytes);
  }

  // ---------------------------------------------------------------- VAX floating point
  function vaxF(b, p) {
    const w0 = b[p] | (b[p + 1] << 8), w1 = b[p + 2] | (b[p + 3] << 8);
    const s = w0 >> 15, e = (w0 >> 7) & 0xff, f = ((w0 & 0x7f) * 65536) + w1;
    if (e === 0) return s ? NaN : 0;
    const v = (1 + f / 8388608) * Math.pow(2, e - 129);
    return s ? -v : v;
  }
  function vaxD(b, p) {
    const w0 = b[p] | (b[p + 1] << 8), w1 = b[p + 2] | (b[p + 3] << 8);
    const w2 = b[p + 4] | (b[p + 5] << 8), w3 = b[p + 6] | (b[p + 7] << 8);
    const s = w0 >> 15, e = (w0 >> 7) & 0xff;
    if (e === 0) return s ? NaN : 0;
    const f = (((w0 & 0x7f) * 65536 + w1) * 4294967296) + (w2 * 65536 + w3); // 55 bits (rounded to double)
    const v = (1 + f / 36028797018963968) * Math.pow(2, e - 129);
    return s ? -v : v;
  }
  function vaxG(b, p) {
    const w0 = b[p] | (b[p + 1] << 8), w1 = b[p + 2] | (b[p + 3] << 8);
    const w2 = b[p + 4] | (b[p + 5] << 8), w3 = b[p + 6] | (b[p + 7] << 8);
    const s = w0 >> 15, e = (w0 >> 4) & 0x7ff;
    if (e === 0) return s ? NaN : 0;
    const f = (((w0 & 0xf) * 65536 + w1) * 4294967296) + (w2 * 65536 + w3); // 52 bits
    const v = (1 + f / 4503599627370496) * Math.pow(2, e - 1025);
    return s ? -v : v;
  }

  // ---------------------------------------------------------------- time conversions
  const EPOCH0_MS = 62167219200000; // ms between 0000-01-01 and 1970-01-01 (proleptic Gregorian)
  function pad(n, w) { let s = String(n); while (s.length < w) s = "0" + s; return s; }
  function isoFromUnixSeconds(sec, fracStr, leap) {
    // sec: integer seconds since 1970 (UTC, no leap seconds). fracStr digits after the point.
    const d = new Date(sec * 1000);
    if (isNaN(d.getTime())) return null;
    const y = d.getUTCFullYear();
    let ys = y >= 0 && y <= 9999 ? pad(y, 4) : (y < 0 ? "-" : "+") + pad(Math.abs(y), 6);
    const ss = leap ? 60 : d.getUTCSeconds();
    return ys + "-" + pad(d.getUTCMonth() + 1, 2) + "-" + pad(d.getUTCDate(), 2) + "T" + pad(d.getUTCHours(), 2) + ":" +
      pad(d.getUTCMinutes(), 2) + ":" + pad(ss, 2) + (fracStr ? "." + fracStr : "") + "Z";
  }
  function epochToIso(ms) {
    if (!isFinite(ms) || ms === -1e31 || ms <= -1e30) return null;
    const m = Math.floor(ms);
    const unixMs = m - EPOCH0_MS;
    const sec = Math.floor(unixMs / 1000);
    return isoFromUnixSeconds(sec, pad(unixMs - sec * 1000, 3));
  }
  function epoch16ToIso(secs, ps) {
    if (!isFinite(secs) || !isFinite(ps) || secs === -1e31 || secs <= -1e30) return null;
    const s = Math.floor(secs);
    let p = Math.round(ps);
    if (p < 0) p = 0;
    if (p > 999999999999) p = 999999999999;
    return isoFromUnixSeconds(s - EPOCH0_MS / 1000, pad(p, 12));
  }

  // Leap-second table (CDFLeapSeconds.txt): year, month, day, TAI-UTC, drift MJD, drift rate
  const LEAP_TABLE = [
    [1960, 1, 1, 1.4178180, 37300.0, 0.001296], [1961, 1, 1, 1.4228180, 37300.0, 0.001296],
    [1961, 8, 1, 1.3728180, 37300.0, 0.001296], [1962, 1, 1, 1.8458580, 37665.0, 0.0011232],
    [1963, 11, 1, 1.9458580, 37665.0, 0.0011232], [1964, 1, 1, 3.2401300, 38761.0, 0.001296],
    [1964, 4, 1, 3.3401300, 38761.0, 0.001296], [1964, 9, 1, 3.4401300, 38761.0, 0.001296],
    [1965, 1, 1, 3.5401300, 38761.0, 0.001296], [1965, 3, 1, 3.6401300, 38761.0, 0.001296],
    [1965, 7, 1, 3.7401300, 38761.0, 0.001296], [1965, 9, 1, 3.8401300, 38761.0, 0.001296],
    [1966, 1, 1, 4.3131700, 39126.0, 0.002592], [1968, 2, 1, 4.2131700, 39126.0, 0.002592],
    [1972, 1, 1, 10], [1972, 7, 1, 11], [1973, 1, 1, 12], [1974, 1, 1, 13], [1975, 1, 1, 14], [1976, 1, 1, 15],
    [1977, 1, 1, 16], [1978, 1, 1, 17], [1979, 1, 1, 18], [1980, 1, 1, 19], [1981, 7, 1, 20], [1982, 7, 1, 21],
    [1983, 7, 1, 22], [1985, 7, 1, 23], [1988, 1, 1, 24], [1990, 1, 1, 25], [1991, 1, 1, 26], [1992, 7, 1, 27],
    [1993, 7, 1, 28], [1994, 7, 1, 29], [1996, 1, 1, 30], [1997, 7, 1, 31], [1999, 1, 1, 32], [2006, 1, 1, 33],
    [2009, 1, 1, 34], [2012, 7, 1, 35], [2015, 7, 1, 36], [2017, 1, 1, 37],
  ];
  const NERA1 = 14; // first post-1972 entry
  const BIL = 1000000000n;
  const TT_SHIFT = 32184000000n - 946728000n * BIL; // tt2000 = (U + dat)*1e9 + TT_SHIFT
  let POST72 = null;
  function post72() {
    if (POST72) return POST72;
    POST72 = [];
    for (let i = NERA1; i < LEAP_TABLE.length; i++) {
      const [y, m, d, o] = LEAP_TABLE[i];
      const u = BigInt(Date.UTC(y, m - 1, d) / 1000);
      POST72.push({ u, o: BigInt(o), e: (u + BigInt(o)) * BIL }); // e: TAI-like ns at the entry start
    }
    return POST72;
  }
  // TAI-UTC (seconds) for a UTC calendar day before 1972, as the CDF library computes it
  function datPre72(y, m, d) {
    const mm = 12 * y + m;
    let j = -1;
    for (let i = NERA1 - 1; i >= 0; i--) if (mm >= 12 * LEAP_TABLE[i][0] + LEAP_TABLE[i][1]) { j = i; break; }
    if (j < 0) return 0;
    const e = LEAP_TABLE[j];
    const jd = Date.UTC(y, m - 1, d) / 86400000 + 2440588; // Julian day number at noon of that date
    return e[3] + ((jd - 2400000.5) - e[4]) * e[5];
  }
  function tt2000ToIso(tt) {
    if (tt === -9223372036854775808n || tt === -9223372036854775807n) return null; // fill / pad
    const T = tt - TT_SHIFT; // (U + dat) in ns
    const P = post72();
    let U, leap = false;
    if (T >= P[0].e) {
      let i = P.length - 1;
      while (i > 0 && T < P[i].e) i--;
      if (i + 1 < P.length && T >= P[i + 1].e - BIL) {
        // inside an inserted leap second: 23:59:60.x on the day before the next entry
        const frac = T - (P[i + 1].e - BIL);
        return fmtNs((P[i + 1].u - 1n) * BIL + frac, true);
      }
      U = T - P[i].o * BIL;
    } else {
      // before 1972: fractional, drifting TAI-UTC; iterate on the UTC day
      let dat = 0;
      for (let k = 0; k < 4; k++) {
        const guess = T - BigInt(Math.trunc(dat * 1e9));
        const ms = Number(guess / 1000000n);
        const dd = new Date(ms);
        const nd = datPre72(dd.getUTCFullYear(), dd.getUTCMonth() + 1, dd.getUTCDate());
        if (nd === dat && k > 0) break;
        dat = nd;
      }
      U = T - BigInt(Math.trunc(dat * 1e9));
      // the 0.1 s gap just before 1972-01-01 (TAI-UTC jumped to 10 s): the CDF library uses 1971-12-31's offset
      if (U >= 63072000n * BIL) U = T - BigInt(Math.trunc(datPre72(1971, 12, 31) * 1e9));
    }
    return fmtNs(U, leap);
  }
  function fmtNs(U, leap) {
    let sec = U / BIL;
    let ns = U - sec * BIL;
    if (ns < 0n) { ns += BIL; sec -= 1n; }
    return isoFromUnixSeconds(Number(sec), pad(Number(ns), 9), leap);
  }

  // ---------------------------------------------------------------- value decoding
  function makeDecoder(encoding) {
    const le = LITTLE_ENDIAN_ENCODINGS.has(encoding);
    let f4 = null, f8 = null;
    if (encoding === 3 || encoding === 14) { f4 = vaxF; f8 = vaxD; }
    else if (encoding === 15) { f4 = vaxF; f8 = vaxG; }
    return { le, f4, f8 };
  }

  function typedFast(Ctor, u8, n, size, le) {
    if (le === NATIVE_LE) return new Ctor(u8.slice(0, n * size).buffer);
    return null;
  }

  // Decode n values (strings count as one value each, numElems chars) from bytes u8.
  // Returns {values, dtype}; times become ISO strings (null for fill/pad sentinels).
  function decodeValues(u8, type, n, numElems, dec) {
    const le = dec.le;
    const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    let out, i;
    switch (type) {
      case 1: case 41: return { values: new Int8Array(u8.slice(0, n).buffer), dtype: "int8" };
      case 11: return { values: u8.slice(0, n), dtype: "uint8" };
      case 2:
        out = typedFast(Int16Array, u8, n, 2, le);
        if (!out) { out = new Int16Array(n); for (i = 0; i < n; i++) out[i] = dv.getInt16(i * 2, le); }
        return { values: out, dtype: "int16" };
      case 12:
        out = typedFast(Uint16Array, u8, n, 2, le);
        if (!out) { out = new Uint16Array(n); for (i = 0; i < n; i++) out[i] = dv.getUint16(i * 2, le); }
        return { values: out, dtype: "uint16" };
      case 4:
        out = typedFast(Int32Array, u8, n, 4, le);
        if (!out) { out = new Int32Array(n); for (i = 0; i < n; i++) out[i] = dv.getInt32(i * 4, le); }
        return { values: out, dtype: "int32" };
      case 14:
        out = typedFast(Uint32Array, u8, n, 4, le);
        if (!out) { out = new Uint32Array(n); for (i = 0; i < n; i++) out[i] = dv.getUint32(i * 4, le); }
        return { values: out, dtype: "uint32" };
      case 8: {
        out = new Float64Array(n);
        let big = false;
        for (i = 0; i < n; i++) {
          const v = dv.getBigInt64(i * 8, le);
          if (v > 9007199254740992n || v < -9007199254740992n) big = true;
          out[i] = Number(v);
        }
        return { values: out, dtype: "int64", big };
      }
      case 21: case 44:
        if (dec.f4) { out = new Float32Array(n); for (i = 0; i < n; i++) out[i] = dec.f4(u8, i * 4); }
        else {
          out = typedFast(Float32Array, u8, n, 4, le);
          if (!out) { out = new Float32Array(n); for (i = 0; i < n; i++) out[i] = dv.getFloat32(i * 4, le); }
        }
        return { values: out, dtype: "float32" };
      case 22: case 45:
        out = readF64(u8, dv, n, dec);
        return { values: out, dtype: "float64" };
      case 31: {
        const raw = readF64(u8, dv, n, dec);
        out = new Array(n);
        for (i = 0; i < n; i++) out[i] = epochToIso(raw[i]);
        return { values: out, dtype: "datetime", raw };
      }
      case 32: {
        const raw = readF64(u8, dv, 2 * n, dec);
        out = new Array(n);
        for (i = 0; i < n; i++) out[i] = epoch16ToIso(raw[2 * i], raw[2 * i + 1]);
        return { values: out, dtype: "datetime", raw };
      }
      case 33: {
        out = new Array(n);
        const raw = new Array(n);
        for (i = 0; i < n; i++) { const v = dv.getBigInt64(i * 8, le); raw[i] = v; out[i] = tt2000ToIso(v); }
        return { values: out, dtype: "datetime", raw };
      }
      case 51: case 52: {
        out = new Array(n);
        const w = Math.max(1, numElems);
        for (i = 0; i < n; i++) {
          const s = i * w;
          let e = s;
          while (e < s + w && u8[e] !== 0) e++; // cut at the first NUL
          out[i] = decodeText(u8.subarray(s, e));
        }
        return { values: out, dtype: "string" };
      }
      default:
        throw new Error("Unsupported CDF data type " + type + ".");
    }
  }
  function readF64(u8, dv, n, dec) {
    let out, i;
    if (dec.f8) { out = new Float64Array(n); for (i = 0; i < n; i++) out[i] = dec.f8(u8, i * 8); return out; }
    out = typedFast(Float64Array, u8, n, 8, dec.le);
    if (!out) { out = new Float64Array(n); for (i = 0; i < n; i++) out[i] = dv.getFloat64(i * 8, dec.le); }
    return out;
  }

  // Default pad values (as the CDF library / cdflib use them)
  function defaultPad(type, numElems) {
    switch (type) {
      case 1: case 41: return -127;
      case 2: return -32767;
      case 4: return -2147483647;
      case 8: return -9223372036854775807;
      case 11: return 254;
      case 12: return 65534;
      case 14: return 4294967294;
      case 21: case 44: case 22: case 45: return -1e30;
      case 31: return epochToIso(0);
      case 32: return epoch16ToIso(0, 0);
      case 33: return null;
      case 51: case 52: return " ".repeat(Math.max(1, numElems));
      default: return 0;
    }
  }

  // ---------------------------------------------------------------- decompression
  function rleDecode(data) {
    // CDF RLE: a zero byte is followed by a count; (count + 1) zero bytes.
    let n = 0;
    for (let i = 0; i < data.length; i++) { if (data[i] === 0) { n += data[i + 1] + 1; i++; } else n++; }
    const out = new Uint8Array(n);
    let o = 0;
    for (let i = 0; i < data.length; i++) {
      if (data[i] === 0) { o += data[i + 1] + 1; i++; } else out[o++] = data[i];
    }
    return out;
  }
  async function decompress(ctx, cType, data, what) {
    if (cType === 1) return rleDecode(data);
    if (cType === 5) {
      if (!ctx || typeof ctx.fflate !== "function") throw new Error("This CDF uses GZIP compression but no decompressor is available.");
      const ff = await ctx.fflate();
      try {
        if (data[0] === 0x1f && data[1] === 0x8b) return ff.gunzipSync(data);
        return ff.decompressSync(data);
      } catch (e) {
        throw new Error("Could not decompress GZIP data in " + what + " (" + (e && e.message ? e.message : e) + ").");
      }
    }
    throw new Error(what + " uses " + (COMPRESSION_NAMES[cType] || "unknown (" + cType + ")") +
      " compression, which this reader does not support. " + TOOL_HINT);
  }

  // ---------------------------------------------------------------- the parser
  async function openCDF(file, ctx) {
    let src = file.size <= CFG.wholeFileLimit ? memSource(new Uint8Array(await file.arrayBuffer())) : blockSource(file);
    if (src.size < 16) throw new Error("This file is too small to be a CDF file.");
    const magic = await src.read(0, 8);
    const m1 = u32(magic, 0), m2 = u32(magic, 4);
    let v3;
    if (m1 === 0xcdf30001) v3 = true;
    else if (m1 === 0xcdf26002 || m1 === 0x0000ffff) v3 = false;
    else throw new Error("This is not a NASA CDF file (unrecognised magic number). If it is netCDF, open it with the netCDF reader.");
    const L = v3 ? 8 : 4; // size of offsets / record-size fields
    const HDR = L + 4;
    const off = (b, p) => (v3 ? i64(b, p) : i32(b, p));

    const info = { fileCompressed: false, fileCompression: "none" };
    async function readRec(o, minLen) {
      const hd = await src.read(o, HDR);
      const size = v3 ? i64(hd, 0) : u32(hd, 0);
      if (size < HDR || o + size > src.size) throw new Error("This CDF file is truncated or corrupt (bad record size at byte " + o + ").");
      const len = minLen ? Math.min(size, minLen) : size;
      return { b: await src.read(o, len), size, type: i32(hd, L) };
    }

    if (m2 === 0xcccc0001) {
      // whole-file compression: CCR at byte 8, decompressed data replaces bytes 8..
      const ccr = await readRec(8);
      if (ccr.type !== 10) throw new Error("Compressed CDF without a valid CCR record.");
      const cprOff = off(ccr.b, HDR);
      const uSize = v3 ? i64(ccr.b, HDR + 8) : u32(ccr.b, HDR + 4);
      const dataStart = v3 ? 32 : 20;
      const cpr = await readRec(cprOff);
      const cType = i32(cpr.b, HDR);
      if (uSize + 8 > MAX_FILE_BYTES * 2) throw new Error("This compressed CDF expands to " + Math.round(uSize / 1048576) + " MB, too large for this browser tab. " + TOOL_HINT);
      const dec = await decompress(ctx, cType, ccr.b.subarray(dataStart), "this file");
      const whole = new Uint8Array(dec.length + 8);
      whole.set(magic.subarray(0, 4), 0);
      whole[4] = 0; whole[5] = 0; whole[6] = 0xff; whole[7] = 0xff;
      whole.set(dec, 8);
      src = memSource(whole);
      info.fileCompressed = true;
      info.fileCompression = COMPRESSION_NAMES[cType] || String(cType);
    } else if (m2 !== 0x0000ffff) {
      throw new Error("This CDF file has an unrecognised header (second magic number).");
    }

    // ---- CDR
    const cdr = await readRec(8);
    if (cdr.type !== 1) throw new Error("This CDF file is corrupt (no CDR record at byte 8).");
    const cb = cdr.b;
    const gdrOff = off(cb, HDR);
    const p = HDR + L;
    const version = i32(cb, p), release = i32(cb, p + 4), encoding = i32(cb, p + 8), flags = i32(cb, p + 12);
    const increment = i32(cb, p + 24);
    const copyright = cstr(cb, p + 36, cdr.size - (p + 36)).trim();
    const rowMajor = (flags & 1) === 1;
    const singleFile = (flags & 2) === 2;
    const post25 = v3 || (version === 2 && release >= 5) || version > 2;
    if (!singleFile) throw new Error("This is a multi-file CDF (the header file plus .v0/.z0 files), which this reader does not support. Convert it to single-file format with the NASA CDF tool cdfconvert.");
    if (!ENCODINGS[encoding]) throw new Error("This CDF uses an unknown data encoding (" + encoding + ").");
    const dec = makeDecoder(encoding);

    // ---- GDR
    const gdr = await readRec(gdrOff);
    if (gdr.type !== 2) throw new Error("This CDF file is corrupt (bad GDR record).");
    const gb = gdr.b;
    let q = HDR;
    const rVDRhead = off(gb, q); q += L;
    const zVDRhead = off(gb, q); q += L;
    const ADRhead = off(gb, q); q += L;
    q += L; // eof
    const nrVars = i32(gb, q), numAttr = i32(gb, q + 4), rMaxRec = i32(gb, q + 8), rNumDims = i32(gb, q + 12), nzVars = i32(gb, q + 16);
    q += 20;
    q += L; // UIRhead
    let leapSecondLastUpdated = null;
    if (v3) { leapSecondLastUpdated = i32(gb, q + 4); q += 12; } else q += 12;
    const rDimSizes = [];
    for (let k = 0; k < rNumDims; k++) rDimSizes.push(i32(gb, q + 4 * k));

    // ---- CPR reader
    async function readCPR(o) {
      const c = await readRec(o);
      if (c.type !== 11) throw new Error("This CDF file is corrupt (bad compression record).");
      const cType = i32(c.b, HDR);
      const pCount = i32(c.b, HDR + 8);
      const parms = [];
      for (let k = 0; k < pCount && HDR + 12 + 4 * k + 4 <= c.b.length; k++) parms.push(i32(c.b, HDR + 12 + 4 * k));
      return { cType, parms };
    }

    // ---- variables
    const vars = [];
    async function readVDRs(head, count, isZ) {
      let o = head;
      const seen = new Set();
      for (let n = 0; o && n < count + 1000; n++) {
        if (seen.has(o)) break;
        seen.add(o);
        const r = await readRec(o);
        if (r.type !== (isZ ? 8 : 3)) throw new Error("This CDF file is corrupt (bad variable descriptor).");
        const b = r.b;
        let k = HDR;
        const next = off(b, k); k += L;
        const dataType = i32(b, k), maxRec = i32(b, k + 4); k += 8;
        const vxrHead = off(b, k); k += L;
        k += L; // VXRtail
        const vflags = i32(b, k), sRecords = i32(b, k + 4); k += 8;
        k += 12; // rfuB, rfuC, rfuF
        if (!post25) k += 128;
        const numElems = i32(b, k), num = i32(b, k + 4); k += 8;
        const cprOff = off(b, k); k += L;
        k += 4; // blocking factor
        const nameLen = v3 ? 256 : 64;
        const name = cstr(b, k, nameLen).replace(/\s+$/, "");
        k += nameLen;
        let dimSizes, nd;
        if (isZ) {
          nd = i32(b, k); k += 4;
          dimSizes = [];
          for (let j = 0; j < nd; j++) dimSizes.push(i32(b, k + 4 * j));
          k += 4 * nd;
        } else { nd = rNumDims; dimSizes = rDimSizes.slice(); }
        const dimVarys = [];
        for (let j = 0; j < nd; j++) dimVarys.push(i32(b, k + 4 * j) !== 0);
        k += 4 * nd;
        const v = {
          name, isZ, num, dataType, maxRec, vxrHead, recVary: (vflags & 1) === 1, hasPad: (vflags & 2) === 2,
          compressed: (vflags & 4) === 4, sRecords, numElems: Math.max(1, numElems), cprOff, dimSizes, dimVarys,
          padBytes: null, cType: 0, cParms: [],
        };
        if (!TYPE_SIZE[dataType]) throw new Error("Variable '" + name + "' has an unknown CDF data type (" + dataType + ").");
        if (v.hasPad) {
          const plen = TYPE_SIZE[dataType] * v.numElems;
          if (k + plen <= b.length) v.padBytes = b.slice(k, k + plen);
        }
        if (v.compressed && cprOff > 0) {
          try { const c = await readCPR(cprOff); v.cType = c.cType; v.cParms = c.parms; } catch (e) { v.cType = -1; }
        }
        vars.push(v);
        o = next;
      }
    }
    if (nrVars > 0 && rVDRhead) await readVDRs(rVDRhead, nrVars, false);
    if (nzVars > 0 && zVDRhead) await readVDRs(zVDRhead, nzVars, true);

    // ---- attributes
    const globalAttrs = {};
    const varAttrs = { r: new Map(), z: new Map() }; // num -> {name: {value, raw, type}}
    const attrScopes = {};
    async function readEntries(head, count, sink) {
      let o = head;
      const seen = new Set();
      for (let n = 0; o && n < count + 100000; n++) {
        if (seen.has(o)) break;
        seen.add(o);
        const r = await readRec(o);
        if (r.type !== 5 && r.type !== 9) break;
        const b = r.b;
        let k = HDR;
        const next = off(b, k); k += L;
        k += 4; // attrNum
        const dataType = i32(b, k), num = i32(b, k + 4), numElems = i32(b, k + 8), numStrings = v3 ? i32(b, k + 12) : 0;
        const valOff = v3 ? HDR + L + 36 : HDR + L + 36;
        sink(num, decodeAttrValue(b.subarray(valOff), dataType, numElems, numStrings));
        o = next;
      }
    }
    function decodeAttrValue(bytes, dataType, numElems, numStrings) {
      if (!TYPE_SIZE[dataType]) return { value: null, raw: null, type: dataType };
      const size = TYPE_SIZE[dataType];
      if (isCharType(dataType)) {
        const n = Math.min(numElems, bytes.length);
        let e = 0;
        while (e < n && bytes[e] !== 0) e++;
        let s = decodeText(bytes.subarray(0, e));
        let value = s;
        if (numStrings > 1) value = s.split("\\N ");
        return { value, raw: value, type: dataType };
      }
      const count = dataType === 32 ? numElems : numElems;
      const need = size * count;
      const d = decodeValues(bytes.subarray(0, Math.min(need, bytes.length)), dataType, Math.min(count, Math.floor(bytes.length / size)), 1, dec);
      let vals = Array.from(d.values);
      let raw = d.raw ? Array.from(d.raw) : vals;
      if (d.dtype === "datetime") {
        // show the CDF fill/pad sentinels the way the CDF tools print them
        vals = vals.map((x, j) => {
          if (x !== null) return x;
          if (dataType === 31) return "9999-12-31T23:59:59.999Z";
          if (dataType === 32) return "9999-12-31T23:59:59.999999999999Z";
          return raw[j] === -9223372036854775807n ? "0000-01-01T00:00:00.000000000Z" : "9999-12-31T23:59:59.999999999Z";
        });
      }
      return { value: vals.length === 1 ? vals[0] : vals, raw: raw.length === 1 ? raw[0] : raw, type: dataType };
    }
    {
      let o = ADRhead;
      const seen = new Set();
      for (let n = 0; o && n < numAttr + 1000; n++) {
        if (seen.has(o)) break;
        seen.add(o);
        const r = await readRec(o);
        if (r.type !== 4) throw new Error("This CDF file is corrupt (bad attribute descriptor).");
        const b = r.b;
        let k = HDR;
        const next = off(b, k); k += L;
        const grHead = off(b, k); k += L;
        const scope = i32(b, k), nGr = i32(b, k + 8); k += 20;
        const zHead = off(b, k); k += L;
        const nZ = i32(b, k); k += 12;
        const name = cstr(b, k, v3 ? 256 : 64).replace(/\s+$/, "");
        attrScopes[name] = SCOPE_NAMES[scope] || String(scope);
        if (scope === 1 || scope === 3) {
          const entries = [];
          const sink = (num, val) => entries.push([num, val]);
          if (grHead && nGr > 0) await readEntries(grHead, nGr, sink);
          if (zHead && nZ > 0) await readEntries(zHead, nZ, sink);
          entries.sort((a, b2) => a[0] - b2[0]);
          globalAttrs[name] = entries.map((e) => e[1]);
        } else {
          if (grHead && nGr > 0) await readEntries(grHead, nGr, (num, val) => {
            if (!varAttrs.r.has(num)) varAttrs.r.set(num, {});
            varAttrs.r.get(num)[name] = val;
          });
          if (zHead && nZ > 0) await readEntries(zHead, nZ, (num, val) => {
            if (!varAttrs.z.has(num)) varAttrs.z.set(num, {});
            varAttrs.z.get(num)[name] = val;
          });
        }
        o = next;
      }
    }
    for (const v of vars) v.attrs = (v.isZ ? varAttrs.z : varAttrs.r).get(v.num) || {};

    // ---- variable data
    async function collectBlocks(head) {
      const out = [];
      const seen = new Set();
      async function walk(o, depth) {
        while (o) {
          if (seen.has(o) || depth > 64) throw new Error("This CDF file is corrupt (loop in the variable index).");
          seen.add(o);
          const r = await readRec(o);
          if (r.type !== 6) throw new Error("This CDF file is corrupt (bad variable index record).");
          const b = r.b;
          let k = HDR;
          const next = off(b, k); k += L;
          const nEnt = i32(b, k), nUsed = i32(b, k + 4); k += 8;
          for (let j = 0; j < nUsed; j++) {
            const first = i32(b, k + 4 * j), last = i32(b, k + 4 * nEnt + 4 * j);
            const ro = v3 ? i64(b, k + 8 * nEnt + 8 * j) : i32(b, k + 8 * nEnt + 4 * j);
            const th = await src.read(ro + L, 4);
            const t = i32(th, 0);
            if (t === 6) await walk(ro, depth + 1);
            else out.push({ first, last, off: ro, type: t });
          }
          o = next;
        }
      }
      if (head) await walk(head, 0);
      out.sort((a, b) => a.first - b.first);
      return out;
    }

    async function readVariableRaw(v) {
      const varyDims = [];
      v.dimSizes.forEach((s, j) => { if (v.dimVarys[j]) varyDims.push(s); });
      const perRec = varyDims.reduce((a, b) => a * b, 1);
      const nrec = v.recVary ? v.maxRec + 1 : 1;
      const total = nrec * perRec;
      if (total > MAX_VALUES) throw new Error("Variable '" + v.name + "' has " + total.toLocaleString() + " values, too large for this browser tab. " + TOOL_HINT);
      const valBytes = TYPE_SIZE[v.dataType] * v.numElems;
      const recBytes = perRec * valBytes;
      const notes = [];
      const out = new Uint8Array(total * valBytes);
      const covered = new Uint8Array(nrec);
      const blocks = v.maxRec >= 0 ? await collectBlocks(v.vxrHead) : [];
      for (const bl of blocks) {
        if (bl.first >= nrec || bl.last < bl.first) continue;
        const last = Math.min(bl.last, nrec - 1);
        const need = (last - bl.first + 1) * recBytes;
        let data;
        if (bl.type === 7) {
          const hd = await src.read(bl.off, L);
          const size = v3 ? i64(hd, 0) : u32(hd, 0);
          const avail = size - HDR;
          data = await src.read(bl.off + HDR, Math.min(need, avail));
        } else if (bl.type === 13) {
          const r = await readRec(bl.off);
          const cSize = v3 ? i64(r.b, HDR + 4) : u32(r.b, HDR + 4);
          const start = HDR + 4 + L;
          const cdata = r.b.subarray(start, Math.min(r.b.length, start + cSize));
          if (v.cType === -1) throw new Error("Variable '" + v.name + "' has an unreadable compression record.");
          data = await decompress(ctx, v.cType || 5, cdata, "variable '" + v.name + "'");
        } else {
          throw new Error("This CDF file is corrupt (variable '" + v.name + "' points to a record of type " + bl.type + ").");
        }
        const n = Math.min(need, data.length);
        out.set(data.subarray(0, n), bl.first * recBytes);
        const fullRecs = Math.floor(n / recBytes);
        for (let r2 = bl.first; r2 < bl.first + fullRecs; r2++) covered[r2] = 1;
      }

      // missing records: previous record (sparse PREV) or pad value
      const padRecs = [];
      let nMissing = 0;
      for (let r2 = 0; r2 < nrec; r2++) {
        if (covered[r2]) continue;
        nMissing++;
        if (v.sRecords === 2 && r2 > 0 && (covered[r2 - 1] || covered[r2 - 1] === 2)) {
          out.copyWithin(r2 * recBytes, (r2 - 1) * recBytes, r2 * recBytes);
          covered[r2] = 2;
        } else padRecs.push(r2);
      }
      if (v.maxRec < 0 && !v.recVary) notes.push("No data was ever written to this variable; all values are missing.");
      else if (nMissing) notes.push(nMissing + " record(s) were not written in the file and were filled with " +
        (v.sRecords === 2 ? "the previous record or " : "") + "the pad value.");

      const d = decodeValues(out, v.dataType, total, v.numElems, dec);
      let values = d.values;
      if (d.big) notes.push("Some 64-bit integers exceed 2^53 and lost precision.");
      const neverWritten = v.maxRec < 0 && !v.recVary;
      if (padRecs.length) {
        let padVal;
        if (neverWritten) {
          padVal = d.dtype === "string" ? "" : d.dtype === "datetime" ? null : NaN;
          if (typeof padVal === "number" && !(values instanceof Float32Array || values instanceof Float64Array)) values = new Float64Array(values.length);
        }
        else if (v.padBytes) padVal = decodeValues(v.padBytes, v.dataType, 1, v.numElems, dec).values[0];
        else padVal = defaultPad(v.dataType, v.numElems);
        for (const r2 of padRecs) {
          for (let j = r2 * perRec; j < (r2 + 1) * perRec; j++) values[j] = padVal;
          if (d.raw && v.dataType !== 32) for (let j = r2 * perRec; j < (r2 + 1) * perRec; j++) d.raw[j] = v.dataType === 33 ? -9223372036854775807n : 0;
        }
      }
      // column-major -> row-major
      if (!rowMajor && varyDims.length > 1) {
        values = transposeRecords(values, nrec, varyDims);
        if (d.raw && v.dataType !== 32) d.raw = transposeRecords(d.raw, nrec, varyDims);
        notes.push("Converted from column-major (Fortran) order.");
      }
      const shape = v.recVary ? [nrec].concat(varyDims) : varyDims.slice();
      return { values, raw: d.raw, dtype: d.dtype, shape, notes };
    }

    return {
      info: Object.assign(info, {
        version: version + "." + release + "." + increment, encoding: ENCODINGS[encoding] || String(encoding),
        majority: rowMajor ? "row" : "column", copyright, leapSecondLastUpdated, rMaxRec, rDimSizes,
      }),
      vars, globalAttrs, attrScopes, readVariableRaw,
    };
  }

  function transposeRecords(vals, nrec, dims) {
    // per record, stored with the FIRST dim fastest; return row-major (last dim fastest)
    const nd = dims.length;
    const per = dims.reduce((a, b) => a * b, 1);
    const out = new vals.constructor(vals.length);
    const strides = new Array(nd); // column-major strides
    let s = 1;
    for (let k = 0; k < nd; k++) { strides[k] = s; s *= dims[k]; }
    const idx = new Array(nd).fill(0);
    for (let r = 0; r < nrec; r++) {
      const base = r * per;
      idx.fill(0);
      let src = 0;
      for (let o = 0; o < per; o++) {
        out[base + o] = vals[base + src];
        // increment row-major multi-index (last dim fastest)
        for (let k = nd - 1; k >= 0; k--) {
          idx[k]++;
          src += strides[k];
          if (idx[k] < dims[k]) break;
          src -= strides[k] * dims[k];
          idx[k] = 0;
        }
      }
    }
    return out;
  }

  // ---------------------------------------------------------------- sci object
  function attrPlain(a) { return a ? a.value : undefined; }
  function plainAttrs(obj) {
    const out = {};
    for (const k of Object.keys(obj || {})) out[k] = jsonSafe(obj[k].value);
    return out;
  }
  function jsonSafe(v) {
    if (typeof v === "bigint") return Number(v);
    if (Array.isArray(v)) return v.map(jsonSafe);
    return v;
  }
  function firstNumber(raw) {
    if (Array.isArray(raw)) raw = raw[0];
    if (typeof raw === "bigint") return raw;
    return typeof raw === "number" ? raw : null;
  }
  function asString(v) {
    if (v == null) return null;
    if (Array.isArray(v)) v = v[0];
    return typeof v === "string" ? v.trim() : null;
  }

  function buildSci(cdf, file) {
    const byName = new Map();
    for (const v of cdf.vars) byName.set(v.name, v);
    // which variables are coordinates (targets of DEPEND_x / LABL_PTR_x)
    const coordNames = new Set();
    for (const v of cdf.vars) {
      for (const k of Object.keys(v.attrs)) {
        if (/^(DEPEND_\d+|LABL_PTR_\d+)$/i.test(k)) {
          const t = asString(v.attrs[k].value);
          if (t && byName.has(t) && t !== v.name) coordNames.add(t);
        }
      }
    }

    const cache = new Map();
    async function physical(v) {
      if (cache.has(v.name)) return cache.get(v.name);
      const p = (async () => {
        const r = await cdf.readVariableRaw(v);
        const notes = r.notes.slice();
        let values = r.values;
        const a = v.attrs;
        const fillA = a.FILLVAL;
        if (r.dtype === "datetime") {
          if (fillA && r.raw) {
            const f = firstNumber(fillA.raw);
            if (f !== null && v.dataType !== 32) {
              let n = 0;
              for (let i = 0; i < values.length; i++) {
                const x = r.raw[i];
                if (x === f && values[i] !== null) { values[i] = null; n++; }
              }
              if (n) notes.push(n + " value(s) equal to FILLVAL set to empty.");
            }
          }
        } else if (r.dtype !== "string") {
          const fill = fillA ? firstNumber(fillA.raw) : null;
          const fillN = fill === null ? null : Number(fill);
          let sf = a.scale_factor ? firstNumber(a.scale_factor.raw) : null;
          let ao = a.add_offset ? firstNumber(a.add_offset.raw) : null;
          sf = sf === null ? null : Number(sf);
          ao = ao === null ? null : Number(ao);
          const isFloat = values instanceof Float32Array || values instanceof Float64Array;
          // a REAL4 FILLVAL on REAL8 data matches after rounding to float32
          const fill32 = fillA && (fillA.type === 21 || fillA.type === 44) && fillN !== null ? Math.fround(fillN) : null;
          const isF32 = values instanceof Float32Array;
          const match = (x) => x === fillN || (isF32 && fillN !== null && x === Math.fround(fillN)) ||
            (isFloat && fill32 !== null && Math.fround(x) === fill32);
          let nFill = 0;
          if (fillN !== null && isFinite(fillN)) {
            for (let i = 0; i < values.length; i++) if (match(values[i])) nFill++;
          }
          if (nFill > 0 || sf !== null || ao !== null) {
            const keep32 = isF32 && sf === null && ao === null;
            const outv = keep32 || values instanceof Float64Array ? values : Float64Array.from(values);
            for (let i = 0; i < values.length; i++) {
              const x = values[i];
              if (nFill && match(x)) { outv[i] = NaN; continue; }
              let y = x;
              if (sf !== null) y = y * sf;
              if (ao !== null) y = y + ao;
              outv[i] = y;
            }
            values = outv;
            if (nFill) notes.push(nFill + " value(s) equal to FILLVAL (" + fillN + ") set to NaN.");
            if (sf !== null) notes.push("Applied scale_factor " + sf + ".");
            if (ao !== null) notes.push("Applied add_offset " + ao + ".");
          }
        }
        return { values, shape: r.shape, dtype: r.dtype, notes };
      })();
      cache.set(v.name, p);
      p.catch(() => cache.delete(v.name));
      return p;
    }

    function varyIndexMap(v) {
      // full (1-based) CDF dim index for each varying dim
      const m = [];
      v.dimVarys.forEach((vary, j) => { if (vary) m.push(j + 1); });
      return m;
    }

    const items = [];
    const variablesMeta = {};
    const variableAttributes = {};
    for (const v of cdf.vars) {
      const attrs = plainAttrs(v.attrs);
      variableAttributes[v.name] = attrs;
      const varyDims = v.dimSizes.filter((s, j) => v.dimVarys[j]);
      const nrec = v.recVary ? v.maxRec + 1 : 1;
      const shape = v.recVary ? [nrec].concat(varyDims) : varyDims.slice();
      const typeName = TYPE_NAMES[v.dataType];
      const dtype = isTimeType(v.dataType) ? "datetime" : isCharType(v.dataType) ? "string" :
        ({ 1: "int8", 41: "int8", 2: "int16", 4: "int32", 8: "int64", 11: "uint8", 12: "uint16", 14: "uint32", 21: "float32", 44: "float32", 22: "float64", 45: "float64" })[v.dataType];
      variablesMeta[v.name] = {
        kind: v.isZ ? "zVariable" : "rVariable", number: v.num, dataType: typeName, numElements: v.numElems,
        dimSizes: v.dimSizes, dimVariances: v.dimVarys, recordVariance: v.recVary, maxRecord: v.maxRec,
        sparseRecords: ["none", "pad", "previous"][v.sRecords] || String(v.sRecords),
        compression: v.compressed ? (COMPRESSION_NAMES[v.cType] || String(v.cType)) + (v.cType === 5 && v.cParms.length ? " level " + v.cParms[0] : "") : "none",
      };

      // dimension names from DEPEND_i / LABL_PTR_i
      const fullIdx = varyIndexMap(v);
      const dims = [];
      const coordSrc = [];
      if (v.recVary) {
        const d0 = asString(attrPlain(v.attrs.DEPEND_0));
        if (d0 && byName.has(d0) && d0 !== v.name) { dims.push(d0); coordSrc.push({ name: d0, size: nrec, rec: true }); }
        else { dims.push(coordNames.has(v.name) && varyDims.length === 0 ? v.name : "record"); coordSrc.push(null); }
      }
      fullIdx.forEach((fi, j) => {
        const dep = asString(attrPlain(v.attrs["DEPEND_" + fi]));
        const lab = asString(attrPlain(v.attrs["LABL_PTR_" + fi]));
        const size = varyDims[j];
        if (dep && byName.has(dep) && dep !== v.name) { dims.push(dep); coordSrc.push({ name: dep, size }); }
        else if (lab && byName.has(lab) && lab !== v.name) { dims.push(lab); coordSrc.push({ name: lab, size }); }
        else { dims.push(coordNames.has(v.name) && varyDims.length === 1 && !v.recVary ? v.name : "dim" + fi); coordSrc.push(null); }
      });
      // unique dim names
      const seenD = new Map();
      for (let j = 0; j < dims.length; j++) {
        const c = seenD.get(dims[j]) || 0;
        seenD.set(dims[j], c + 1);
        if (c) dims[j] = dims[j] + "_" + (c + 1);
      }

      const units = asString(attrPlain(v.attrs.UNITS));
      const fieldnam = asString(attrPlain(v.attrs.FIELDNAM));
      const item = {
        kind: "dataset", id: "cdf:" + v.name, name: v.name, label: fieldnam && fieldnam !== v.name ? v.name + " (" + fieldnam + ")" : v.name,
        shape, dims: dims.slice(), dtype, units: units || "", attrs,
        isCoordinate: coordNames.has(v.name), numeric: !(isTimeType(v.dataType) || isCharType(v.dataType)), flipY: false,
        read: async () => {
          const r = await physical(v);
          const notes = r.notes.slice();
          const coords = [];
          for (let j = 0; j < dims.length; j++) {
            const cs = coordSrc[j];
            if (!cs) { coords.push(null); continue; }
            const cv = byName.get(cs.name);
            try {
              const cr = await physical(cv);
              const len = cr.values.length;
              const outer = cr.shape.length ? cr.shape.reduce((a, b) => a * b, 1) : 1;
              if (len === cs.size && outer === cs.size) {
                coords.push(Array.from(cr.values));
              } else {
                coords.push(null);
                notes.push("Coordinate variable '" + cs.name + "' has shape [" + cr.shape.join(", ") + "], which does not match dimension size " + cs.size + "; coordinates not attached.");
              }
            } catch (e) {
              coords.push(null);
              notes.push("Could not read coordinate variable '" + cs.name + "': " + (e && e.message ? e.message : e));
            }
          }
          return { values: r.values, shape: r.shape.slice(), dims: dims.slice(), coords, notes };
        },
      };
      items.push(item);
    }

    const globalAttributes = {};
    for (const k of Object.keys(cdf.globalAttrs)) {
      const vals = cdf.globalAttrs[k].map((e) => jsonSafe(e.value));
      globalAttributes[k] = vals.length === 1 ? vals[0] : vals;
    }
    const metadata = {
      file: file.name,
      cdf: cdf.info,
      globalAttributes,
      variableAttributes,
      variables: variablesMeta,
    };
    return { format: "CDF", metadata, headerText: headerText(file, cdf, globalAttributes, variablesMeta, variableAttributes), items };
  }

  function fmtVal(v) {
    if (Array.isArray(v)) return "[" + v.map(fmtVal).join(", ") + "]";
    if (typeof v === "string") return JSON.stringify(v);
    return String(v);
  }
  function headerText(file, cdf, ga, vm, va) {
    const L = [];
    const i = cdf.info;
    L.push("CDF file: " + file.name);
    L.push("Version " + i.version + ", encoding " + i.encoding + ", " + i.majority + "-major" + (i.fileCompressed ? ", whole file compressed (" + i.fileCompression + ")" : ""));
    L.push("");
    L.push("Global attributes:");
    for (const k of Object.keys(ga)) L.push("  " + k + " = " + fmtVal(ga[k]));
    L.push("");
    L.push("Variables:");
    for (const n of Object.keys(vm)) {
      const m = vm[n];
      L.push("  " + n + " (" + m.kind + ", " + m.dataType + (m.numElements > 1 ? "*" + m.numElements : "") + ") dims [" + m.dimSizes.join(", ") + "]" +
        (m.recordVariance ? " records " + (m.maxRecord + 1) : " non-record-varying") + (m.compression !== "none" ? ", " + m.compression : ""));
      for (const k of Object.keys(va[n] || {})) L.push("      " + k + " = " + fmtVal(va[n][k]));
    }
    return L.join("\n");
  }

  // ---------------------------------------------------------------- reader object
  R.cdf = {
    extensions: [".cdf"],
    sniff(head) {
      if (!head || head.length < 8) return false;
      const m1 = u32(head, 0), m2 = u32(head, 4);
      if (m1 === 0xcdf30001 || m1 === 0xcdf26002) return m2 === 0x0000ffff || m2 === 0xcccc0001;
      if (m1 === 0x0000ffff && m2 === 0x0000ffff && head.length >= 16) return i32(head, 12) === 1; // CDF <= 2.5: CDR follows
      return false;
    },
    async read(file, ctx) {
      if (file.size > MAX_FILE_BYTES) throw new Error("This CDF file is " + Math.round(file.size / 1048576) + " MB, too large for this browser tab. " + TOOL_HINT);
      const cdf = await openCDF(file, ctx || {});
      return buildSci(cdf, file);
    },
    // exposed for tests
    _internal: { tt2000ToIso, epochToIso, epoch16ToIso, CFG },
  };
})();
