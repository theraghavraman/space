/* JPEG 2000 reader (.jp2 .j2k .j2c .jpx .jpf .jpc) for the SPACE viewer.
 * Boxes, codestream main header, GeoJP2 and GMLJP2 are parsed here in plain JS;
 * pixels are decoded with OpenJPEG compiled to WebAssembly
 * (npm @cornerstonejs/codec-openjpeg@1.3.6, classic-script decode-only build + .wasm),
 * loaded lazily from cdn.jsdelivr.net.
 */
(function () {
  "use strict";
  const R = (window.SpaceReaders = window.SpaceReaders || {});

  const CODEC_BASE = "https://cdn.jsdelivr.net/npm/@cornerstonejs/codec-openjpeg@1.3.6/dist/";
  const CODEC_JS = "openjpegwasm_decode.js";
  const CODEC_LABEL = "OpenJPEG (WebAssembly, @cornerstonejs/codec-openjpeg@1.3.6)";
  const MAX_FILE = 400 * 1024 * 1024;
  const MAX_VALUES = 60000000; // per band
  const MAX_DECODE = 180000000; // all bands together (3 x 60M; OpenJPEG then needs about 1 GB of wasm memory)
  const MAX_XML = 8 * 1024 * 1024;
  const GEOJP2_UUID = "b14bf8bd083d4b43a5ae8cd7d5a6ce03";
  const XMP_UUID = "be7acfcb97a942e89c71999491e3afac";
  const TOO_LARGE_TOOL = "Use GDAL (gdal_translate) or QGIS";

  // ------------------------------------------------------------------ utils
  const td = new TextDecoder("utf-8");
  const latin1 = new TextDecoder("latin1");
  function u16(b, o) { return (b[o] << 8) | b[o + 1]; }
  function u32(b, o) { return ((b[o] << 24) >>> 0) + (b[o + 1] << 16) + (b[o + 2] << 8) + b[o + 3]; }
  function fourcc(b, o) { return String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]); }
  function hex(b) { let s = ""; for (let i = 0; i < b.length; i++) s += (b[i] < 16 ? "0" : "") + b[i].toString(16); return s; }
  async function readBytes(file, a, b) { return new Uint8Array(await file.slice(a, b).arrayBuffer()); }
  function cdivpow2(a, n) { return Math.ceil(a / Math.pow(2, n)); }
  function fmtInt(n) { return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ","); }

  // ------------------------------------------------------------------ codec
  // The script is loaded once; a fresh WebAssembly instance is made for every decode so that the
  // (possibly ~1 GB) wasm memory of a large image is released afterwards.
  let factoryPromise = null;
  function loadFactory(ctx) {
    if (!factoryPromise) {
      factoryPromise = (async () => {
        if (typeof window.OpenJPEGWASM !== "function") {
          if (!ctx || typeof ctx.loadScript !== "function") throw new Error("no script loader available");
          await ctx.loadScript(CODEC_BASE + CODEC_JS, () => typeof window.OpenJPEGWASM === "function");
        }
        if (typeof window.OpenJPEGWASM !== "function") throw new Error("OpenJPEGWASM did not load");
        return window.OpenJPEGWASM;
      })().catch((e) => { factoryPromise = null; throw e; });
    }
    return factoryPromise;
  }
  async function newCodec(ctx) {
    try {
      const factory = await loadFactory(ctx);
      // the .wasm sits next to the script on the CDN
      return await factory({ locateFile: (f) => CODEC_BASE + f, print() {}, printErr() {} });
    } catch (e) {
      throw new Error("Could not load the JPEG 2000 decoder (OpenJPEG WebAssembly) from cdn.jsdelivr.net: " +
        ((e && e.message) || e) + ". Check the internet connection and try again.");
    }
  }

  // ------------------------------------------------------------------ boxes
  const SUPER = new Set(["jp2h", "res ", "asoc", "jpch", "jplh", "cgrp", "uinf", "ftbl", "comp", "drep"]);
  const NAMES = {
    "jP  ": "JPEG 2000 signature", ftyp: "file type", jp2h: "JP2 header", ihdr: "image header", bpcc: "bits per component",
    colr: "colour specification", pclr: "palette", cmap: "component mapping", cdef: "channel definition",
    "res ": "resolution", resc: "capture resolution", resd: "display resolution", jp2c: "contiguous codestream",
    jp2i: "intellectual property", "xml ": "XML", uuid: "UUID", uinf: "UUID info", "lbl ": "label", asoc: "association",
    rreq: "reader requirements", ftbl: "fragment table", jpch: "codestream header", jplh: "compositing layer header",
    nlst: "number list", dtbl: "data reference",
  };

  // Walk boxes in [start, end) of the file. Small boxes are read into memory; jp2c ranges are only recorded.
  async function walkBoxes(file, start, end, depth, out, path) {
    let off = start;
    const list = [];
    while (off + 8 <= end) {
      const h = await readBytes(file, off, Math.min(off + 16, end));
      let len = u32(h, 0);
      const type = fourcc(h, 4);
      let hdr = 8;
      if (len === 1) {
        if (h.length < 16) break;
        len = u32(h, 8) * 4294967296 + u32(h, 12);
        hdr = 16;
      } else if (len === 0) {
        len = end - off;
      }
      if (len < hdr || off + len > end) {
        out.warnings.push("Box '" + type + "' at byte " + off + " has an invalid length; stopped reading boxes there.");
        if (type === "jp2c" && len >= hdr) { /* truncated codestream: use what is there */
          out.jp2c.push({ start: off + hdr, end: end, truncated: true });
          list.push({ type, offset: off, length: end - off, truncated: true });
        }
        break;
      }
      const cStart = off + hdr, cEnd = off + len;
      const box = { type, offset: off, length: len };
      list.push(box);
      if (type === "jp2c") {
        out.jp2c.push({ start: cStart, end: cEnd });
      } else if (SUPER.has(type) && depth < 8) {
        box.children = await walkBoxes(file, cStart, cEnd, depth + 1, out, path.concat([type]));
      } else if (cEnd - cStart <= MAX_XML) {
        const c = await readBytes(file, cStart, cEnd);
        handleLeaf(type, c, out, path, box);
      } else {
        out.warnings.push("Box '" + type + "' is very large (" + fmtInt(len) + " bytes) and was skipped.");
      }
      off = cEnd;
    }
    return list;
  }

  function handleLeaf(type, c, out, path, box) {
    const m = out.meta;
    switch (type) {
      case "jP  ": box.ok = c.length === 4 && u32(c, 0) === 0x0d0a870a; break;
      case "ftyp": {
        const cl = [];
        for (let i = 8; i + 4 <= c.length; i += 4) cl.push(fourcc(c, i).trim());
        m.fileType = { brand: fourcc(c, 0).trim(), minorVersion: u32(c, 4), compatibility: cl };
        break;
      }
      case "ihdr":
        if (c.length >= 14) {
          const bpc = c[10];
          m.imageHeader = {
            height: u32(c, 0), width: u32(c, 4), components: u16(c, 8),
            bitsPerComponent: bpc === 255 ? "varies (see bpcc)" : (bpc & 0x7f) + 1,
            signed: bpc === 255 ? null : !!(bpc & 0x80), compression: c[11],
            colourspaceUnknown: !!c[12], intellectualProperty: !!c[13],
          };
        }
        break;
      case "bpcc": m.bitsPerComponent = Array.from(c, (v) => ({ bits: (v & 0x7f) + 1, signed: !!(v & 0x80) })); break;
      case "colr": {
        const meth = c[0];
        const spec = { method: meth, precedence: c[1] << 24 >> 24, approximation: c[2] };
        if (meth === 1 && c.length >= 7) {
          spec.enumeratedColourspace = u32(c, 3);
          spec.name = ENUMCS[spec.enumeratedColourspace] || "unknown (" + spec.enumeratedColourspace + ")";
        } else if (meth === 2 || meth === 3) {
          spec.iccProfileBytes = c.length - 3;
          spec.name = "ICC profile";
        }
        out.colr.push(spec);
        break;
      }
      case "pclr": {
        const ne = u16(c, 0), npc = c[2];
        const cols = [];
        for (let j = 0; j < npc; j++) cols.push({ bits: (c[3 + j] & 0x7f) + 1, signed: !!(c[3 + j] & 0x80) });
        let p = 3 + npc;
        const entries = cols.map(() => new Float64Array(ne));
        for (let i = 0; i < ne; i++) {
          for (let j = 0; j < npc; j++) {
            const nb = Math.ceil(cols[j].bits / 8);
            let v = 0;
            for (let k = 0; k < nb; k++) v = v * 256 + c[p++];
            if (cols[j].signed && v >= Math.pow(2, cols[j].bits - 1)) v -= Math.pow(2, cols[j].bits);
            entries[j][i] = v;
          }
        }
        out.pclr = { entries: ne, columns: cols, lut: entries };
        m.palette = { entries: ne, columns: cols };
        break;
      }
      case "cmap": {
        const maps = [];
        for (let i = 0; i + 4 <= c.length; i += 4) maps.push({ component: u16(c, i), type: c[i + 2], paletteColumn: c[i + 3] });
        out.cmap = maps;
        m.componentMapping = maps;
        break;
      }
      case "cdef": {
        const n = u16(c, 0), defs = [];
        for (let i = 0; i < n && 2 + i * 6 + 6 <= c.length; i++) {
          const o = 2 + i * 6;
          defs.push({ channel: u16(c, o), type: u16(c, o + 2), association: u16(c, o + 4) });
        }
        out.cdef = defs;
        m.channelDefinitions = defs;
        break;
      }
      case "resc": case "resd": {
        if (c.length >= 10) {
          const vE = c[8] << 24 >> 24, hE = c[9] << 24 >> 24;
          const v = (u16(c, 0) / u16(c, 2)) * Math.pow(10, vE), hz = (u16(c, 4) / u16(c, 6)) * Math.pow(10, hE);
          m.resolution = m.resolution || {};
          m.resolution[type === "resc" ? "capture" : "display"] = {
            verticalPixelsPerMetre: v, horizontalPixelsPerMetre: hz,
            verticalDPI: +(v * 0.0254).toFixed(4), horizontalDPI: +(hz * 0.0254).toFixed(4),
          };
        }
        break;
      }
      case "xml ": {
        let s = td.decode(c).replace(/\u0000+$/, "");
        out.xml.push({ path: path.join("/"), label: out.lastLabel || null, text: s });
        break;
      }
      case "lbl ": out.lastLabel = td.decode(c); box.label = out.lastLabel; break;
      case "uuid": {
        const id = hex(c.subarray(0, 16));
        box.uuid = id;
        out.uuids.push({ id, data: c.subarray(16) });
        break;
      }
      case "rreq": case "uinf": case "ulst": case "url ": case "jp2i": default: break;
    }
  }

  const ENUMCS = {
    0: "bi-level", 1: "YCbCr(1)", 3: "YCbCr(2)", 4: "YCbCr(3)", 9: "PhotoYCC", 11: "CMY", 12: "CMYK", 13: "YCCK",
    14: "CIELab", 15: "bi-level(2)", 16: "sRGB", 17: "greyscale", 18: "sYCC", 19: "CIEJab", 20: "e-sRGB",
    21: "ROMM-RGB", 22: "YPbPr(1125/60)", 23: "YPbPr(1250/50)", 24: "e-sYCC",
  };
  const CHANNEL_NAMES = {
    16: ["red", "green", "blue"], 20: ["red", "green", "blue"], 21: ["red", "green", "blue"],
    17: ["gray"], 18: ["Y", "Cb", "Cr"], 24: ["Y", "Cb", "Cr"], 1: ["Y", "Cb", "Cr"], 3: ["Y", "Cb", "Cr"],
    4: ["Y", "Cb", "Cr"], 9: ["Y", "C1", "C2"], 11: ["cyan", "magenta", "yellow"],
    12: ["cyan", "magenta", "yellow", "black"], 13: ["Y", "Cb", "Cr", "K"], 14: ["L", "a", "b"], 19: ["J", "a", "b"],
  };

  // ---------------------------------------------------------- codestream header
  function parseCodestreamHeader(b) {
    if (b.length < 4 || b[0] !== 0xff || b[1] !== 0x4f) throw new Error("The codestream does not start with the JPEG 2000 SOC marker (FF4F).");
    const cs = { comments: [], cocLevels: [] };
    let p = 2;
    while (p + 4 <= b.length) {
      if (b[p] !== 0xff) throw new Error("Corrupt JPEG 2000 main header (no marker at byte " + p + ").");
      const mk = b[p + 1];
      if (mk === 0x90 || mk === 0x93 || mk === 0xd9) break; // SOT, SOD, EOC
      const L = u16(b, p + 2);
      const s = p + 4; // segment payload after Lxxx
      if (s + L - 2 > b.length) break;
      if (mk === 0x51) { // SIZ
        cs.rsiz = u16(b, s);
        cs.xsiz = u32(b, s + 2); cs.ysiz = u32(b, s + 6);
        cs.xosiz = u32(b, s + 10); cs.yosiz = u32(b, s + 14);
        cs.xtsiz = u32(b, s + 18); cs.ytsiz = u32(b, s + 22);
        cs.xtosiz = u32(b, s + 26); cs.ytosiz = u32(b, s + 30);
        const n = u16(b, s + 34);
        cs.components = [];
        for (let i = 0; i < n; i++) {
          const o = s + 36 + 3 * i;
          cs.components.push({ bits: (b[o] & 0x7f) + 1, signed: !!(b[o] & 0x80), dx: b[o + 1], dy: b[o + 2] });
        }
      } else if (mk === 0x52) { // COD
        cs.codingStyle = b[s];
        cs.progression = b[s + 1];
        cs.layers = u16(b, s + 2);
        cs.mct = b[s + 4];
        cs.levels = b[s + 5];
        cs.codeBlock = [Math.pow(2, (b[s + 6] & 15) + 2), Math.pow(2, (b[s + 7] & 15) + 2)];
        cs.codeBlockStyle = b[s + 8];
        cs.reversible = b[s + 9] === 1;
      } else if (mk === 0x53) { // COC
        const n = cs.components ? cs.components.length : 0;
        const o = s + (n < 257 ? 1 : 2);
        cs.cocLevels.push(b[o + 1]);
      } else if (mk === 0x64) { // COM
        const reg = u16(b, s);
        const txt = b.subarray(s + 2, s + L - 2);
        cs.comments.push(reg === 1 ? latin1.decode(txt) : "(binary comment, " + txt.length + " bytes)");
      } else if (mk === 0x50) {
        cs.htj2k = true;
      }
      p = s + L - 2;
    }
    if (!cs.components) throw new Error("The JPEG 2000 codestream has no SIZ marker.");
    if (cs.levels === undefined) throw new Error("The JPEG 2000 codestream has no COD marker in its main header.");
    cs.minLevels = Math.min.apply(null, [cs.levels].concat(cs.cocLevels));
    return cs;
  }

  function sizeAtLevel(cs, comp, r) {
    const x0 = Math.ceil(cs.xosiz / comp.dx), x1 = Math.ceil(cs.xsiz / comp.dx);
    const y0 = Math.ceil(cs.yosiz / comp.dy), y1 = Math.ceil(cs.ysiz / comp.dy);
    return { w: cdivpow2(x1, r) - cdivpow2(x0, r), h: cdivpow2(y1, r) - cdivpow2(y0, r) };
  }

  const PROG = ["LRCP", "RLCP", "RPCL", "PCRL", "CPRL"];

  // ------------------------------------------------------------------ GeoJP2
  function parseGeoJP2(data) {
    if (data.length < 8) return null;
    const le = data[0] === 0x49 && data[1] === 0x49;
    if (!le && !(data[0] === 0x4d && data[1] === 0x4d)) return null;
    const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const g16 = (o) => dv.getUint16(o, le), g32 = (o) => dv.getUint32(o, le);
    if (g16(2) !== 42) return null;
    const ifd = g32(4);
    const n = g16(ifd);
    const SZ = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8 };
    const tags = {};
    for (let i = 0; i < n; i++) {
      const e = ifd + 2 + 12 * i;
      const tag = g16(e), type = g16(e + 2), count = g32(e + 4);
      const size = (SZ[type] || 1) * count;
      const vo = size <= 4 ? e + 8 : g32(e + 8);
      if (vo + size > data.length) continue;
      let v;
      if (type === 2) v = latin1.decode(data.subarray(vo, vo + count));
      else {
        v = [];
        for (let k = 0; k < count; k++) {
          if (type === 3) v.push(g16(vo + 2 * k));
          else if (type === 4) v.push(g32(vo + 4 * k));
          else if (type === 12) v.push(dv.getFloat64(vo + 8 * k, le));
          else if (type === 11) v.push(dv.getFloat32(vo + 4 * k, le));
          else if (type === 8) v.push(dv.getInt16(vo + 2 * k, le));
          else if (type === 9) v.push(dv.getInt32(vo + 4 * k, le));
          else v.push(data[vo + k]);
        }
      }
      tags[tag] = v;
    }
    const geo = { source: "GeoJP2 (uuid box with embedded GeoTIFF tags)" };
    if (tags[33550]) geo.modelPixelScale = tags[33550];
    if (tags[33922]) geo.modelTiepoint = tags[33922];
    if (tags[34264]) geo.modelTransformation = tags[34264];
    const keys = {};
    const dir = tags[34735];
    if (dir && dir.length >= 4) {
      const dbl = tags[34736] || [], asc = tags[34737] || "";
      for (let i = 0; i < dir[3]; i++) {
        const o = 4 + 4 * i;
        if (o + 3 >= dir.length) break;
        const id = dir[o], loc = dir[o + 1], cnt = dir[o + 2], val = dir[o + 3];
        let v;
        if (loc === 0) v = val;
        else if (loc === 34736) v = cnt === 1 ? dbl[val] : dbl.slice(val, val + cnt);
        else if (loc === 34737) v = asc.substr(val, cnt).replace(/[|\u0000]+$/, "");
        else v = null;
        keys[GEOKEY_NAMES[id] || "GeoKey" + id] = v;
      }
    }
    geo.geoKeys = keys;
    const model = keys.GTModelTypeGeoKey;
    const pointMode = keys.GTRasterTypeGeoKey === 2;
    geo.rasterType = pointMode ? "PixelIsPoint" : "PixelIsArea";
    let epsg = null;
    if (model === 1 && keys.ProjectedCSTypeGeoKey && keys.ProjectedCSTypeGeoKey !== 32767) epsg = keys.ProjectedCSTypeGeoKey;
    else if (model === 2 && keys.GeographicTypeGeoKey && keys.GeographicTypeGeoKey !== 32767) epsg = keys.GeographicTypeGeoKey;
    else if (keys.ProjectedCSTypeGeoKey && keys.ProjectedCSTypeGeoKey !== 32767) epsg = keys.ProjectedCSTypeGeoKey;
    else if (keys.GeographicTypeGeoKey && keys.GeographicTypeGeoKey !== 32767) epsg = keys.GeographicTypeGeoKey;
    geo.crs = {
      epsg, geographic: model === 2 || (model === undefined && epsg !== null && isGeographicEpsg(epsg)),
      citation: keys.PCSCitationGeoKey || keys.GTCitationGeoKey || keys.GeogCitationGeoKey || null,
    };
    // GDAL-style geotransform for the pixel corner of the full-resolution grid
    let gt = null;
    const half = pointMode ? 0.5 : 0;
    if (geo.modelTransformation && geo.modelTransformation.length >= 8) {
      const t = geo.modelTransformation;
      gt = [t[3], t[0], t[1], t[7], t[4], t[5]];
      if (pointMode) { gt[0] -= 0.5 * (gt[1] + gt[2]); gt[3] -= 0.5 * (gt[4] + gt[5]); }
    } else if (geo.modelTiepoint && geo.modelTiepoint.length >= 6 && geo.modelPixelScale && geo.modelPixelScale.length >= 2) {
      const tp = geo.modelTiepoint, sc = geo.modelPixelScale;
      gt = [tp[3] - (tp[0] + half) * sc[0], sc[0], 0, tp[4] + (tp[1] + half) * sc[1], 0, -sc[1]];
    }
    if (!gt) return null;
    geo.geoTransform = gt;
    geo.units = linearUnits(keys, geo.crs);
    return geo;
  }

  const GEOKEY_NAMES = {
    1024: "GTModelTypeGeoKey", 1025: "GTRasterTypeGeoKey", 1026: "GTCitationGeoKey", 2048: "GeographicTypeGeoKey",
    2049: "GeogCitationGeoKey", 2050: "GeogGeodeticDatumGeoKey", 2051: "GeogPrimeMeridianGeoKey",
    2052: "GeogLinearUnitsGeoKey", 2054: "GeogAngularUnitsGeoKey", 2056: "GeogEllipsoidGeoKey",
    2057: "GeogSemiMajorAxisGeoKey", 2058: "GeogSemiMinorAxisGeoKey", 2059: "GeogInvFlatteningGeoKey",
    3072: "ProjectedCSTypeGeoKey", 3073: "PCSCitationGeoKey", 3074: "ProjectionGeoKey", 3075: "ProjCoordTransGeoKey",
    3076: "ProjLinearUnitsGeoKey", 3078: "ProjStdParallel1GeoKey", 3079: "ProjStdParallel2GeoKey",
    3080: "ProjNatOriginLongGeoKey", 3081: "ProjNatOriginLatGeoKey", 3082: "ProjFalseEastingGeoKey",
    3083: "ProjFalseNorthingGeoKey", 3088: "ProjCenterLongGeoKey", 3089: "ProjCenterLatGeoKey",
    3092: "ProjScaleAtNatOriginGeoKey", 4096: "VerticalCSTypeGeoKey", 4099: "VerticalUnitsGeoKey",
  };

  function isGeographicEpsg(code) {
    return code >= 4000 && code < 5000 && code !== 4978 && code !== 4936;
  }

  function linearUnits(keys, crs) {
    if (crs.geographic) return { x: "degrees_east", y: "degrees_north" };
    const u = keys && keys.ProjLinearUnitsGeoKey;
    if (u === 9001) return { x: "m", y: "m" };
    if (u === 9002) return { x: "ft", y: "ft" };
    if (u === 9003) return { x: "US survey ft", y: "US survey ft" };
    const e = crs.epsg;
    if (e && ((e >= 32601 && e <= 32660) || (e >= 32701 && e <= 32760) || (e >= 25828 && e <= 25838) || e === 3857 || e === 3035 || e === 2154)) return { x: "m", y: "m" };
    return { x: "", y: "" };
  }

  // ------------------------------------------------------------------ GMLJP2
  function parseGML(xmlList) {
    for (const x of xmlList) {
      const t = x.text;
      const m = t.match(/<([\w.-]+:)?RectifiedGrid\b([^>]*)>([\s\S]*?)<\/([\w.-]+:)?RectifiedGrid>/);
      if (!m) continue;
      const attrs = m[2], body = m[3];
      const num = (s) => s.trim().split(/[\s,]+/).filter(Boolean).map(Number);
      let origin = null, srs = null;
      const om = body.match(/<([\w.-]+:)?origin\b[^>]*>([\s\S]*?)<\/([\w.-]+:)?origin>/);
      if (om) {
        const pm = om[2].match(/<([\w.-]+:)?(pos|coordinates)\b[^>]*>([^<]*)</);
        if (pm) origin = num(pm[3]);
        const sm = om[2].match(/srsName\s*=\s*"([^"]*)"/);
        if (sm) srs = sm[1];
      }
      const ov = [];
      const re = /<([\w.-]+:)?offsetVector\b([^>]*)>([^<]*)</g;
      let k;
      while ((k = re.exec(body))) { ov.push(num(k[3])); if (!srs) { const s2 = k[2].match(/srsName\s*=\s*"([^"]*)"/); if (s2) srs = s2[1]; } }
      if (!srs) { const s3 = attrs.match(/srsName\s*=\s*"([^"]*)"/); if (s3) srs = s3[1]; }
      if (!srs) { const s4 = t.match(/srsName\s*=\s*"([^"]*)"/); if (s4) srs = s4[1]; }
      if (!origin || origin.length < 2 || ov.length < 2 || ov[0].length < 2 || ov[1].length < 2) continue;
      if (![origin[0], origin[1], ov[0][0], ov[0][1], ov[1][0], ov[1][1]].every(isFinite)) continue;
      let epsg = null;
      if (srs) {
        const em = srs.match(/EPSG(?:\/[\d.]+\/|:+(?:[\d.]*:)?)(\d+)\s*$/i) || srs.match(/EPSG\D+(\d+)\s*$/i);
        if (em) epsg = +em[1];
      }
      const crs84 = !!(srs && /CRS:?84$/i.test(srs));
      const geographic = crs84 || (epsg !== null && isGeographicEpsg(epsg));
      const geo = {
        source: "GMLJP2 (" + (/gmljp2\/2\.0/.test(t) ? "version 2" : "version 1") + " XML" + (x.label ? ", label " + x.label : "") + ")",
        srsName: srs, origin, offsetVectors: [ov[0], ov[1]],
        crs: { epsg, geographic, srsName: srs },
      };
      // pixel (c, r) centre = origin + c * v1 + r * v2 (CRS axis order); find which CRS axis follows columns
      const v1 = ov[0], v2 = ov[1];
      if (v1[1] === 0 && v2[0] === 0 && v1[0] !== 0 && v2[1] !== 0) {
        geo.geoTransform = [origin[0] - 0.5 * v1[0], v1[0], 0, origin[1] - 0.5 * v2[1], 0, v2[1]];
        geo.axisOrder = "x,y";
      } else if (v1[0] === 0 && v2[1] === 0 && v1[1] !== 0 && v2[0] !== 0) {
        // CRS axis order is (northing/lat, easting/lon): columns follow axis 2
        geo.geoTransform = [origin[1] - 0.5 * v1[1], v1[1], 0, origin[0] - 0.5 * v2[0], 0, v2[0]];
        geo.axisOrder = "y,x (CRS lists latitude/northing first)";
      } else {
        // rotated / sheared grid: keep a general affine in CRS axis order
        geo.geoTransform = [origin[0] - 0.5 * (v1[0] + v2[0]), v1[0], v2[0], origin[1] - 0.5 * (v1[1] + v2[1]), v1[1], v2[1]];
        geo.axisOrder = "x,y";
        geo.rotated = true;
      }
      geo.units = linearUnits(null, geo.crs);
      return geo;
    }
    return null;
  }

  // ------------------------------------------------------------------ main read
  async function read(file, ctx) {
    const name = file.name || "image.jp2";
    if (file.size > MAX_FILE) {
      throw new Error("This JPEG 2000 file is " + (file.size / 1048576).toFixed(0) + " MB, too large for this browser tab (limit 400 MB). " + TOO_LARGE_TOOL + ".");
    }
    const head = await readBytes(file, 0, Math.min(file.size, 16));
    const out = { meta: {}, jp2c: [], colr: [], xml: [], uuids: [], warnings: [], pclr: null, cmap: null, cdef: null, lastLabel: null };
    let boxes = null, container;
    if (head.length >= 4 && head[0] === 0xff && head[1] === 0x4f && head[2] === 0xff && head[3] === 0x51) {
      container = "J2K";
      out.jp2c.push({ start: 0, end: file.size });
    } else if (head.length >= 12 && u32(head, 0) === 12 && fourcc(head, 4) === "jP  ") {
      boxes = await walkBoxes(file, 0, file.size, 0, out, []);
      const br = out.meta.fileType ? out.meta.fileType.brand : "jp2";
      container = br === "jpx" || br === "jpxb" ? "JPX" : br === "jph" ? "JPH" : "JP2";
      if (!out.jp2c.length) {
        if (boxes.some((b) => b.type === "ftbl")) throw new Error("This JPX file stores its codestream in fragments (fragment table box), which this reader does not support. " + TOO_LARGE_TOOL + " to convert it.");
        throw new Error("No JPEG 2000 codestream (jp2c box) was found in this file.");
      }
    } else {
      throw new Error("This is not a JPEG 2000 file (no JP2 signature box and no J2K codestream marker FF4F FF51).");
    }

    // ---- codestream header
    const csRange = out.jp2c[0];
    const csHead = await readBytes(file, csRange.start, Math.min(csRange.end, csRange.start + 262144));
    const cs = parseCodestreamHeader(csHead);
    const comps = cs.components;
    const nc = comps.length;
    if (comps.some((c) => c.dx !== 1 || c.dy !== 1)) {
      throw new Error("This JPEG 2000 image has sub-sampled components (e.g. 4:2:0 chroma), which this reader does not support. " + TOO_LARGE_TOOL + " to convert it.");
    }
    if (comps.some((c) => c.bits > 16)) {
      throw new Error("This JPEG 2000 image has components deeper than 16 bits (" + Math.max.apply(null, comps.map((c) => c.bits)) + "-bit), which this reader does not support. " + TOO_LARGE_TOOL + ".");
    }
    if (nc !== 1 && nc !== 3) {
      throw new Error("This JPEG 2000 image has " + nc + " components (bands). The in-browser decoder (OpenJPEG WebAssembly) only handles " +
        "1-band (grey / single band) and 3-band (RGB) images. " + TOO_LARGE_TOOL + " to split it into single-band files (e.g. gdal_translate -b 1).");
    }
    const bytesOf = (c) => (c.bits > 8 ? 2 : 1);
    if (comps.some((c) => bytesOf(c) !== bytesOf(comps[0]) || c.signed !== comps[0].signed)) {
      throw new Error("This JPEG 2000 image mixes component bit depths or signedness (e.g. 8-bit and 16-bit bands), which this reader does not support. " + TOO_LARGE_TOOL + ".");
    }
    const full = sizeAtLevel(cs, comps[0], 0);
    let level = 0;
    for (;;) {
      const s = sizeAtLevel(cs, comps[0], level);
      if (s.w * s.h <= MAX_VALUES && s.w * s.h * nc <= MAX_DECODE) break;
      level++;
      if (level > cs.minLevels) {
        throw new Error("This JPEG 2000 image (" + full.w + " x " + full.h + " x " + nc + " bands) is too large for this browser tab even at its smallest stored resolution. " + TOO_LARGE_TOOL + ".");
      }
    }
    const red = sizeAtLevel(cs, comps[0], level);
    const W = red.w, H = red.h;

    // ---- georeferencing (GeoJP2 first, like GDAL, then GMLJP2)
    let geo = null;
    const gj = out.uuids.find((u) => u.id === GEOJP2_UUID);
    let gml = null;
    try { gml = parseGML(out.xml); } catch (e) { out.warnings.push("Could not read the GMLJP2 XML: " + e.message); }
    if (gj) { try { geo = parseGeoJP2(gj.data); } catch (e) { out.warnings.push("Could not read the GeoJP2 box: " + e.message); } }
    if (!geo && gml) geo = gml;

    const f = Math.pow(2, level);
    let xCoords = null, yCoords = null;
    const dims = geo && geo.crs.geographic ? ["lat", "lon"] : ["y", "x"];
    if (geo && !geo.rotated && geo.geoTransform[2] === 0 && geo.geoTransform[4] === 0) {
      const gt = geo.geoTransform;
      xCoords = new Array(W); yCoords = new Array(H);
      for (let c = 0; c < W; c++) xCoords[c] = gt[0] + (c + 0.5) * f * gt[1];
      for (let r = 0; r < H; r++) yCoords[r] = gt[3] + (r + 0.5) * f * gt[5];
    }

    // ---- output channels (palette / cmap / cdef)
    const enumcs = out.colr.length && out.colr[0].enumeratedColourspace;
    let channels; // [{source component, palette column or -1}]
    if (out.pclr && out.cmap) {
      channels = out.cmap.map((m) => ({ comp: m.component, pcol: m.type === 1 ? m.paletteColumn : -1 }));
    } else {
      channels = comps.map((_, i) => ({ comp: i, pcol: -1 }));
    }
    const cnames = CHANNEL_NAMES[enumcs] || null;
    const nColour = channels.filter((_, i) => { const d = out.cdef && out.cdef.find((x) => x.channel === i); return !(d && (d.type === 1 || d.type === 2)); }).length;
    const useNames = !!cnames && nColour > 1 && nColour === cnames.length;
    let colourIndex = 0;
    channels.forEach((ch, i) => {
      let nm = null;
      const def = out.cdef && out.cdef.find((d) => d.channel === i);
      if (def && (def.type === 1 || def.type === 2)) nm = def.type === 1 ? "alpha" : "alpha_premultiplied";
      else {
        const asoc = def && def.association >= 1 && def.association < 65535 ? def.association - 1 : colourIndex;
        if (useNames && asoc < cnames.length) nm = cnames[asoc];
        colourIndex++;
      }
      ch.name = nm || "band_" + (i + 1);
      if (ch.pcol >= 0) {
        const col = out.pclr.columns[ch.pcol];
        ch.bits = col.bits; ch.signed = col.signed;
      } else {
        ch.bits = comps[ch.comp].bits; ch.signed = comps[ch.comp].signed;
      }
      ch.dtype = (ch.signed ? "int" : "uint") + (ch.bits > 8 ? "16" : "8");
    });
    // unique names
    const seen = {};
    channels.forEach((ch) => { if (seen[ch.name]) ch.name += "_" + (++seen[ch.name]); else seen[ch.name] = 1; });

    // ---- metadata
    const lossy = !cs.reversible;
    const meta = out.meta;
    meta.container = container;
    meta.fileName = name;
    meta.fileSize = file.size;
    meta.codestream = {
      width: cs.xsiz - cs.xosiz, height: cs.ysiz - cs.yosiz, imageOffset: [cs.xosiz, cs.yosiz],
      tileSize: [cs.xtsiz, cs.ytsiz], tileOffset: [cs.xtosiz, cs.ytosiz],
      tiles: [Math.ceil((cs.xsiz - cs.xtosiz) / cs.xtsiz), Math.ceil((cs.ysiz - cs.ytosiz) / cs.ytsiz)],
      components: comps, profile: cs.rsiz, htj2k: !!(cs.htj2k || (cs.rsiz & 0x4000)),
      progressionOrder: PROG[cs.progression] || cs.progression, qualityLayers: cs.layers,
      decompositionLevels: cs.levels, codeBlockSize: cs.codeBlock, multipleComponentTransform: !!cs.mct,
      wavelet: cs.reversible ? "5/3 reversible (lossless capable)" : "9/7 irreversible (lossy)",
      comments: cs.comments, codestreamBytes: csRange.end - csRange.start, codestreamCount: out.jp2c.length,
    };
    if (out.colr.length) meta.colourSpecifications = out.colr;
    meta.decoding = {
      decoder: CODEC_LABEL,
      resolutionLevel: level, scale: 1 / f, width: W, height: H, fullWidth: full.w, fullHeight: full.h,
    };
    if (geo) {
      const g = Object.assign({}, geo);
      delete g.units;
      g.coordinateUnits = geo.units;
      g.dims = dims;
      g.pixelSizeFullResolution = [geo.geoTransform[1], geo.geoTransform[5]];
      g.bounds = {
        west: geo.geoTransform[0], north: geo.geoTransform[3],
        east: geo.geoTransform[0] + full.w * geo.geoTransform[1] + full.h * geo.geoTransform[2],
        south: geo.geoTransform[3] + full.w * geo.geoTransform[4] + full.h * geo.geoTransform[5],
      };
      g.note = "geoTransform is GDAL-style [x0, dx, rx, y0, ry, dy] for pixel corners at full resolution; coordinates are pixel centres.";
      meta.georeference = g;
    }
    if (gj && gml && geo !== gml) meta.gmljp2 = Object.assign({}, gml, { units: undefined, note: "GMLJP2 also present; GeoJP2 was used." });
    const xmp = out.uuids.find((u) => u.id === XMP_UUID);
    if (xmp) meta.xmp = td.decode(xmp.data).slice(0, 20000);
    const otherUuids = out.uuids.filter((u) => u.id !== GEOJP2_UUID && u.id !== XMP_UUID).map((u) => ({ uuid: u.id, bytes: u.data.length }));
    if (otherUuids.length) meta.uuidBoxes = otherUuids;
    if (out.xml.length) meta.xmlBoxes = out.xml.map((x) => ({ path: x.path, label: x.label, characters: x.text.length, text: x.text.length > 20000 ? x.text.slice(0, 20000) + " ..." : x.text }));
    if (out.warnings.length) meta.warnings = out.warnings;

    // ---- header text
    const lines = [];
    lines.push("JPEG 2000 " + container + ": " + name + " (" + fmtInt(file.size) + " bytes)");
    if (boxes) {
      lines.push("", "Boxes:");
      const dump = (list, ind) => list.forEach((b) => {
        lines.push(ind + "'" + b.type + "' " + (NAMES[b.type] || "") + " @" + b.offset + " len " + fmtInt(b.length) +
          (b.uuid ? " uuid " + b.uuid + (b.uuid === GEOJP2_UUID ? " (GeoJP2)" : b.uuid === XMP_UUID ? " (XMP)" : "") : "") +
          (b.label ? " label '" + b.label + "'" : ""));
        if (b.children) dump(b.children, ind + "  ");
      });
      dump(boxes, "  ");
    }
    lines.push("", "Codestream: " + meta.codestream.width + " x " + meta.codestream.height + ", " + nc + " component(s): " +
      comps.map((c) => (c.signed ? "int" : "uint") + c.bits).join(", "));
    lines.push("  tiles " + cs.xtsiz + " x " + cs.ytsiz + " (" + meta.codestream.tiles.join(" x ") + "), " + cs.levels + " decomposition levels, " +
      cs.layers + " quality layer(s), progression " + meta.codestream.progressionOrder + ", wavelet " + meta.codestream.wavelet +
      (cs.mct ? ", colour transform" : ""));
    cs.comments.forEach((c) => lines.push("  comment: " + c));
    if (out.colr.length) lines.push("Colour: " + out.colr.map((c) => c.name).join("; "));
    if (geo) {
      lines.push("", "Georeference (" + geo.source + "):");
      lines.push("  CRS: " + (geo.crs.epsg ? "EPSG:" + geo.crs.epsg : "") + (geo.crs.srsName ? " " + geo.crs.srsName : "") + (geo.crs.citation ? " " + geo.crs.citation : ""));
      lines.push("  geotransform: [" + geo.geoTransform.join(", ") + "]");
    }
    if (level > 0) lines.push("", "Decoded at reduced resolution level " + level + ": " + W + " x " + H + " (full " + full.w + " x " + full.h + ").");
    out.xml.forEach((x, i) => { lines.push("", "XML box " + (i + 1) + (x.label ? " (" + x.label + ")" : "") + ":", x.text.length > 20000 ? x.text.slice(0, 20000) + " ..." : x.text); });
    const headerText = lines.join("\n");

    // ---- notes
    const notes = ["Decoded with OpenJPEG (WebAssembly)."];
    if (level > 0) {
      notes.push("The full image (" + full.w + " x " + full.h + (nc > 1 ? " x " + nc + " bands" : "") + ") exceeds the browser limit of " +
        fmtInt(MAX_VALUES) + " values per band" + (nc > 1 ? " / " + fmtInt(MAX_DECODE) + " values in total" : "") +
        ", so resolution level " + level + " (1/" + f + " scale, " + W + " x " + H + ") was decoded instead. Use GDAL for the full-resolution data.");
    }
    if (lossy) notes.push("Lossy (irreversible 9/7 wavelet) compression: values are close to, not identical to, the original data.");
    if (out.pclr && out.cmap) notes.push("Applied the JP2 colour palette (" + out.pclr.entries + " entries).");
    if (enumcs === 18 || enumcs === 24) notes.push("Colour space is sYCC: channels are Y, Cb, Cr (not converted to RGB).");
    if (out.jp2c.length > 1) notes.push("The file holds " + out.jp2c.length + " codestreams; only the first was decoded.");
    if (csRange.truncated) notes.push("The codestream box is truncated; missing parts may be blank.");
    if (geo) {
      if (xCoords) notes.push("Coordinates (" + dims.join(", ") + ") are pixel centres from " + geo.source.split(" (")[0] + (geo.crs.epsg ? ", EPSG:" + geo.crs.epsg : "") + ".");
      else notes.push("The georeferenced grid is rotated, so 1-D coordinates cannot be given; see metadata.georeference.geoTransform.");
    }

    // ---- shared decode (once for all bands)
    let decodePromise = null;
    const decodeAll = () => {
      if (!decodePromise) {
        decodePromise = (async () => {
          const M = await newCodec(ctx);
          const bytes = await readBytes(file, csRange.start, csRange.end);
          // The WebAssembly wrapper clamps signed 8-bit output at 0. Decode such components as unsigned
          // instead (clear the SIZ sign bit) and subtract the DC offset 2^(bits-1) afterwards: identical result.
          const signed8 = comps[0].signed && comps[0].bits <= 8;
          if (signed8) {
            if (bytes[2] !== 0xff || bytes[3] !== 0x51) throw new Error("Unexpected JPEG 2000 header layout (SIZ marker not after SOC).");
            for (let k = 0; k < nc; k++) bytes[42 + 3 * k] &= 0x7f;
          }
          const dec = new M.J2KDecoder();
          let raw, fi;
          try {
            dec.getEncodedBuffer(bytes.length).set(bytes);
            try {
              if (level > 0) dec.decodeSubResolution(level, 0); else dec.decode();
            } catch (e) {
              throw new Error("OpenJPEG could not decode this JPEG 2000 codestream" + (e && e.message ? " (" + e.message + ")" : "") + ". The file may be corrupt or use an unsupported feature.");
            }
            fi = dec.getFrameInfo();
            const db = dec.getDecodedBuffer();
            raw = new Uint8Array(db.length);
            raw.set(db);
          } finally {
            try { dec.delete(); } catch (e) { /* ignore */ }
          }
          const bpp = comps[0].bits > 8 ? 2 : 1;
          const N = W * H;
          if (fi.componentCount !== nc || raw.length !== N * nc * bpp) {
            throw new Error("The JPEG 2000 decoder returned " + fmtInt(raw.length) + " bytes for " + fi.componentCount + " components; expected " +
              fmtInt(N * nc * bpp) + " (" + W + " x " + H + " x " + nc + "). The file may be corrupt.");
          }
          let all;
          if (bpp === 2) all = comps[0].signed ? new Int16Array(raw.buffer) : new Uint16Array(raw.buffer);
          else if (signed8) {
            all = new Int8Array(raw.length);
            const sh = comps.map((c) => Math.pow(2, c.bits - 1));
            for (let i = 0; i < raw.length; i++) all[i] = raw[i] - sh[i % nc];
          } else all = raw;
          const planes = [];
          for (let k = 0; k < nc; k++) {
            if (nc === 1) { planes.push(all); break; }
            const pl = new all.constructor(N);
            for (let i = 0, j = k; i < N; i++, j += nc) pl[i] = all[j];
            planes.push(pl);
          }
          return planes;
        })().catch((e) => { decodePromise = null; throw e; });
      }
      return decodePromise;
    };

    const ARR = { uint8: Uint8Array, int8: Int8Array, uint16: Uint16Array, int16: Int16Array };
    const channelValues = async (ch) => {
      const planes = await decodeAll();
      const src = planes[ch.comp];
      if (!src) throw new Error("Channel refers to a missing component " + ch.comp + ".");
      if (ch.pcol < 0) return src;
      if (ch._pal) return ch._pal;
      const lut = out.pclr.lut[ch.pcol], n = lut.length;
      const o = new ARR[ch.dtype](src.length);
      for (let i = 0; i < src.length; i++) { const v = src[i]; o[i] = lut[v < 0 ? 0 : v >= n ? n - 1 : v]; }
      ch._pal = o;
      return o;
    };

    const base = name.replace(/\.[^.]*$/, "");
    const items = channels.map((ch, i) => {
      const attrs = {
        component: ch.comp, bitDepth: ch.bits, signed: ch.signed,
        compression: lossy ? "JPEG 2000 lossy (9/7)" : "JPEG 2000 reversible (5/3)",
        resolutionLevel: level, fullResolution: [full.h, full.w],
      };
      if (ch.pcol >= 0) attrs.paletteColumn = ch.pcol;
      if (geo) { attrs.crs = geo.crs.epsg ? "EPSG:" + geo.crs.epsg : geo.crs.srsName || ""; attrs.geoTransform = geo.geoTransform; }
      const label = (channels.length === 1 ? base : ch.name) + " (" + ch.dtype + (ch.bits % 8 ? ", " + ch.bits + "-bit" : "") + ", " + W + " x " + H + ")";
      return {
        kind: "dataset", id: "jp2:" + ch.name, name: ch.name, label,
        shape: [H, W], dims: dims.slice(), dtype: ch.dtype, units: "", attrs,
        isCoordinate: false, numeric: true, flipY: false,
        read: async () => ({ values: await channelValues(ch), shape: [H, W], dims: dims.slice(), coords: [yCoords, xCoords], notes: notes.slice() }),
      };
    });
    if (xCoords && yCoords) {
      const u = geo.units || { x: "", y: "" };
      [[dims[0], yCoords, u.y], [dims[1], xCoords, u.x]].forEach(([d, arr, unit]) => {
        items.push({
          kind: "dataset", id: "jp2:" + d, name: d, label: d + " (pixel centres, " + arr.length + ")",
          shape: [arr.length], dims: [d], dtype: "float64", units: unit, attrs: { crs: geo.crs.epsg ? "EPSG:" + geo.crs.epsg : geo.crs.srsName || "" },
          isCoordinate: true, numeric: true, flipY: false,
          read: async () => ({ values: Float64Array.from(arr), shape: [arr.length], dims: [d], coords: [arr], notes: ["Pixel-centre coordinates from " + geo.source.split(" (")[0] + "."] }),
        });
      });
    }

    return {
      format: container === "J2K" ? "JPEG 2000 codestream" : container === "JPX" ? "JPEG 2000 (JPX)" : "JPEG 2000 (JP2)",
      metadata: meta, headerText, items,
    };
  }

  R.jp2 = {
    extensions: [".jp2", ".j2k", ".j2c", ".jpx", ".jpf", ".jpc"],
    sniff(head) {
      if (!head || head.length < 4) return false;
      if (head[0] === 0xff && head[1] === 0x4f && head[2] === 0xff && head[3] === 0x51) return true;
      return head.length >= 12 && head[0] === 0 && head[1] === 0 && head[2] === 0 && head[3] === 0x0c &&
        head[4] === 0x6a && head[5] === 0x50 && head[6] === 0x20 && head[7] === 0x20 &&
        head[8] === 0x0d && head[9] === 0x0a && head[10] === 0x87 && head[11] === 0x0a;
    },
    read,
  };
})();
