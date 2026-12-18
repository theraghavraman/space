/* NASA PDS4 product reader for the SPACE viewer.
 * The user opens the XML label (.xml / .lblx); the data files it names are fetched with ctx.findFile().
 * Supports Array* objects, Table_Character, Table_Binary, Table_Delimited (and Inventory), Header and Stream_Text.
 */
(function () {
  "use strict";
  const R = (window.SpaceReaders = window.SpaceReaders || {});

  const PDS_NS = "http://pds.nasa.gov/pds4/pds/v1";
  const MAX_FILE = 400 * 1024 * 1024;
  const MAX_VALUES = 60000000;
  const TOO_LARGE = " is too large for this browser tab. Use pds4_tools (Python) or NASA PDS4 Viewer.";
  const LITTLE = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;

  // ---------- XML helpers (namespace-agnostic, by localName) ----------
  function kids(el, name) {
    const out = [];
    if (!el) return out;
    for (let n = el.firstChild; n; n = n.nextSibling) {
      if (n.nodeType === 1 && (name == null || n.localName === name)) out.push(n);
    }
    return out;
  }
  function kid(el, name) {
    if (!el) return null;
    for (let n = el.firstChild; n; n = n.nextSibling) if (n.nodeType === 1 && n.localName === name) return n;
    return null;
  }
  function txt(el, name) {
    const k = name ? kid(el, name) : el;
    if (!k) return null;
    const t = (k.textContent || "").trim();
    return t === "" ? null : t;
  }
  function num(el, name) {
    const t = txt(el, name);
    if (t == null) return null;
    const v = Number(t);
    return Number.isFinite(v) ? v : null;
  }
  function descendants(el, name) {
    const out = [];
    (function walk(e) {
      for (let n = e.firstChild; n; n = n.nextSibling) {
        if (n.nodeType !== 1) continue;
        if (n.localName === name) out.push(n);
        walk(n);
      }
    })(el);
    return out;
  }
  // Simple element -> JSON (leaf text values; repeated names become arrays)
  function toJSON(el) {
    const ch = kids(el);
    if (!ch.length) {
      const t = (el.textContent || "").trim();
      const unit = el.getAttribute && el.getAttribute("unit");
      return unit ? t + " " + unit : t;
    }
    const o = {};
    for (const c of ch) {
      const k = c.localName;
      const v = toJSON(c);
      if (k in o) {
        if (!Array.isArray(o[k]) || !o[k].__multi) {
          const arr = [o[k]];
          Object.defineProperty(arr, "__multi", { value: true });
          o[k] = arr;
        }
        o[k].push(v);
      } else o[k] = v;
    }
    return o;
  }

  // ---------- binary data types ----------
  const BIN = {
    SignedByte: { size: 1, kind: "i", le: true, dtype: "int8", T: Int8Array },
    UnsignedByte: { size: 1, kind: "u", le: true, dtype: "uint8", T: Uint8Array },
    SignedMSB2: { size: 2, kind: "i", le: false, dtype: "int16", T: Int16Array },
    SignedMSB4: { size: 4, kind: "i", le: false, dtype: "int32", T: Int32Array },
    SignedMSB8: { size: 8, kind: "i", le: false, dtype: "int64", T: BigInt64Array },
    SignedLSB2: { size: 2, kind: "i", le: true, dtype: "int16", T: Int16Array },
    SignedLSB4: { size: 4, kind: "i", le: true, dtype: "int32", T: Int32Array },
    SignedLSB8: { size: 8, kind: "i", le: true, dtype: "int64", T: BigInt64Array },
    UnsignedMSB2: { size: 2, kind: "u", le: false, dtype: "uint16", T: Uint16Array },
    UnsignedMSB4: { size: 4, kind: "u", le: false, dtype: "uint32", T: Uint32Array },
    UnsignedMSB8: { size: 8, kind: "u", le: false, dtype: "uint64", T: BigUint64Array },
    UnsignedLSB2: { size: 2, kind: "u", le: true, dtype: "uint16", T: Uint16Array },
    UnsignedLSB4: { size: 4, kind: "u", le: true, dtype: "uint32", T: Uint32Array },
    UnsignedLSB8: { size: 8, kind: "u", le: true, dtype: "uint64", T: BigUint64Array },
    IEEE754MSBSingle: { size: 4, kind: "f", le: false, dtype: "float32", T: Float32Array },
    IEEE754MSBDouble: { size: 8, kind: "f", le: false, dtype: "float64", T: Float64Array },
    IEEE754LSBSingle: { size: 4, kind: "f", le: true, dtype: "float32", T: Float32Array },
    IEEE754LSBDouble: { size: 8, kind: "f", le: true, dtype: "float64", T: Float64Array },
    ComplexMSB8: { size: 8, kind: "c", le: false, dtype: "complex64", part: 4, T: Float32Array },
    ComplexMSB16: { size: 16, kind: "c", le: false, dtype: "complex128", part: 8, T: Float64Array },
    ComplexLSB8: { size: 8, kind: "c", le: true, dtype: "complex64", part: 4, T: Float32Array },
    ComplexLSB16: { size: 16, kind: "c", le: true, dtype: "complex128", part: 8, T: Float64Array },
  };

  function readScalar(dv, pos, t) {
    switch (t.dtype) {
      case "int8": return dv.getInt8(pos);
      case "uint8": return dv.getUint8(pos);
      case "int16": return dv.getInt16(pos, t.le);
      case "uint16": return dv.getUint16(pos, t.le);
      case "int32": return dv.getInt32(pos, t.le);
      case "uint32": return dv.getUint32(pos, t.le);
      case "int64": return Number(dv.getBigInt64(pos, t.le));
      case "uint64": return Number(dv.getBigUint64(pos, t.le));
      case "float32": return dv.getFloat32(pos, t.le);
      case "float64": return dv.getFloat64(pos, t.le);
    }
    return NaN;
  }

  // Parse a special-constant value. Supports decimal and PDS radix notation "16#FF7FFFFB#".
  function parseConstant(s, t) {
    s = String(s).trim();
    const m = /^([0-9]+)#([0-9A-Fa-f]+)#$/.exec(s);
    if (m) {
      const radix = parseInt(m[1], 10);
      let big = 0n;
      for (const ch of m[2].toLowerCase()) big = big * BigInt(radix) + BigInt(parseInt(ch, radix));
      if (t && t.kind === "f") {
        const buf = new DataView(new ArrayBuffer(8));
        if (t.size === 4) { buf.setUint32(0, Number(big & 0xffffffffn)); return buf.getFloat32(0); }
        buf.setBigUint64(0, big & 0xffffffffffffffffn); return buf.getFloat64(0);
      }
      if (t && t.kind === "i") {
        const bits = BigInt(t.size * 8);
        if (big >= (1n << (bits - 1n))) big -= 1n << bits;
      }
      return Number(big);
    }
    const v = Number(s.replace(/[dD]/, "e"));
    return Number.isFinite(v) ? v : null;
  }

  function specialConstants(el, t) {
    const sc = kid(el, "Special_Constants");
    const list = [], raw = {};
    if (!sc) return { list, raw };
    for (const c of kids(sc)) {
      const name = c.localName, s = (c.textContent || "").trim();
      raw[name] = s;
      if (name.startsWith("valid_")) continue;
      list.push({ name, str: s, val: parseConstant(s, t) });
    }
    return { list, raw };
  }

  // ---------- generic table text typing ----------
  const NUM_INT = /^ASCII_(Integer|NonNegative_Integer)$/;
  function typeText(s, dataType) {
    const tr = s.trim();
    if (dataType === "ASCII_Real" || NUM_INT.test(dataType)) {
      if (tr === "") return null;
      const v = Number(tr.replace(/^\+/, "").replace(/[dD]/, "e"));
      return Number.isNaN(v) ? tr : v;
    }
    const b = /^ASCII_Numeric_Base(2|8|16)$/.exec(dataType);
    if (b) {
      if (tr === "") return null;
      const v = parseInt(tr, Number(b[1]));
      return Number.isNaN(v) ? tr : v;
    }
    if (dataType === "ASCII_Boolean") {
      const l = tr.toLowerCase();
      if (l === "true" || l === "1" || l === "t") return true;
      if (l === "false" || l === "0" || l === "f") return false;
      return tr === "" ? null : tr;
    }
    return tr;
  }
  function isSpecialText(tr, typed, sc) {
    for (const c of sc.list) {
      if (tr === c.str) return true;
      if (typeof typed === "number" && c.val != null && typed === c.val) return true;
    }
    return false;
  }

  function latin1(bytes, a, b) {
    let s = "";
    for (let i = a; i < b; i += 8192) s += String.fromCharCode.apply(null, bytes.subarray(i, Math.min(b, i + 8192)));
    return s;
  }
  const UTF8 = typeof TextDecoder !== "undefined" ? new TextDecoder("utf-8") : null;
  function textOf(bytes, a, b) {
    for (let i = a; i < b; i++) if (bytes[i] > 127) return UTF8 ? UTF8.decode(bytes.subarray(a, b)) : latin1(bytes, a, b);
    return latin1(bytes, a, b);
  }

  // ---------- field layout (Character / Binary tables, with groups flattened) ----------
  function fieldMeta(f, extra) {
    const dataType = txt(f, "data_type") || "ASCII_String";
    const t = BIN[dataType] || null;
    return Object.assign({
      name: txt(f, "name") || "field",
      dataType,
      bin: t,
      sf: num(f, "scaling_factor"),
      vo: num(f, "value_offset"),
      unit: txt(f, "unit"),
      sc: specialConstants(f, t),
    }, extra);
  }
  // Returns flat list of {name, start (0-based byte in record), length, ...meta}
  function layoutFixed(rec, fieldTag, groupTag, base, suffix, out) {
    for (const c of kids(rec)) {
      if (c.localName === fieldTag) {
        const loc = num(c, "field_location") || 1;
        const len = num(c, "field_length") || 0;
        const m = fieldMeta(c, { start: base + loc - 1, length: len });
        m.name += suffix;
        const pdf = kid(c, "Packed_Data_Fields");
        if (pdf) {
          m.bits = kids(pdf, "Field_Bit").map((b) => ({
            name: (txt(b, "name") || "bits") + suffix,
            startBit: num(b, "start_bit_location") ?? num(b, "start_bit") ?? 1,
            stopBit: num(b, "stop_bit_location") ?? num(b, "stop_bit") ?? 1,
            signed: (txt(b, "data_type") || "").startsWith("Signed"),
            sf: num(b, "scaling_factor"), vo: num(b, "value_offset"), unit: txt(b, "unit"),
            sc: specialConstants(b, null),
          }));
        }
        out.push(m);
      } else if (c.localName === groupTag) {
        const reps = num(c, "repetitions") || 1;
        const gloc = num(c, "group_location") || 1;
        const glen = num(c, "group_length") || 0;
        const repLen = glen / reps;
        for (let r = 0; r < reps; r++) {
          layoutFixed(c, fieldTag, groupTag, base + gloc - 1 + r * repLen, suffix + "_" + (r + 1), out);
        }
      }
    }
    return out;
  }
  function layoutDelimited(rec, suffix, out) {
    for (const c of kids(rec)) {
      if (c.localName === "Field_Delimited") {
        const m = fieldMeta(c, {});
        m.name += suffix;
        out.push(m);
      } else if (c.localName === "Group_Field_Delimited") {
        const reps = num(c, "repetitions") || 1;
        for (let r = 0; r < reps; r++) layoutDelimited(c, suffix + "_" + (r + 1), out);
      }
    }
    return out;
  }
  function uniqueNames(cols) {
    const seen = new Map();
    for (const c of cols) {
      let n = c.name, k = 1;
      while (seen.has(n)) n = c.name + "#" + ++k;
      seen.set(n, true);
      c.key = n;
    }
  }

  function finishValue(v, raw, m, notes) {
    if (m.sc.list.length && isSpecialText(raw, v, m.sc)) { notes.special = true; return null; }
    if (typeof v === "number" && (m.sf != null || m.vo != null)) {
      notes.scaled = true;
      return v * (m.sf != null ? m.sf : 1) + (m.vo != null ? m.vo : 0);
    }
    return v;
  }
  function finishNumber(v, m, notes) {
    if (m.sc.list.length) {
      for (const c of m.sc.list) {
        if (c.val != null && (v === c.val || (m.bin && m.bin.dtype === "float32" && v === Math.fround(c.val)))) { notes.special = true; return null; }
      }
    }
    if (m.sf != null || m.vo != null) {
      notes.scaled = true;
      return v * (m.sf != null ? m.sf : 1) + (m.vo != null ? m.vo : 0);
    }
    return v;
  }

  function tableNotes(n, extra) {
    const out = extra ? extra.slice() : [];
    if (n.scaled) out.push("Applied scaling_factor / value_offset from the label.");
    if (n.special) out.push("Special_Constants (missing/invalid/saturated...) were set to empty (null).");
    if (n.big) out.push("Some 64-bit integers exceed 2^53 and lost precision.");
    if (n.groups) out.push("Repeated group fields were flattened as name_1, name_2, ...");
    return out;
  }

  // ---------- readers for each object type ----------
  async function sliceBytes(file, a, b) {
    if (a < 0 || a > file.size) throw new Error("PDS4: object offset " + a + " is beyond the end of " + file.name + ".");
    return new Uint8Array(await file.slice(a, Math.min(b, file.size)).arrayBuffer());
  }

  async function readFixedTable(obj, kind, dataFile) {
    const offset = num(obj, "offset") || 0;
    const records = num(obj, "records") || 0;
    const rec = kid(obj, kind === "binary" ? "Record_Binary" : "Record_Character");
    const recLen = num(rec, "record_length");
    if (!recLen) throw new Error("PDS4: table has no record_length.");
    const cols = layoutFixed(rec, kind === "binary" ? "Field_Binary" : "Field_Character",
      kind === "binary" ? "Group_Field_Binary" : "Group_Field_Character", 0, "", []);
    const outCols = [];
    for (const c of cols) {
      if (c.bits) for (const b of c.bits) outCols.push({ name: b.name, bit: b, parent: c });
      else if (c.bin && c.bin.kind === "c") {
        outCols.push({ name: c.name + "_re", cplx: 0, parent: c });
        outCols.push({ name: c.name + "_im", cplx: 1, parent: c });
      } else outCols.push({ name: c.name, parent: c });
    }
    uniqueNames(outCols);
    if (records * outCols.length > MAX_VALUES) throw new Error("PDS4 table" + TOO_LARGE);
    const bytes = await sliceBytes(dataFile, offset, offset + records * recLen);
    const nrec = Math.min(records, Math.floor(bytes.length / recLen));
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const notes = {};
    notes.groups = !!kid(rec, kind === "binary" ? "Group_Field_Binary" : "Group_Field_Character");
    const rows = new Array(nrec);
    for (let r = 0; r < nrec; r++) {
      const base = r * recLen;
      const row = {};
      for (const oc of outCols) {
        const c = oc.parent;
        const pos = base + c.start;
        let v;
        if (oc.bit) {
          let big = 0n;
          for (let i = 0; i < c.length; i++) big = (big << 8n) | BigInt(bytes[pos + i]);
          const nb = c.length * 8, b = oc.bit;
          const width = b.stopBit - b.startBit + 1;
          let x = (big >> BigInt(nb - b.stopBit)) & ((1n << BigInt(width)) - 1n);
          if (b.signed && width > 0 && (x >> BigInt(width - 1)) & 1n) x -= 1n << BigInt(width);
          v = finishNumber(Number(x), b, notes);
        } else if (c.bin && c.bin.kind === "c") {
          v = finishNumber(c.bin.part === 4 ? dv.getFloat32(pos + oc.cplx * 4, c.bin.le) : dv.getFloat64(pos + oc.cplx * 8, c.bin.le), Object.assign({}, c, { sc: { list: [] } }), notes);
        } else if (c.bin) {
          let raw = readScalar(dv, pos, c.bin);
          if (c.bin.size === 8 && c.bin.kind !== "f" && !Number.isSafeInteger(raw)) notes.big = true;
          v = finishNumber(raw, c, notes);
        } else if (/BitString$/.test(c.dataType)) {
          let big = 0n;
          for (let i = 0; i < c.length; i++) big = (big << 8n) | BigInt(bytes[pos + i]);
          v = c.length <= 6 ? Number(big) : "0x" + big.toString(16);
        } else {
          const s = textOf(bytes, pos, pos + c.length);
          v = finishValue(typeText(s, c.dataType), s.trim(), c, notes);
        }
        row[oc.key] = v;
      }
      rows[r] = row;
    }
    const extra = [];
    if (nrec < records) extra.push("File ended after " + nrec + " of " + records + " records.");
    return { fields: outCols.map((c) => c.key), rows, totalRows: nrec, notes: tableNotes(notes, extra) };
  }

  const DELIMS = { "comma": ",", "horizontal tab": "\t", "semicolon": ";", "vertical bar": "|" };
  async function readDelimitedTable(obj, dataFile) {
    const offset = num(obj, "offset") || 0;
    const records = num(obj, "records") || 0;
    const len = num(obj, "object_length");
    const dname = (txt(obj, "field_delimiter") || "Comma").toLowerCase();
    const delim = DELIMS[dname] || ",";
    const rec = kid(obj, "Record_Delimited");
    const cols = layoutDelimited(rec, "", []);
    uniqueNames(cols);
    if (records * cols.length > MAX_VALUES) throw new Error("PDS4 table" + TOO_LARGE);
    const bytes = await sliceBytes(dataFile, offset, len ? offset + len : dataFile.size);
    const text = textOf(bytes, 0, bytes.length);
    const notes = { groups: !!kid(rec, "Group_Field_Delimited") };
    const rows = [];
    let i = 0;
    const n = text.length;
    while (rows.length < records && i < n) {
      // parse one record
      const vals = [];
      let field = "", quoted = false, inQ = false, wasQuoted = false;
      for (; i < n; i++) {
        const ch = text[i];
        if (inQ) {
          if (ch === '"') {
            if (text[i + 1] === '"') { field += '"'; i++; } else inQ = false;
          } else field += ch;
          continue;
        }
        if (ch === '"' && field.trim() === "" && !wasQuoted) { inQ = true; quoted = true; wasQuoted = true; field = ""; continue; }
        if (ch === delim) { vals.push({ s: field, q: quoted }); field = ""; quoted = false; wasQuoted = false; continue; }
        if (ch === "\r" || ch === "\n") {
          if (ch === "\r" && text[i + 1] === "\n") i++;
          i++;
          break;
        }
        if (!wasQuoted) field += ch;
      }
      vals.push({ s: field, q: quoted });
      if (vals.length === 1 && vals[0].s.trim() === "" && !vals[0].q) continue; // blank line
      const row = {};
      for (let k = 0; k < cols.length; k++) {
        const c = cols[k];
        const cell = vals[k];
        if (!cell) { row[c.key] = null; continue; }
        const raw = cell.q ? cell.s : cell.s.trim();
        let v = typeText(raw, c.dataType);
        if (cell.q && !(c.dataType === "ASCII_Real" || NUM_INT.test(c.dataType))) v = raw;
        row[c.key] = finishValue(v, raw.trim(), c, notes);
      }
      rows.push(row);
    }
    const extra = [];
    if (rows.length < records) extra.push("Found " + rows.length + " of " + records + " records.");
    return { fields: cols.map((c) => c.key), rows, totalRows: rows.length, notes: tableNotes(notes, extra) };
  }

  function reverseAxis(values, shape, axis) {
    const n = shape[axis];
    let inner = 1;
    for (let k = axis + 1; k < shape.length; k++) inner *= shape[k];
    const outer = values.length / (n * inner);
    const out = new values.constructor(values.length);
    for (let o = 0; o < outer; o++) {
      const b = o * n * inner;
      for (let j = 0; j < n; j++) {
        const src = b + j * inner, dst = b + (n - 1 - j) * inner;
        for (let q = 0; q < inner; q++) out[dst + q] = values[src + q];
      }
    }
    return out;
  }

  async function readArray(info, dataFile) {
    const { t, shape, count, offset, sc, sf, vo, bitMask } = info;
    const notes = [];
    const nbytes = count * t.size;
    if (offset + nbytes > dataFile.size)
      throw new Error("PDS4: array '" + info.name + "' needs " + nbytes + " bytes at offset " + offset + " but " + dataFile.name + " has only " + dataFile.size + " bytes.");
    const buf = await dataFile.slice(offset, offset + nbytes).arrayBuffer();
    const u8 = new Uint8Array(buf);
    const swapSize = t.kind === "c" ? t.part : t.size;
    if (swapSize > 1 && t.le !== LITTLE) {
      for (let i = 0; i < u8.length; i += swapSize) {
        for (let a = i, b = i + swapSize - 1; a < b; a++, b--) { const x = u8[a]; u8[a] = u8[b]; u8[b] = x; }
      }
    }
    let raw = new t.T(buf);
    let outShape = shape.slice();
    if (t.kind === "c") {
      outShape.push(2);
      notes.push("Complex values: last dimension holds [real, imaginary].");
    }
    if (t.size === 8 && (t.kind === "i" || t.kind === "u")) {
      const f = new Float64Array(raw.length);
      let big = false;
      for (let i = 0; i < raw.length; i++) { const v = Number(raw[i]); f[i] = v; if (!big && !Number.isSafeInteger(v)) big = true; }
      raw = f;
      notes.push("64-bit integers converted to float64." + (big ? " Some exceed 2^53 and lost precision." : ""));
    }
    if (bitMask != null && (t.kind === "i" || t.kind === "u") && t.size <= 4) {
      const all = t.size === 4 ? 0xffffffff : (1 << (t.size * 8)) - 1;
      if ((bitMask & all) >>> 0 !== all >>> 0) {
        const r2 = new raw.constructor(raw.length);
        const isSC = (v) => sc.list.some((c) => c.val === v);
        for (let i = 0; i < raw.length; i++) r2[i] = isSC(raw[i]) ? raw[i] : (raw[i] & bitMask);
        raw = r2;
        notes.push("Applied bit_mask from Object_Statistics.");
      }
    }
    const scaled = (sf != null && sf !== 1) || (vo != null && vo !== 0);
    const consts = t.kind === "c" ? [] : sc.list.filter((c) => c.val != null);
    if (!scaled && !consts.length) return { values: raw, shape: outShape, notes };

    const useF32 = !scaled && (t.dtype === "float32" || t.dtype === "int8" || t.dtype === "uint8" || t.dtype === "int16" || t.dtype === "uint16");
    const out = useF32 ? new Float32Array(raw.length) : new Float64Array(raw.length);
    const cvals = [];
    for (const c of consts) {
      cvals.push(c.val);
      if (t.dtype === "float32") cvals.push(Math.fround(c.val));
    }
    const k = sf != null ? sf : 1, o = vo != null ? vo : 0;
    let nMasked = 0;
    for (let i = 0; i < raw.length; i++) {
      const v = raw[i];
      let bad = false;
      for (let j = 0; j < cvals.length; j++) if (v === cvals[j]) { bad = true; break; }
      if (bad) { out[i] = NaN; nMasked++; } else out[i] = scaled ? v * k + o : v;
    }
    if (scaled) notes.push("Applied scaling_factor " + k + " and value_offset " + o + ".");
    if (consts.length) notes.push("Special_Constants (" + consts.map((c) => c.name + "=" + c.str).join(", ") + ") set to NaN: " + nMasked + " values.");
    return { values: out, shape: outShape, notes };
  }

  // ---------- display direction (disp: dictionary, or old Display_2D_Image) ----------
  function displayInfo(doc) {
    const map = {};
    for (const ds of descendants(doc.documentElement, "Display_Settings")) {
      const ref = txt(kid(ds, "Local_Internal_Reference"), "local_identifier_reference");
      const dd = kid(ds, "Display_Direction");
      if (!ref || !dd) continue;
      map[ref] = {
        hAxis: txt(dd, "horizontal_display_axis"), hDir: txt(dd, "horizontal_display_direction"),
        vAxis: txt(dd, "vertical_display_axis"), vDir: txt(dd, "vertical_display_direction"),
      };
    }
    return map;
  }

  // ---------- label parsing ----------
  function parseLabel(xmlText) {
    if (typeof DOMParser === "undefined") throw new Error("PDS4: this browser has no XML parser (DOMParser).");
    let doc;
    try {
      doc = new DOMParser().parseFromString(xmlText, "application/xml");
    } catch (e) {
      throw new Error("PDS4: the label is not valid XML (" + e.message + ").");
    }
    const root = doc && doc.documentElement;
    if (!root || root.localName === "parsererror" || doc.getElementsByTagName("parsererror").length)
      throw new Error("PDS4: the label is not valid XML.");
    if (!/^Product/.test(root.localName))
      throw new Error("PDS4: the XML root element is <" + root.localName + ">, not a PDS4 Product_* label.");
    return doc;
  }

  const FILE_AREAS = /^File_Area_/;
  function isArray(n) { return /^Array(_\d+D(_\w+)?)?$/.test(n); }
  function tableKind(n) {
    if (/^Table_Character/.test(n)) return "character";
    if (/^Table_Binary/.test(n)) return "binary";
    if (/^Table_Delimited/.test(n) || n === "Inventory") return "delimited";
    return null;
  }

  function collectMetadata(doc, labelName) {
    const root = doc.documentElement;
    const md = { productType: root.localName, label: labelName };
    const ia = kid(root, "Identification_Area");
    if (ia) {
      md.identification = {
        logical_identifier: txt(ia, "logical_identifier"),
        version_id: txt(ia, "version_id"),
        title: txt(ia, "title"),
        information_model_version: txt(ia, "information_model_version"),
        product_class: txt(ia, "product_class"),
      };
      const cit = kid(ia, "Citation_Information");
      if (cit) md.identification.citation = toJSON(cit);
    }
    const oa = kid(root, "Observation_Area") || kid(root, "Context_Area");
    if (oa) {
      const o = {};
      const tc = kid(oa, "Time_Coordinates");
      if (tc) o.time = { start_date_time: txt(tc, "start_date_time"), stop_date_time: txt(tc, "stop_date_time") };
      const prs = kid(oa, "Primary_Result_Summary");
      if (prs) o.primary_result_summary = toJSON(prs);
      o.investigations = kids(oa, "Investigation_Area").map((e) => ({ name: txt(e, "name"), type: txt(e, "type") }));
      const os = kids(oa, "Observing_System");
      o.observing_system = [];
      for (const s of os) for (const c of kids(s, "Observing_System_Component"))
        o.observing_system.push({ name: txt(c, "name"), type: txt(c, "type") });
      o.targets = kids(oa, "Target_Identification").map((e) => ({ name: txt(e, "name"), type: txt(e, "type") }));
      const mission = o.investigations.find((x) => /mission/i.test(x.type || "")) || o.investigations[0];
      if (mission) o.mission = mission.name;
      const instr = o.observing_system.filter((x) => /instrument/i.test(x.type || "")).map((x) => x.name);
      if (instr.length) o.instrument = instr.join(", ");
      const sc = o.observing_system.filter((x) => /spacecraft|host/i.test(x.type || "")).map((x) => x.name);
      if (sc.length) o.spacecraft = sc.join(", ");
      if (o.targets.length) o.target = o.targets.map((x) => x.name).join(", ");
      md.observation = o;
    }
    return md;
  }

  function objName(o) {
    return txt(o, "name") || txt(o, "local_identifier");
  }

  function sniff(head) {
    if (!head || !head.length) return false;
    let s = "";
    const n = Math.min(head.length, 4096);
    for (let i = 0; i < n; i++) s += String.fromCharCode(head[i]);
    if (!/^\s*(\uFEFF|\xEF\xBB\xBF)?\s*</.test(s)) return false;
    if (s.indexOf(PDS_NS) < 0) return false;
    return /<(?:[A-Za-z_][\w.-]*:)?Product_[A-Za-z_]+[\s>\/]/.test(s);
  }

  async function read(file, ctx) {
    ctx = ctx || {};
    if (file.size > MAX_FILE) throw new Error("PDS4 label " + file.name + TOO_LARGE);
    const labelBuf = await file.arrayBuffer();
    const xmlText = new TextDecoder("utf-8").decode(labelBuf);
    const doc = parseLabel(xmlText);
    const root = doc.documentElement;
    if (root.namespaceURI && root.namespaceURI !== PDS_NS && !/pds4\/pds\/v/.test(root.namespaceURI))
      throw new Error("PDS4: the label's namespace (" + root.namespaceURI + ") is not the PDS4 namespace.");

    const metadata = collectMetadata(doc, file.name);
    const display = displayInfo(doc);
    const areas = [];
    // File areas can sit at the root (most products) or nested (Product_Document's Document_File is listed only).
    for (const fa of kids(root)) if (FILE_AREAS.test(fa.localName)) areas.push(fa);
    const fileAreasMeta = [];
    const plan = []; // {area, fileName, objects}
    for (const fa of areas) {
      const fEl = kid(fa, "File");
      const fileName = txt(fEl, "file_name");
      const objs = kids(fa).filter((e) => e.localName !== "File");
      fileAreasMeta.push({
        area: fa.localName,
        file_name: fileName,
        directory_path_name: txt(fEl, "directory_path_name"),
        creation_date_time: txt(fEl, "creation_date_time"),
        file_size: txt(fEl, "file_size"),
        records: txt(fEl, "records"),
        md5_checksum: txt(fEl, "md5_checksum"),
        objects: objs.map((o) => ({ type: o.localName, name: objName(o), offset: num(o, "offset") })),
      });
      plan.push({ fa, fileName, objs });
    }
    for (const d of descendants(root, "Document_File")) {
      fileAreasMeta.push({ area: "Document_File", file_name: txt(d, "file_name"), document_standard_id: txt(d, "document_standard_id") });
    }
    metadata.fileAreas = fileAreasMeta;

    // Locate data files
    const needed = new Set();
    for (const p of plan) {
      const usable = p.objs.some((o) => isArray(o.localName) || tableKind(o.localName) || o.localName === "Header" || o.localName === "Stream_Text");
      if (usable && p.fileName) needed.add(p.fileName);
    }
    const files = new Map(), missing = [];
    for (const name of needed) {
      const base = name.split(/[\\/]/).pop();
      let f = null;
      if (base.toLowerCase() === String(file.name).toLowerCase()) f = file;
      else if (typeof ctx.findFile === "function") f = await ctx.findFile(base);
      if (!f) missing.push(base);
      else {
        if (f.size > MAX_FILE) throw new Error("PDS4 data file " + base + TOO_LARGE);
        files.set(name, f);
      }
    }
    if (missing.length) throw new Error("PDS4_DATA_MISSING:" + missing.join("|"));

    // Arrays that could serve as coordinates (1-D arrays and 1-D table columns, by local_identifier)
    const items = [];
    const headerParts = [];
    const usedIds = new Set();
    const ids = (base) => {
      let id = "pds4:" + base, k = 1;
      while (usedIds.has(id)) id = "pds4:" + base + "_" + ++k;
      usedIds.add(id);
      return id;
    };
    const arrayInfos = [];
    const itemOrder = new Map();
    let counter = 0;
    for (const p of plan) {
      const df = files.get(p.fileName);
      for (const o of p.objs) {
        counter++;
        const type = o.localName;
        const localId = txt(o, "local_identifier");
        const label = objName(o) || type + " " + counter;
        if (type === "Header" || type === "Stream_Text") {
          if (!df) continue;
          const off = num(o, "offset") || 0;
          let len = num(o, "object_length");
          if (len == null) len = df.size - off;
          const cap = Math.min(len, 4 * 1024 * 1024);
          const bytes = await sliceBytes(df, off, off + cap);
          let t = textOf(bytes, 0, bytes.length);
          const std = txt(o, "parsing_standard_id") || "";
          if (/^FITS/i.test(std) && t && t.indexOf("\n") < 0) t = (t.match(/.{1,80}/g) || []).map((l) => l.trimEnd()).join("\n");
          headerParts.push("=== " + type + (label ? " " + label : "") + " (" + p.fileName + ", offset " + off + ", " + len + " bytes" + (std ? ", " + std : "") + ") ===\n" + t.replace(/\s+$/, "") + (cap < len ? "\n[... truncated]" : ""));
        } else if (isArray(type)) {
          if (!df) continue;
          const ea = kid(o, "Element_Array");
          const dataType = txt(ea, "data_type");
          const t = BIN[dataType];
          if (!t) throw new Error("PDS4: unsupported array data_type '" + dataType + "' in " + label + ".");
          let axes = kids(o, "Axis_Array").map((a, i) => ({
            name: txt(a, "axis_name") || "axis" + (i + 1),
            n: num(a, "elements") || 0,
            seq: num(a, "sequence_number") ?? i + 1,
            el: a,
          }));
          axes.sort((a, b) => a.seq - b.seq);
          const order = txt(o, "axis_index_order") || "Last Index Fastest";
          const notesPre = [];
          if (/first/i.test(order)) { axes = axes.reverse(); notesPre.push("Label says First Index Fastest: dimensions reversed to C order."); }
          const shape = axes.map((a) => a.n);
          const dims = axes.map((a) => a.name);
          const count = shape.reduce((a, b) => a * b, 1) * (t.kind === "c" ? 2 : 1);
          if (count > MAX_VALUES) throw new Error("PDS4 array '" + label + "' (" + count + " values)" + TOO_LARGE);
          const sc = specialConstants(o, t);
          const stats = kid(o, "Object_Statistics");
          let bitMask = null;
          const bm = txt(stats, "bit_mask");
          if (bm && /^[01]+$/.test(bm)) bitMask = parseInt(bm, 2) | 0;
          const info = {
            order: counter,
            name: label, localId, type, t, shape, dims, count: 0,
            offset: num(o, "offset") || 0, sc, sf: num(ea, "scaling_factor"), vo: num(ea, "value_offset"), bitMask,
            unit: txt(ea, "unit"), axes, fileName: p.fileName, file: df, notesPre,
          };
          info.count = shape.reduce((a, b) => a * b, 1);
          const attrs = {
            object_type: type, file_name: p.fileName, offset: info.offset, data_type: dataType,
            axis_index_order: order,
          };
          if (localId) attrs.local_identifier = localId;
          const desc = txt(o, "description");
          if (desc) attrs.description = desc;
          if (info.sf != null) attrs.scaling_factor = info.sf;
          if (info.vo != null) attrs.value_offset = info.vo;
          if (Object.keys(sc.raw).length) attrs.Special_Constants = sc.raw;
          if (stats) attrs.Object_Statistics = toJSON(stats);
          attrs.axes = axes.map((a) => ({ axis_name: a.name, elements: a.n, sequence_number: a.seq }));
          info.attrs = attrs;
          arrayInfos.push(info);
        } else if (tableKind(type)) {
          if (!df) continue;
          const kind = tableKind(type);
          const records = num(o, "records") || 0;
          const tableId = ids(localId || label.replace(/\s+/g, "_"));
          const attrs = { object_type: type, file_name: p.fileName, offset: num(o, "offset") || 0, records };
          itemOrder.set(tableId, counter);
          items.push({
            kind: "table", id: tableId, name: label, label: label + " (" + type + ")", rowCount: records, attrs,
            read: async () => (kind === "delimited" ? readDelimitedTable(o, df) : readFixedTable(o, kind, df)),
          });
        }
      }
    }

    // Coordinates: 1-D arrays whose local_identifier (or name) matches another array's axis_name
    const oneD = new Map();
    for (const a of arrayInfos) if (a.shape.length === 1 && a.t.kind !== "c") {
      if (a.localId) oneD.set(a.localId.toLowerCase(), a);
      oneD.set(String(a.name).toLowerCase(), a);
    }
    const coordUse = new Set();
    for (const a of arrayInfos) {
      a.coordSrc = a.axes.map((ax) => {
        const c = oneD.get(String(ax.name).toLowerCase());
        if (c && c !== a && c.shape[0] === ax.n) { coordUse.add(c); return { array: c }; }
        const bbs = kid(ax.el, "Band_Bin_Set");
        if (bbs) {
          const bins = kids(bbs, "Band_Bin");
          const vals = bins.map((b) => num(b, "center_wavelength") ?? num(b, "band_number"));
          if (vals.length === ax.n && vals.every((v) => v != null)) return { list: vals };
        }
        return null;
      });
    }

    for (const a of arrayInfos) {
      const disp = display[a.localId] || null;
      let flipY = false, flipAxis = -1;
      const dnotes = [];
      if (disp) {
        const vi = a.dims.findIndex((d) => d.toLowerCase() === String(disp.vAxis || "").toLowerCase());
        const hi = a.dims.findIndex((d) => d.toLowerCase() === String(disp.hAxis || "").toLowerCase());
        if (/bottom to top/i.test(disp.vDir || "")) { flipY = true; dnotes.push("Display_Direction: Bottom to Top, so the image is shown flipped vertically."); }
        if (/right to left/i.test(disp.hDir || "") && hi >= 0) { flipAxis = hi; }
        if (vi >= 0 && hi >= 0 && vi > hi) dnotes.push("Display_Direction puts '" + disp.vAxis + "' vertical and '" + disp.hAxis + "' horizontal; the image is not transposed here.");
      }
      a.flipY = flipY; a.flipAxis = flipAxis; a.dnotes = dnotes;
    }
    // Old style Display_2D_Image (IM 1.0-1.2)
    for (const p of plan) for (const o of p.objs) {
      const d2 = kid(o, "Display_2D_Image");
      if (!d2) continue;
      const a = arrayInfos.find((x) => x.localId && x.localId === txt(o, "local_identifier")) ||
        arrayInfos.find((x) => x.name === (objName(o) || ""));
      if (!a || a.shape.length < 2) continue;
      const ld = txt(d2, "line_display_direction") || "", sd = txt(d2, "sample_display_direction") || "";
      if (/up/i.test(ld)) { a.flipY = true; a.dnotes.push("Display_2D_Image line direction Up: shown flipped vertically."); }
      if (/left/i.test(sd)) a.flipAxis = a.shape.length - 1;
    }

    for (const a of arrayInfos) {
      const isCoord = coordUse.has(a);
      const dtypeOut = (() => {
        const scaled = (a.sf != null && a.sf !== 1) || (a.vo != null && a.vo !== 0);
        const hasSC = a.t.kind !== "c" && a.sc.list.some((c) => c.val != null);
        if (a.t.kind === "c") return a.t.part === 4 ? "float32" : "float64";
        if (a.t.size === 8 && a.t.kind !== "f") return "float64";
        if (scaled) return "float64";
        if (hasSC) return ["float32", "int8", "uint8", "int16", "uint16"].includes(a.t.dtype) ? "float32" : "float64";
        return a.t.dtype;
      })();
      const shape = a.t.kind === "c" ? a.shape.concat([2]) : a.shape.slice();
      const dims = a.t.kind === "c" ? a.dims.concat(["complex"]) : a.dims.slice();
      const dsId = ids(a.localId || a.name.replace(/\s+/g, "_"));
      itemOrder.set(dsId, a.order);
      items.push({
        kind: "dataset",
        id: dsId,
        name: a.name,
        label: a.name + " (" + a.type + ")",
        shape, dims, dtype: dtypeOut, units: a.unit || "", attrs: a.attrs,
        isCoordinate: isCoord,
        numeric: true,
        flipY: a.flipY,
        read: async () => {
          const r = await readArray(a, a.file);
          let values = r.values;
          const notes = a.notesPre.concat(r.notes, a.dnotes);
          if (a.flipAxis >= 0) {
            values = reverseAxis(values, r.shape, a.flipAxis);
            notes.push("Display_Direction is Right to Left: reversed the '" + a.dims[a.flipAxis] + "' axis so the image looks right.");
          }
          const coords = [];
          for (let i = 0; i < a.coordSrc.length; i++) {
            const s = a.coordSrc[i];
            if (!s) { coords.push(null); continue; }
            if (s.list) { coords.push(s.list.slice()); continue; }
            const cr = await readArray(s.array, s.array.file);
            let cv = Array.from(cr.values);
            if (i === a.flipAxis) cv = cv.reverse();
            coords.push(cv);
            notes.push("Coordinates for '" + a.dims[i] + "' taken from array '" + s.array.name + "'.");
          }
          if (a.t.kind === "c") coords.push(["real", "imaginary"]);
          return { values, shape: r.shape, dims: dims.slice(), coords, notes };
        },
      });
    }

    // Keep label order (datasets were built after tables)
    items.sort((x, y) => itemOrder.get(x.id) - itemOrder.get(y.id));

    const skipped = [];
    for (const p of plan) for (const o of p.objs) {
      const t = o.localName;
      if (!(isArray(t) || tableKind(t) || t === "Header" || t === "Stream_Text")) skipped.push(t + (objName(o) ? " " + objName(o) : ""));
    }
    if (skipped.length) metadata.notConverted = skipped;

    headerParts.push("=== PDS4 label: " + file.name + " ===\n" + xmlText.replace(/^\uFEFF/, ""));
    return {
      format: "NASA PDS4" + (metadata.productType ? " (" + metadata.productType + ")" : ""),
      metadata,
      headerText: headerParts.join("\n\n"),
      items,
    };
  }

  R.pds4 = { extensions: [".xml", ".lblx"], sniff, read };
})();
