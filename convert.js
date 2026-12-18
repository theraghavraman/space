/* SPACE converter core.
   Turns decoded science data (arrays with a shape, or tables) into files that
   everyday tools open: CSV, TSV, JSON, XLSX and PNG. It has no dependencies of
   its own; viewer.js passes in fflate (for PNG and ZIP) and SheetJS (for XLSX)
   when they are needed. Everything runs locally in the browser. */
(() => {
  "use strict";

  const LIMITS = {
    longCsvValues: 10_000_000,   // one CSV row per value
    jsonValues: 5_000_000,
    xlsxRows: 1_048_575,          // Excel row limit, minus the header row
    xlsxCols: 16_384,
    pngPixels: 64_000_000,
    pngPlanes: 500,
    tableRows: 2_000_000
  };

  /* ---------- plain values ---------- */
  function plain(value) {
    if (value == null) return null;
    if (typeof value === "bigint") return Number.isSafeInteger(Number(value)) ? Number(value) : String(value);
    if (typeof value === "number") return Number.isFinite(value) ? value : null;
    if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();
    if (ArrayBuffer.isView(value) && !(value instanceof DataView)) return Array.from(value, plain);
    if (value instanceof ArrayBuffer) return Array.from(new Uint8Array(value));
    if (Array.isArray(value)) return value.map(plain);
    if (typeof value === "object") {
      if (typeof value.toJSON === "function" && Object.getPrototypeOf(value) !== Object.prototype) {
        try { return plain(value.toJSON()); } catch (_) { /* fall through */ }
      }
      if (typeof value.toArray === "function" && Object.getPrototypeOf(value) !== Object.prototype) {
        try { return plain(value.toArray()); } catch (_) { /* fall through */ }
      }
      const out = {};
      for (const key of Object.keys(value)) out[key] = plain(value[key]);
      return out;
    }
    return value;
  }
  const toJSON = (value, indent = 2) => JSON.stringify(plain(value), null, indent);

  /* Shortest text that reads back as the same float32. Avoids 273.1000061035156. */
  function formatFloat32(v) {
    if (!Number.isFinite(v)) return Number.isNaN(v) ? "" : String(v);
    if (Number.isInteger(v) && Math.abs(v) < 1e15) return String(v);
    for (let p = 6; p <= 9; p++) {
      const s = v.toPrecision(p);
      if (Math.fround(Number(s)) === v) return String(Number(s));
    }
    return String(v);
  }
  function formatterFor(values) {
    if (values instanceof Float32Array) return formatFloat32;
    return (v) => (typeof v === "number" && Number.isNaN(v)) ? "" : v;
  }
  const valueForJson = (values) => values instanceof Float32Array
    ? (v) => (Number.isFinite(v) ? Number(formatFloat32(v)) : null)
    : (v) => plain(v);

  /* ---------- CSV ---------- */
  function cell(value, delimiter) {
    const v = plain(value);
    if (v == null) return "";
    let s = typeof v === "object" ? JSON.stringify(v) : String(v);
    if (s.includes(delimiter) || /["\r\n]/.test(s)) s = '"' + s.replace(/"/g, '""') + '"';
    return s;
  }
  function delimitedBlob(fields, rows, delimiter = ",") {
    const parts = [];
    let buffer = "\ufeff" + fields.map((f) => cell(f, delimiter)).join(delimiter) + "\r\n";
    for (const row of rows) {
      let line = "";
      for (let i = 0; i < row.length; i++) line += (i ? delimiter : "") + cell(row[i], delimiter);
      buffer += line + "\r\n";
      if (buffer.length > 1 << 20) { parts.push(buffer); buffer = ""; }
    }
    parts.push(buffer);
    return new Blob(parts, { type: delimiter === "\t" ? "text/tab-separated-values;charset=utf-8" : "text/csv;charset=utf-8" });
  }

  /* ---------- arrays with a shape ---------- */
  const product = (shape) => shape.reduce((a, b) => a * Number(b), 1);

  function* longRows(values, shape, coords, fmt) {
    const nd = shape.length, idx = new Array(nd).fill(0), n = values.length;
    for (let i = 0; i < n; i++) {
      const row = new Array(nd + 1);
      for (let d = 0; d < nd; d++) { const c = coords && coords[d]; row[d] = c ? c[idx[d]] : idx[d]; }
      row[nd] = fmt(values[i]);
      yield row;
      for (let d = nd - 1; d >= 0; d--) { if (++idx[d] < shape[d]) break; idx[d] = 0; }
    }
  }
  function* gridRows(values, height, width, offset, fmt, rowCoord) {
    for (let y = 0; y < height; y++) {
      const row = new Array(width + 1);
      row[0] = rowCoord ? rowCoord[y] : y;
      const base = offset + y * width;
      for (let x = 0; x < width; x++) row[x + 1] = fmt(values[base + x]);
      yield row;
    }
  }
  function nest(values, shape, map) {
    if (shape.length <= 1) return Array.from(values, map);
    const inner = shape.slice(1), step = product(inner), out = [];
    for (let i = 0; i < shape[0]; i++) out.push(nest(values.subarray ? values.subarray(i * step, (i + 1) * step) : values.slice(i * step, (i + 1) * step), inner, map));
    return out;
  }

  function checkData(data) {
    if (!data || !data.values) throw new Error("No values were decoded for this dataset.");
    const shape = (data.shape && data.shape.length ? data.shape : [data.values.length]).map(Number);
    if (product(shape) !== data.values.length) throw new Error("Decoded values (" + data.values.length + ") do not match the shape " + shape.join(" × ") + ".");
    return shape;
  }
  /* The two last axes are treated as rows × columns of an image or grid. */
  function planeInfo(shape) {
    if (shape.length < 2) return null;
    const height = shape[shape.length - 2], width = shape[shape.length - 1];
    return { height, width, planes: product(shape.slice(0, -2)), lead: shape.slice(0, -2) };
  }
  function planeLabel(index, lead, names, coords) {
    const parts = []; let rest = index;
    for (let d = lead.length - 1; d >= 0; d--) {
      const i = rest % lead[d], c = coords && coords[d] ? plain(coords[d][i]) : null;
      let label = c != null && c !== "" ? String(c) : String(i);
      if (/^\d{4}-\d{2}-\d{2}T00:00:00(\.0+)?Z$/.test(label)) label = label.slice(0, 10);
      label = label.replace(/[^A-Za-z0-9.+-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 24) || String(i);
      parts.unshift((names && names[d] || "dim" + d) + "-" + label); rest = Math.floor(rest / lead[d]);
    }
    return parts.join("_");
  }

  function datasetToCsv(data, opts = {}) {
    const shape = checkData(data), fmt = formatterFor(data.values), delimiter = opts.delimiter || ",";
    const dims = (data.dims && data.dims.length === shape.length) ? data.dims : shape.map((_, i) => "dim_" + i);
    if (opts.layout === "grid") {
      const plane = planeInfo(shape);
      if (!plane) throw new Error("A grid needs at least two dimensions. Use the one-row-per-value CSV instead.");
      if (plane.width > 16_000) throw new Error("This grid has " + plane.width.toLocaleString() + " columns, which most spreadsheets cannot open. Use the one-row-per-value CSV.");
      const xCoord = data.coords && data.coords[shape.length - 1], yCoord = data.coords && data.coords[shape.length - 2];
      const header = [dims[shape.length - 2] + " \\ " + dims[shape.length - 1]];
      for (let x = 0; x < plane.width; x++) header.push(xCoord ? xCoord[x] : x);
      const leadNames = dims.slice(0, -2);
      function* all() {
        for (let p = 0; p < plane.planes; p++) {
          if (plane.planes > 1) yield ["# " + planeLabel(p, plane.lead, leadNames, data.coords).replace(/_/g, " ")];
          yield* gridRows(data.values, plane.height, plane.width, p * plane.height * plane.width, fmt, yCoord);
        }
      }
      return delimitedBlob(header, all(), delimiter);
    }
    if (data.values.length > LIMITS.longCsvValues) throw new Error("This dataset has " + data.values.length.toLocaleString() + " values, more than the " + LIMITS.longCsvValues.toLocaleString() + " a browser CSV can hold. Try the grid CSV, PNG or JSON export, or a smaller variable.");
    return delimitedBlob(dims.concat([data.name || "value"]), longRows(data.values, shape, data.coords, fmt), delimiter);
  }

  function datasetToJson(data, meta = {}) {
    const shape = checkData(data);
    if (data.values.length > LIMITS.jsonValues) throw new Error("This dataset has " + data.values.length.toLocaleString() + " values, too many for a JSON file in the browser. Try CSV or PNG instead.");
    const map = valueForJson(data.values);
    const coords = {};
    (data.dims || []).forEach((dim, i) => { if (data.coords && data.coords[i]) coords[dim] = Array.from(data.coords[i], plain); });
    const doc = {
      name: data.name || null, source: meta.source || null, shape: shape, dimensions: data.dims || null, dtype: data.dtype || null,
      units: data.units || null, attributes: plain(data.attrs || {}), coordinates: Object.keys(coords).length ? coords : undefined,
      notes: data.notes && data.notes.length ? data.notes : undefined, data: nest(data.values, shape, map)
    };
    return new Blob([toJSON(doc, shape.length > 1 ? 1 : 2)], { type: "application/json;charset=utf-8" });
  }

  function datasetToXlsx(data, XLSX) {
    const shape = checkData(data), fmt = formatterFor(data.values), plane = planeInfo(shape);
    const cell = (f) => { if (f === "" || f == null) return null; if (typeof f === "string" && f.trim() !== "" && Number.isFinite(Number(f))) return Number(f); return f; };
    const num = (v) => cell(fmt(v));
    const wb = XLSX.utils.book_new();
    const dims = (data.dims && data.dims.length === shape.length) ? data.dims : shape.map((_, i) => "dim_" + i);
    if (plane && plane.width <= LIMITS.xlsxCols - 1 && plane.height <= LIMITS.xlsxRows && plane.planes <= 60) {
      const xCoord = data.coords && data.coords[shape.length - 1], yCoord = data.coords && data.coords[shape.length - 2];
      for (let p = 0; p < plane.planes; p++) {
        const aoa = [[dims[shape.length - 2] + " \\ " + dims[shape.length - 1]].concat(Array.from({ length: plane.width }, (_, x) => plain(xCoord ? xCoord[x] : x)))];
        const offset = p * plane.width * plane.height;
        for (let y = 0; y < plane.height; y++) {
          const row = [plain(yCoord ? yCoord[y] : y)];
          for (let x = 0; x < plane.width; x++) row.push(num(data.values[offset + y * plane.width + x]));
          aoa.push(row);
        }
        const name = plane.planes > 1 ? planeLabel(p, plane.lead, dims.slice(0, -2), data.coords) : (data.name || "data");
        XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), safeSheetName(name, wb));
      }
    } else {
      if (data.values.length > LIMITS.xlsxRows) throw new Error("This dataset has " + data.values.length.toLocaleString() + " values, more than an Excel sheet can hold. Use CSV instead.");
      const aoa = [dims.concat([data.name || "value"])];
      for (const row of longRows(data.values, shape, data.coords, fmt)) aoa.push(row.map((v, i) => i === row.length - 1 ? cell(v) : plain(v)));
      XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), safeSheetName(data.name || "data", wb));
    }
    addInfoSheet(wb, XLSX, data);
    return xlsxBlob(wb, XLSX);
  }
  function addInfoSheet(wb, XLSX, data) {
    const rows = [["Field", "Value"], ["Name", data.name || ""], ["Shape", (data.shape || []).join(" × ")], ["Dimensions", (data.dims || []).join(", ")], ["Data type", data.dtype || ""], ["Units", data.units || ""]];
    Object.entries(data.attrs || {}).slice(0, 500).forEach(([k, v]) => { const p = plain(v); rows.push(["attr: " + k, typeof p === "object" && p !== null ? JSON.stringify(p) : p]); });
    (data.notes || []).forEach((note) => rows.push(["Note", note]));
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), safeSheetName("info", wb));
  }
  function safeSheetName(name, wb) {
    let base = String(name || "Sheet").replace(/[\\/?*[\]:]/g, "_").slice(0, 28) || "Sheet", out = base, i = 2;
    while (wb.SheetNames.includes(out)) out = base.slice(0, 25) + "_" + i++;
    return out;
  }
  function xlsxBlob(wb, XLSX) {
    return new Blob([XLSX.write(wb, { bookType: "xlsx", type: "array", compression: true })], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
  }

  /* ---------- tables ---------- */
  function tableToDelimited(table, delimiter) {
    return delimitedBlob(table.fields, (function* () { for (const row of table.rows) yield table.fields.map((f) => row[f]); })(), delimiter);
  }
  function tableToJson(table, meta = {}) {
    const doc = { source: meta.source || null, table: table.name || null, totalRows: table.totalRows ?? table.rows.length, exportedRows: table.rows.length, fields: table.fields, rows: table.rows };
    if (table.columns) doc.columns = table.columns;
    return new Blob([toJSON(doc, 1)], { type: "application/json;charset=utf-8" });
  }
  function tableToXlsx(table, XLSX) {
    if (table.rows.length > LIMITS.xlsxRows) throw new Error("This table has " + table.rows.length.toLocaleString() + " rows, more than an Excel sheet can hold. Use CSV instead.");
    const aoa = [table.fields];
    table.rows.forEach((row) => aoa.push(table.fields.map((f) => { const v = plain(row[f]); return v !== null && typeof v === "object" ? JSON.stringify(v) : v; })));
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), safeSheetName(table.name || "table", wb));
    return xlsxBlob(wb, XLSX);
  }

  /* ---------- images ---------- */
  const VIRIDIS = [[68,1,84],[72,35,116],[64,67,135],[52,94,141],[41,120,142],[32,144,140],[34,167,132],[68,190,112],[121,209,81],[189,222,38],[253,231,37]];
  const INFERNO = [[0,0,4],[31,12,72],[85,15,109],[136,34,106],[186,54,85],[227,89,51],[249,140,10],[249,201,50],[252,255,164]];
  function lut(stops) {
    const out = new Uint8Array(256 * 3);
    for (let i = 0; i < 256; i++) {
      const t = i / 255 * (stops.length - 1), a = Math.floor(t), b = Math.min(stops.length - 1, a + 1), f = t - a;
      for (let c = 0; c < 3; c++) out[i * 3 + c] = Math.round(stops[a][c] + (stops[b][c] - stops[a][c]) * f);
    }
    return out;
  }
  const LUTS = { viridis: lut(VIRIDIS), inferno: lut(INFERNO) };

  /* Display range: 0.5–99.5 percentile of finite values, like most science viewers. */
  function displayRange(values, offset = 0, count = values.length - offset, mode = "percentile") {
    const step = Math.max(1, Math.floor(count / 400_000)), sample = [];
    let min = Infinity, max = -Infinity;
    for (let i = 0; i < count; i += step) { const v = Number(values[offset + i]); if (Number.isFinite(v)) { sample.push(v); if (v < min) min = v; if (v > max) max = v; } }
    if (!sample.length) return { low: 0, high: 1, min: NaN, max: NaN, empty: true };
    if (mode === "minmax") return { low: min, high: max > min ? max : min + 1, min, max };
    sample.sort((a, b) => a - b);
    let low = sample[Math.floor(sample.length * 0.005)], high = sample[Math.min(sample.length - 1, Math.ceil(sample.length * 0.995) - 1)];
    if (!(high > low)) { low = min; high = max > min ? max : min + 1; }
    return { low, high, min, max };
  }
  function planeToRgba(values, width, height, offset, range, opts = {}) {
    const rgba = new Uint8ClampedArray(width * height * 4), map = opts.colormap && LUTS[opts.colormap], span = range.high - range.low || 1;
    for (let y = 0; y < height; y++) {
      const srcRow = opts.flipY ? height - 1 - y : y;
      for (let x = 0; x < width; x++) {
        const v = Number(values[offset + srcRow * width + x]), o = (y * width + x) * 4;
        if (!Number.isFinite(v)) { rgba[o + 3] = 0; continue; }
        const g = Math.max(0, Math.min(255, Math.round((v - range.low) / span * 255)));
        if (map) { rgba[o] = map[g * 3]; rgba[o + 1] = map[g * 3 + 1]; rgba[o + 2] = map[g * 3 + 2]; }
        else { rgba[o] = rgba[o + 1] = rgba[o + 2] = g; }
        rgba[o + 3] = 255;
      }
    }
    return rgba;
  }
  function planeToGray16(values, width, height, offset, range, flipY) {
    const out = new Uint8Array(width * height * 2), span = range.high - range.low || 1;
    for (let y = 0; y < height; y++) {
      const srcRow = flipY ? height - 1 - y : y;
      for (let x = 0; x < width; x++) {
        const v = Number(values[offset + srcRow * width + x]), o = (y * width + x) * 2;
        const g = Number.isFinite(v) ? Math.max(0, Math.min(65535, Math.round((v - range.low) / span * 65535))) : 0;
        out[o] = g >> 8; out[o + 1] = g & 255;
      }
    }
    return out;
  }

  /* Minimal PNG writer (RGBA 8-bit or grayscale 16-bit) so exports keep full resolution. */
  const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
  function crc32(parts) { let c = 0xffffffff; for (const p of parts) for (let i = 0; i < p.length; i++) c = CRC[(c ^ p[i]) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
  function chunk(type, data) {
    const head = new Uint8Array(8), typeBytes = new TextEncoder().encode(type), tail = new Uint8Array(4);
    new DataView(head.buffer).setUint32(0, data.length); head.set(typeBytes, 4);
    new DataView(tail.buffer).setUint32(0, crc32([typeBytes, data]));
    return [head, data, tail];
  }
  function encodePng(pixels, width, height, kind, zlibSync, text) {
    const bpp = kind === "gray16" ? 2 : 4, stride = width * bpp, raw = new Uint8Array((stride + 1) * height);
    for (let y = 0; y < height; y++) raw.set(pixels.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
    const ihdr = new Uint8Array(13), v = new DataView(ihdr.buffer);
    v.setUint32(0, width); v.setUint32(4, height); ihdr[8] = kind === "gray16" ? 16 : 8; ihdr[9] = kind === "gray16" ? 0 : 6;
    const parts = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])].concat(chunk("IHDR", ihdr));
    Object.entries(text || {}).forEach(([k, val]) => { if (val != null && val !== "") parts.push(...chunk("tEXt", new TextEncoder().encode(k + "\0" + String(val).replace(/[^\x20-\x7e\n]/g, "?").slice(0, 2000)))); });
    parts.push(...chunk("IDAT", zlibSync(raw, { level: 6 })), ...chunk("IEND", new Uint8Array(0)));
    return new Blob(parts, { type: "image/png" });
  }

  /* Returns {blob, name, planes}. Several planes come back as a ZIP of PNGs. */
  function datasetToPng(data, opts) {
    const shape = checkData(data), plane = planeInfo(shape);
    if (!plane) throw new Error("A picture needs a dataset with at least two dimensions (rows × columns). This one is " + shape.length + "-D.");
    if (plane.width * plane.height > LIMITS.pngPixels) throw new Error("Each plane has " + (plane.width * plane.height).toLocaleString() + " pixels, too many for a browser PNG.");
    const { zlibSync, zipSync } = opts.fflate;
    const planes = Math.min(plane.planes, LIMITS.pngPlanes), size = plane.width * plane.height;
    const range = displayRange(data.values, 0, planes * size, opts.stretch);
    if (range.empty) throw new Error("Every value in this dataset is empty or a fill value, so there is nothing to draw.");
    const text = { Software: "SPACE converter", Source: opts.source, Description: (data.name || "data") + " " + shape.join("x") + (data.units ? " [" + data.units + "]" : "") + "; display range " + range.low + " to " + range.high + (opts.colormap ? "; colour map " + opts.colormap : "") + (opts.flipY ? "; row 0 at bottom (FITS convention)" : "") };
    const one = (p) => {
      const pixels = opts.kind === "gray16" ? planeToGray16(data.values, plane.width, plane.height, p * size, range, opts.flipY) : planeToRgba(data.values, plane.width, plane.height, p * size, range, { colormap: opts.colormap, flipY: opts.flipY });
      return encodePng(pixels, plane.width, plane.height, opts.kind === "gray16" ? "gray16" : "rgba", zlibSync, text);
    };
    if (planes === 1) return Promise.resolve({ blob: one(0), zipped: false, planes: 1, range, truncated: plane.planes > planes });
    return (async () => {
      const files = {}, names = (data.dims || []).slice(0, -2);
      for (let p = 0; p < planes; p++) files[(data.name || "plane") + "_" + planeLabel(p, plane.lead, names, data.coords) + ".png"] = new Uint8Array(await one(p).arrayBuffer());
      return { blob: new Blob([zipSync(files, { level: 0 })], { type: "application/zip" }), zipped: true, planes, range, truncated: plane.planes > planes };
    })();
  }

    /* LZ4 frame decoder (used for compressed Arrow / Feather files). */
  function lz4FrameDecode(src) {
    let out = new Uint8Array(Math.max(1024, src.length * 4)), pos = 0, i = 0;
    const ensure = (n) => { if (pos + n <= out.length) return; let size = out.length * 2; while (size < pos + n) size *= 2; const next = new Uint8Array(size); next.set(out.subarray(0, pos)); out = next; };
    const u32 = (k) => (src[k] | (src[k + 1] << 8) | (src[k + 2] << 16) | (src[k + 3] << 24)) >>> 0;
    while (i + 4 <= src.length) {
      const magic = u32(i);
      if ((magic & 0xfffffff0) === 0x184d2a50) { i += 8 + u32(i + 4); continue; }
      if (magic !== 0x184d2204) throw new Error("Not an LZ4 frame.");
      i += 4;
      const flg = src[i]; i += 2;
      if (flg & 0x08) i += 8;
      if (flg & 0x01) i += 4;
      i += 1;
      const blockChecksum = !!(flg & 0x10), contentChecksum = !!(flg & 0x04);
      for (;;) {
        const raw = u32(i); i += 4;
        if (raw === 0) break;
        const size = raw & 0x7fffffff;
        if (raw & 0x80000000) { ensure(size); out.set(src.subarray(i, i + size), pos); pos += size; i += size; }
        else {
          const end = i + size;
          while (i < end) {
            const token = src[i++];
            let lit = token >> 4;
            if (lit === 15) { let b; do { b = src[i++]; lit += b; } while (b === 255); }
            ensure(lit); out.set(src.subarray(i, i + lit), pos); pos += lit; i += lit;
            if (i >= end) break;
            const offset = src[i] | (src[i + 1] << 8); i += 2;
            let len = token & 15;
            if (len === 15) { let b; do { b = src[i++]; len += b; } while (b === 255); }
            len += 4;
            if (!offset || offset > pos) throw new Error("Corrupt LZ4 data.");
            ensure(len);
            for (let k = 0; k < len; k++, pos++) out[pos] = out[pos - offset];
          }
        }
        if (blockChecksum) i += 4;
      }
      if (contentChecksum) i += 4;
    }
    return out.slice(0, pos);
  }

  window.SpaceConvert = { LIMITS, plain, toJSON, formatFloat32, delimitedBlob, datasetToCsv, datasetToJson, datasetToXlsx, datasetToPng, tableToDelimited, tableToJson, tableToXlsx, displayRange, planeToRgba, encodePng, product, lz4FrameDecode };
})();
