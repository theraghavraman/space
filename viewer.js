(() => {
  "use strict";

  const $ = (s, r = document) => r.querySelector(s);
  const safeText = (v) => String(v == null ? "" : v);
  const escapeHTML = (v) => safeText(v).replace(/[&<>"']/g, (c) => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
  const formatBytes = (n) => {
    if (!Number.isFinite(n)) return "Unknown";
    if (n < 1024) return n + " B";
    const u = ["KB","MB","GB","TB"];
    let i = -1; do { n /= 1024; i++; } while (n >= 1024 && i < u.length - 1);
    return n.toFixed(n >= 100 ? 0 : n >= 10 ? 1 : 2) + " " + u[i];
  };
  const MAX_TEXT_BYTES = 32 * 1024 * 1024;
  const MAX_CONVERT_BYTES = 100 * 1024 * 1024;
  const MAX_TABLE_ROWS = 250;
  const MAX_NDJSON_ROWS = 100000;
  const MAX_ARCHIVE_EXPANDED_BYTES = 200 * 1024 * 1024;
  const MAX_ARCHIVE_ENTRIES = 10000;
  const libs = {};
  let activeFile = null, currentPreview = {}, activeUrl = "", activeArchive = null, activeDecompressedBytes = null, activeViewerCleanup = null, activeFormatRecord = null;
  let formatRegistryPromise = null;

  const stage = () => $("#viewerStage");
  function status(message, type) {
    const node = $("#viewerStatus");
    if (!node) return;
    node.textContent = message;
    node.className = "status" + (type ? " " + type : "");
    node.classList.remove("hidden");
  }
  function extOf(file) {
    const name = (file && file.name || "").toLowerCase();
    const m = name.match(/(\.[a-z0-9][a-z0-9._-]*)$/);
    if (!m) return "";
    const ext = m[1];
    const known = [".nii.gz",".fits.gz",".tar.gz",".zarr.zip",".nc4",".hdf5",".geojson",".shp.xml",".votable.xml",".jsonl",".ndjson",".fits.fz",".fits"," .jpeg".trim(),".tiff",".jp2",".jpeg2000",".glb",".gltf",".parquet",".feather",".arrow",".sqlite",".gpkg",".grib2",".grb2",".grib",".grb",".tsv",".csv",".json",".xml",".yaml",".yml",".pdf",".xlsx",".xlsm",".xlsb",".xlsx",".xls",".ods",".zip",".bz2",".gz",".las",".laz",".e57",".png",".jpg",".webp",".gif",".bmp",".avif",".svg",".mp4",".mov",".webm",".mkv",".mp3",".wav",".ogg",".flac",".fits",".nc",".cdf",".h5",".hdf",".fits",".bsp",".spk",".ck",".pck",".dsk",".vot",".kml",".kmz",".gpx",".pcap",".log",".txt",".md",".yaml",".yml",".stl",".obj",".3mf",".step",".stp",".iges",".vtk",".vtp",".pds",".lbl",".img",".bin",".dat",".ipynb",".py",".sql"];
    known.sort((a,b)=>b.length-a.length);
    return known.find((e)=>name.endsWith(e)) || ext;
  }
  function loadScript(url, test, module) {
    if (test && test()) return Promise.resolve();
    if (libs[url]) return libs[url];
    libs[url] = new Promise((resolve, reject) => {
      const s = document.createElement("script");
      s.src = url;
      if (module) s.type = "module";
      s.async = true;
      if (LIB_SRI[url]) { s.integrity = LIB_SRI[url]; s.crossOrigin = "anonymous"; }
      s.onload = () => {
        if (!test || test()) resolve();
        else if (module) resolve();
        else reject(new Error("Library loaded but its public API was not found."));
      };
      s.onerror = () => reject(new Error("Could not load the reader library. Check your connection and try again."));
      document.head.appendChild(s);
    });
    return libs[url];
  }
  const LIB = {
    papa: "https://cdn.jsdelivr.net/npm/papaparse@5.5.3/papaparse.min.js",
    sheet: "https://cdn.sheetjs.com/xlsx-0.20.3/package/dist/xlsx.full.min.js",
    pdf: "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js",
    yaml: "https://cdnjs.cloudflare.com/ajax/libs/js-yaml/4.1.0/js-yaml.min.js",
    fflate: "https://cdn.jsdelivr.net/npm/fflate@0.8.2/umd/index.js",
    geotiff: "https://cdn.jsdelivr.net/npm/geotiff@2.1.3/dist-browser/geotiff.js",
    modelViewer: "https://ajax.googleapis.com/ajax/libs/model-viewer/4.0.0/model-viewer.min.js",
    occtJs: "https://cdn.jsdelivr.net/npm/occt-import-js@0.0.23/dist/occt-import-js.js",
    shpJs: "https://unpkg.com/shpjs@4.0.4/dist/shp.js",
    sqlJs: "https://cdnjs.cloudflare.com/ajax/libs/sql.js/1.13.0/sql-wasm.js",
    bz2: "https://cdn.jsdelivr.net/npm/bz2@1.0.1/index.js",
    fitsjs: "https://cdn.jsdelivr.net/gh/astrojs/fitsjs@fc9b1946ffec4a5efc61d5be65aad259e88ffe6b/lib/fits.js"
  };
  const MODULES = {
    netcdf: "https://cdn.jsdelivr.net/npm/netcdfjs@4.0.0/+esm",
    hdf5: "https://cdn.jsdelivr.net/npm/h5wasm@0.10.3/dist/esm/hdf5_hl.js",
    parquet: "https://cdn.jsdelivr.net/npm/hyparquet@1.31.3/src/index.min.js",
    zarr: "https://cdn.jsdelivr.net/npm/zarrita@0.7.5/+esm",
    arrow: "https://cdn.jsdelivr.net/npm/apache-arrow@21.2.0/+esm",
    zstd: "https://cdn.jsdelivr.net/npm/fzstd@0.1.1/+esm",
    parquetCodecs: "https://cdn.jsdelivr.net/npm/hyparquet-compressors@1.1.5/+esm",
    loadersCore: "https://esm.sh/@loaders.gl/core@4.5.4?bundle",
    loadersLas: "https://esm.sh/@loaders.gl/las@4.5.4?bundle",
    three: "https://esm.sh/three@0.180.0",
    stlLoader: "https://esm.sh/three@0.180.0/examples/jsm/loaders/STLLoader.js",
    objLoader: "https://esm.sh/three@0.180.0/examples/jsm/loaders/OBJLoader.js",
    plyLoader: "https://esm.sh/three@0.180.0/examples/jsm/loaders/PLYLoader.js",
    vtkLoader: "https://esm.sh/three@0.180.0/examples/jsm/loaders/VTKLoader.js",
    threeMFLoader: "https://esm.sh/three@0.180.0/examples/jsm/loaders/3MFLoader.js",
    colladaLoader: "https://esm.sh/three@0.180.0/examples/jsm/loaders/ColladaLoader.js",
    tdsLoader: "https://esm.sh/three@0.180.0/examples/jsm/loaders/TDSLoader.js",
    vrmlLoader: "https://esm.sh/three@0.180.0/examples/jsm/loaders/VRMLLoader.js",
    orbitControls: "https://esm.sh/three@0.180.0/examples/jsm/controls/OrbitControls.js",
    stlExporter: "https://esm.sh/three@0.180.0/examples/jsm/exporters/STLExporter.js",
    objExporter: "https://esm.sh/three@0.180.0/examples/jsm/exporters/OBJExporter.js",
    occtJs: "https://cdn.jsdelivr.net/npm/occt-import-js@0.0.23/dist/occt-import-js.js",
    occtWasm: "https://cdn.jsdelivr.net/npm/occt-import-js@0.0.23/dist/occt-import-js.wasm",
    shpJs: "https://unpkg.com/shpjs@4.0.4/dist/shp.js",
    sqlJs: "https://cdnjs.cloudflare.com/ajax/libs/sql.js/1.13.0/sql-wasm.js",
    sqlWasm: "https://cdnjs.cloudflare.com/ajax/libs/sql.js/1.13.0/sql-wasm.wasm"
  };
  const modulePromises = {};
  async function importModule(url) {
    if (!modulePromises[url]) modulePromises[url] = import(url);
    return modulePromises[url];
  }
  const LIB_SRI = {
    "https://cdn.jsdelivr.net/npm/@cornerstonejs/codec-openjpeg@1.3.6/dist/openjpegwasm_decode.js":"sha384-2d0uFnefmrsUyM92krljsCy3fnu5wefwCwX0au75MDClK9PQa3FuUWhmvDNPrg68",
    [LIB.papa]:"sha384-Jd2/X5FXVKahwaY2nivvw4LfSTg9idSj8yNXWtT4qef0fHSYr6M7M8bJAfbFYoMc",
    [LIB.sheet]:"sha384-EnyY0/GSHQGSxSgMwaIPzSESbqoOLSexfnSMN2AP+39Ckmn92stwABZynq1JyzdT",
    [LIB.pdf]:"sha384-/1qUCSGwTur9vjf/z9lmu/eCUYbpOTgSjmpbMQZ1/CtX2v/WcAIKqRv+U1DUCG6e",
    [LIB.yaml]:"sha384-+pxiN6T7yvpryuJmE1gM9PX7yQit15auDb+ZwwvJOd/4be2Cie5/IuVXgQb/S9du",
    [LIB.fflate]:"sha384-DT0Ls0mO7JmjTnT+oBuMhEJzYJO1zUqzuuMXNdnOmOQRIpN2BgSjvBV/j50NngIT",
    [LIB.geotiff]:"sha384-m5adk5PRgt3JjiYbYoG8oXxc3EgRFKc1aCBgKzyxqxnbYpdiAMlHkR0gVDp03Q/H",
    [LIB.modelViewer]:"sha384-sr9b4Ux0WhAUGclJ0ym0FSY2zSOMmNSn0bP/SA0e6bNCrpn/5W3QL8mm+LdlQMKw",
    [LIB.occtJs]:"sha384-Z8pO9JEhFZF+mvDKxMuLvPT85VP7nly8CqYjBatl0bMeW9OsaKCes4gEUPL4nihc",
    [LIB.shpJs]:"sha384-SvGz+Dog2fS8fxYIE3uf8dViVamrK+czJkTku+kw1+N5jqZULpRyEpT1JqF0PaWh",
    [LIB.sqlJs]:"sha384-DJiKBv+LC78e5InEB+MvFIAH079ynMK/ERTtFUCpDzXhH1Bht7aVfpg3yOVsuYl9",
    [LIB.bz2]:"sha384-oHssvY2AN7qFTBvbSscGhCX88RRP8EWpSyUnGrJN8aTKEN6V65tkpF09pOi1pC6+",
    [LIB.fitsjs]:"sha384-+6Cuj2QFgNNbuCbEn8C5UT82eS/onQDs+Bmt/aUZHBDePrngpu4zk4sVPOx0Itkk"
  };
  function clearStage() {
    if (typeof activeViewerCleanup === "function") { try { activeViewerCleanup(); } catch (_) {} activeViewerCleanup = null; }
    if (activeUrl) URL.revokeObjectURL(activeUrl);
    activeUrl = "";
    stage().replaceChildren();
    currentPreview = {};
    activeArchive = null;
    activeDecompressedBytes = null;
    activeScience = null;
  }
  function newObjectUrl(blob) {
    if (activeUrl) URL.revokeObjectURL(activeUrl);
    activeUrl = URL.createObjectURL(blob);
    return activeUrl;
  }
  function extLabel(file) {
    return extOf(file).replace(/^\./,"").toUpperCase() || (file.type || "Unknown type");
  }
  function metaStrip(items) {
    const box = document.createElement("div");
    box.className = "viewer-metrics";
    items.forEach((item) => {
      const card = document.createElement("div");
      card.className = "viewer-metric";
      const small = document.createElement("small");
      small.textContent = item[0];
      const strong = document.createElement("strong");
      strong.textContent = item[1];
      card.append(small,strong); box.append(card);
    });
    stage().append(box);
  }
  function addHeading(title, note) {
    const head = document.createElement("div");
    head.className = "viewer-stage-head";
    const h = document.createElement("h3"); h.textContent = title;
    const p = document.createElement("p"); p.textContent = note || "";
    head.append(h,p); stage().append(head);
  }
  function addPre(text, label) {
    const wrap = document.createElement("div"); wrap.className = "viewer-pre-wrap";
    if (label) { const cap = document.createElement("div"); cap.className = "viewer-caption"; cap.textContent = label; wrap.append(cap); }
    const pre = document.createElement("pre"); pre.className = "viewer-pre"; pre.textContent = text;
    wrap.append(pre); stage().append(wrap);
    currentPreview.text = text;
    return pre;
  }
  function addTable(rows, headers, note, host) {
    const wrap = document.createElement("div"); wrap.className = "viewer-table-wrap";
    if (note) { const p = document.createElement("p"); p.className = "viewer-caption"; p.textContent = note; wrap.append(p); }
    if (!headers || !headers.length) headers = rows.length ? rows[0].map((_,i) => "Column " + (i+1)) : [];
    const table = document.createElement("table"); table.className = "viewer-data-table";
    const thead = document.createElement("thead"), trh = document.createElement("tr");
    headers.slice(0,40).forEach((h) => { const th = document.createElement("th"); th.textContent = safeText(h); trh.append(th); });
    thead.append(trh); table.append(thead);
    const tbody = document.createElement("tbody");
    rows.slice(0,MAX_TABLE_ROWS).forEach((row) => {
      const tr = document.createElement("tr");
      const values = Array.isArray(row) ? row : headers.map((h) => row[h]);
      values.slice(0,40).forEach((value) => { const td = document.createElement("td"); td.textContent = value == null ? "" : typeof value === "object" ? JSON.stringify(value) : safeText(value); tr.append(td); });
      tbody.append(tr);
    });
    table.append(tbody); wrap.append(table); (host || stage()).append(wrap);
    currentPreview.rows = rows;
    currentPreview.headers = headers;
  }
  function addNotice(message, tone) {
    const p = document.createElement("div"); p.className = "viewer-notice" + (tone ? " " + tone : ""); p.textContent = message; stage().append(p);
    return p;
  }
  function renderBinary(bytes, name) {
    const rows = [];
    for (let i=0;i<bytes.length;i+=16) {
      const part = bytes.slice(i,i+16);
      const hex = Array.from(part).map((v)=>v.toString(16).padStart(2,"0")).join(" ").padEnd(47," ");
      const ascii = Array.from(part).map((v)=>v>=32 && v<=126 ? String.fromCharCode(v) : ".").join("");
      rows.push(i.toString(16).padStart(8,"0")+"  "+hex+"  |"+ascii+"|");
    }
    addPre(rows.join("\n"), "HEX PREVIEW · FIRST " + bytes.length + " BYTES");
  }
  async function readHead(file, n) {
    return new Uint8Array(await file.slice(0,n).arrayBuffer());
  }
  function likelyText(bytes) {
    if (!bytes.length) return true;
    let unusual = 0;
    for (let i=0;i<Math.min(bytes.length,4096);i++) if (bytes[i]===0 || (bytes[i]<9 || (bytes[i]>13 && bytes[i]<32))) unusual++;
    return unusual / Math.min(bytes.length,4096) < 0.08;
  }
  function supportedTextExt(ext) {
    return [".txt",".md",".html",".m",".cpg",".wld",".tf",".tls",".lsk",".fk",".ik",".bpc",".tpc",".tsc",".csv",".tsv",".tab",".json",".geojson",".xml",".gml",".kml",".gpx",".yaml",".yml",".log",".lbl",".pvl",".sql",".py",".ipynb",".vrt",".prj",".wkt",".rpc",".hdr",".ini",".cfg",".dat",".asc",".stp",".step",".obj",".mtl",".xyz",".pts",".sp3",".orb",".out",".err",".lis"].includes(ext);
  }
  function setTargets(targets) {
    const select = $("#viewerTarget"); select.replaceChildren();
    const empty = document.createElement("option"); empty.value = ""; empty.textContent = "Choose a conversion…"; select.append(empty);
    targets.forEach((item) => { const option = document.createElement("option"); option.value=item.value; option.textContent=item.label; select.append(option); });
    $("#viewerConvert").disabled = !targets.length;
    $("#viewerConvert").textContent = targets.length ? "Convert & download" : "No direct conversion";
  }
  function targetsFor(file, kind) {
    const ext = extOf(file);
    const common = [{value:"report-json",label:"Export file report → JSON"}, {value:"zip",label:"Create ZIP archive"}];
    if (kind === "image") return [{value:"png",label:"Image → PNG"}, {value:"jpeg",label:"Image → JPEG"}, {value:"webp",label:"Image → WebP"}].concat(common);
    if (kind === "tiff") return [{value:"png",label:"Rendered preview → PNG"}, {value:"jpeg",label:"Rendered preview → JPEG"}].concat(common);
    if (kind === "fits") return (currentPreview.canvas ? [{value:"png",label:"Rendered preview → PNG"}, {value:"jpeg",label:"Rendered preview → JPEG"}] : []).concat(currentPreview.fitsRows && currentPreview.fitsRows.length ? [{value:"fits-table-csv",label:"HDU table sample → CSV"},{value:"fits-table-json",label:"HDU table sample → JSON"},{value:"fits-table-xlsx",label:"HDU table sample → XLSX"}] : []).concat(common);
    if (kind === "pdf") return [{value:"pdf-png",label:"Current PDF page → PNG"}, {value:"pdf-jpeg",label:"Current PDF page → JPEG"}, {value:"pdf-text",label:"Extract PDF text → TXT"}].concat(common);
    if (kind === "table" || kind === "jsonl" || ext===".csv" || ext===".tsv" || ext===".tab" || ext===".jsonl" || ext===".ndjson") return [{value:"csv",label:"Export records → CSV"}, {value:"tsv",label:"Export records → TSV"}, {value:"json",label:"Records → JSON array"}, {value:"xlsx",label:"Records → XLSX workbook"}].concat(common);
    if (kind === "json") return [{value:"json-pretty",label:"Pretty-print JSON"}, {value:"json-min",label:"Minify JSON"}, {value:"csv",label:"JSON records → CSV"}, {value:"tsv",label:"JSON records → TSV"}, {value:"xlsx",label:"JSON records → XLSX"}, {value:"yaml",label:"JSON → YAML"}, {value:"xml",label:"JSON → XML"}].concat(common);
    if (kind === "yaml") return [{value:"json",label:"YAML → JSON"}, {value:"yaml",label:"Normalize YAML"}].concat(common);
    if (kind === "xml") return [{value:"json",label:"XML → JSON (simple documents)"}, {value:"xml",label:"Normalize XML"}].concat(common);
    if (kind === "workbook") return [{value:"csv",label:"Selected sheet → CSV"}, {value:"tsv",label:"Selected sheet → TSV"}, {value:"json",label:"Selected sheet → JSON"}].concat(common);
    if (kind === "parquet" || kind === "arrow") return [{value:"csv",label:"Preview rows → CSV"}, {value:"tsv",label:"Preview rows → TSV"}, {value:"json",label:"Preview rows → JSON"}, {value:"xlsx",label:"Preview rows → XLSX"}].concat(common);
    if (kind === "zarr") return [{value:"zarr-csv",label:"Sample slice → CSV"}, {value:"zarr-json",label:"Sample slice → JSON"}, {value:"zarr-xlsx",label:"Sample slice → XLSX"}].concat(common);
    if (kind === "sqlite") return [{value:"sql-csv",label:"Query results → CSV"}, {value:"sql-tsv",label:"Query results → TSV"}, {value:"sql-json",label:"Query results → JSON"}, {value:"sql-xlsx",label:"Query results → XLSX"}].concat(common);
    if (kind === "geojson") return [{value:"shape-geojson",label:"Export features → GeoJSON"}, {value:"json-pretty",label:"Pretty-print GeoJSON"}, {value:"json-min",label:"Minify GeoJSON"}, {value:"geojson-csv",label:"Feature properties + geometry → CSV"}].concat(common);
    if (kind === "mesh3d") return [{value:"mesh-stl",label:"3D model → STL mesh"}, {value:"mesh-obj",label:"3D model → OBJ mesh"}].concat(common);
    if (kind === "pointcloud") return [{value:"points-csv",label:"Sample points → CSV"}, {value:"points-json",label:"Sample points → JSON"}, {value:"points-ply",label:"Sample points → PLY"}].concat(common);
    if (kind === "zip") return common;
    if (kind === "gzip") return [{value:"decompress",label:"Decompress GZIP"}].concat(common);
    return common;
  }
  async function findFormatRecord(file) {
    if(!formatRegistryPromise) formatRegistryPromise=fetch("./data/formats.json",{cache:"no-cache"}).then((r)=>r.ok?r.json():[]).catch(()=>[]);
    const registry=await formatRegistryPromise;
    const name=(file && file.name || "").toLowerCase();
    const extension=extOf(file).toLowerCase();
    const matches=registry.filter((record)=>(record.extensions||[]).some((value)=>{
      const token=String(value||"").toLowerCase().trim();
      return token.startsWith(".") && (extension===token || name.endsWith(token));
    }));
    if(!matches.length)return null;
    const preferred={
      ".json":(n)=>n.includes("xml / json / yaml"),
      ".geojson":(n)=>n.includes("geojson"),
      ".csv":(n)=>n.includes("csv / tsv / plain text"),
      ".tsv":(n)=>n.includes("csv / tsv / plain text"),
      ".txt":(n)=>n.includes("csv / tsv / plain text"),
      ".nc":(n)=>n.includes("netcdf / netcdf-4"),
      ".nc4":(n)=>n.includes("netcdf / netcdf-4"),
      ".hdf":(n)=>n.startsWith("hdf4 / hdf5"),
      ".h5":(n)=>n.startsWith("hdf4 / hdf5"),
      ".hdf5":(n)=>n.startsWith("hdf4 / hdf5"),
      ".xml":(n)=>n.includes("xml / json / yaml"),
      ".mat":(n)=>n.includes("matlab"),
      ".fits":(n)=>n.includes("fits"),
      ".fit":(n)=>n.includes("fits"),
      ".fts":(n)=>n.includes("fits"),
      ".pdf":(n)=>n.includes("documentation, reports")
    };
    const prefer=preferred[extension];
    return (prefer && matches.find((record)=>prefer(safeText(record.name).toLowerCase()))) || matches.find((record)=>(record.extensions||[]).some((e)=>String(e).toLowerCase()===extension)) || matches[0];
  }
  function renderRegistryContext(record) {
    if(!record)return;
    const details=document.createElement("details");details.className="viewer-format-context";
    const summary=document.createElement("summary");summary.textContent="Format registry match · "+safeText(record.name);details.append(summary);
    const p=document.createElement("p");p.textContent=safeText(record.uses||"Registered file format.")+" Domain: "+safeText(record.group||"Unclassified")+". Validation guidance: "+safeText(record.validation||"Use the format-specific validator.");details.append(p);
    const links=document.createElement("div");links.className="viewer-context-links";
    [[record.tool,"Official tool / validator"],[record.docs,"Specification / documentation"]].forEach(([url,label])=>{
      try {
        const u=new URL(url);if(!["https:","http:"].includes(u.protocol))return;
        const a=document.createElement("a");a.href=u.href;a.target="_blank";a.rel="noopener noreferrer";a.textContent=label+" ↗";links.append(a);
      } catch (_) {}
    });
    if(links.childNodes.length)details.append(links);
    const caveat=document.createElement("small");caveat.textContent="A registry match describes the file suffix; it does not prove file integrity or format compliance.";details.append(caveat);
    stage().append(details);
  }
  function noteFile(file, subtitle) {
    $("#viewerFileName").textContent = file.name;
    $("#viewerFileMeta").textContent = extLabel(file) + " · " + formatBytes(file.size) + " · " + (file.type || "MIME not declared");
    $("#viewerDetected").textContent = subtitle || "Viewer selected";
    $("#viewerOriginal").disabled = false;
    $("#viewerOriginal").textContent = file.isRangeSource ? "Open source URL" : "Download original";
    $("#viewerCopy").disabled = true;
    const inspect = $("#viewerInspect");
    if (inspect) inspect.disabled = !!file.isRangeSource || !(window.SpaceInspector && window.SpaceInspector.inspect);
  }
  async function renderImage(file, kind) {
    if(file.size>MAX_CONVERT_BYTES)throw new Error("Image viewing is capped at 100 MB in this browser to protect memory.");
    addHeading("Image viewer", "Original pixels are shown by your browser. Export options re-encode locally.");
    const img = document.createElement("img"); img.className="viewer-image"; img.alt="Preview of "+file.name; img.src=newObjectUrl(file);
    const frame = document.createElement("div"); frame.className="viewer-image-frame"; frame.append(img); stage().append(frame);
    try { await img.decode(); } catch (_) { throw new Error("This browser cannot decode this image type. Use the official specialist tool linked in the format atlas."); }
    currentPreview = {type:kind || "image", image:img, width:img.naturalWidth, height:img.naturalHeight};
    metaStrip([["WIDTH",img.naturalWidth+" px"],["HEIGHT",img.naturalHeight+" px"],["FORMAT",extLabel(file)]]);
  }
  async function imageToCanvas(file) {
    const maxEdge=8192;
    const bitmap=await createImageBitmap(file);
    const scale=Math.min(1,maxEdge/Math.max(bitmap.width,bitmap.height));
    const canvas=document.createElement("canvas"); canvas.width=Math.max(1,Math.round(bitmap.width*scale)); canvas.height=Math.max(1,Math.round(bitmap.height*scale));
    const ctx=canvas.getContext("2d",{willReadFrequently:false});
    ctx.fillStyle="#ffffff"; ctx.fillRect(0,0,canvas.width,canvas.height); ctx.drawImage(bitmap,0,0,canvas.width,canvas.height); bitmap.close();
    return canvas;
  }
  async function renderCsv(file, separator) {
    await loadScript(LIB.papa,()=>!!window.Papa);
    addHeading("Delimited data viewer", "Streaming preview limited to the first "+MAX_TABLE_ROWS+" records to protect browser memory.");
    return new Promise((resolve,reject)=>{
      window.Papa.parse(file,{header:true,skipEmptyLines:true,preview:MAX_TABLE_ROWS,delimiter:separator||"",worker:true,complete:(results)=>{
        const headers=results.meta.fields || (results.data[0] ? Object.keys(results.data[0]) : []);
        const rows=results.data.map((row)=>headers.map((h)=>row[h]));
        metaStrip([["SAMPLE ROWS",String(rows.length)],["COLUMNS",String(headers.length)],["DELIMITER",results.meta.delimiter || "auto"]]);
        addTable(rows,headers,"Preview only · conversion can process files up to "+formatBytes(MAX_CONVERT_BYTES)+".");
        if (results.errors && results.errors.length) addNotice(results.errors.length+" parser warning(s); inspect malformed quoting or inconsistent rows before conversion.","warn");
        currentPreview={type:"table",rows:results.data,headers:headers,separator:results.meta.delimiter || separator || ","};
        $("#viewerCopy").disabled=false;
        resolve();
      },error:reject});
    });
  }
  async function parseJsonLinesFile(file, maxRows=MAX_NDJSON_ROWS) {
    if(file.size>MAX_CONVERT_BYTES)throw new Error("JSON Lines preview/conversion is limited to 100 MB in the browser.");
    const text=await file.text();
    const rows=[],errors=[];
    let offset=0,total=0,lineNo=0,truncated=false;
    while(offset<text.length){
      const newline=text.indexOf("\n",offset);
      const end=newline<0?text.length:newline;
      const line=text.slice(offset,end).trim();
      offset=newline<0?text.length:newline+1;
      lineNo++;
      if(!line)continue;
      if(rows.length>=maxRows){truncated=true;break;}
      total++;
      try {
        const value=JSON.parse(line);
        if(value && typeof value==="object" && !Array.isArray(value))rows.push(value);
        else rows.push({value:value});
      } catch(err) {if(errors.length<20)errors.push("Line "+lineNo+": "+err.message);}
    }
    const fields=Array.from(new Set(rows.flatMap((row)=>Object.keys(row))));
    return {rows:rows,fields:fields,totalRows:total,truncated:truncated,errors:errors};
  }
  async function renderJsonLines(file) {
    addHeading("JSON Lines / NDJSON viewer","Each non-empty line is parsed as a separate JSON record. Preview is capped at 250 records; exports are capped at 100,000 records / 100 MB.");
    const parsed=await parseJsonLinesFile(file,MAX_TABLE_ROWS);
    metaStrip([["RECORDS",parsed.truncated?"≥ "+parsed.totalRows.toLocaleString():parsed.totalRows.toLocaleString()],["COLUMNS",String(parsed.fields.length)],["PREVIEW",String(parsed.rows.length)]]);
    if(parsed.rows.length)addTable(parsed.rows.map((row)=>parsed.fields.map((field)=>row[field])),parsed.fields,"First "+parsed.rows.length+" record(s). JSON lines are parsed independently.");
    else addNotice("No valid JSON records were found.","warn");
    if(parsed.errors.length)addNotice(parsed.errors.join("\n"),"warn");
    if(parsed.truncated)addNotice("The preview omits records after row "+MAX_TABLE_ROWS+". Conversion reads up to "+MAX_NDJSON_ROWS+" records.","warn");
    currentPreview={type:"jsonl",rows:parsed.rows,headers:parsed.fields,text:JSON.stringify(parsed.rows,null,2)};
    $("#viewerCopy").disabled=!parsed.rows.length;
  }
  async function renderJson(file) {
    const text=await file.slice(0,MAX_TEXT_BYTES).text();
    let parsed;
    if(file.size > MAX_TEXT_BYTES) { addHeading("Large structured file", "Showing an initial text segment; full JSON parsing is skipped above 32 MB."); addPre(text,"JSON TEXT · PREVIEW TRUNCATED"); return; }
    try { parsed=JSON.parse(text); } catch(err) { addHeading("JSON / text viewer","Parser reported a syntax problem. The original text is still available below."); addPre(text,"RAW JSON"); addNotice(err.message,"warn"); currentPreview={type:"text",text:text}; $("#viewerCopy").disabled=false; return; }
    const pretty=JSON.stringify(parsed,null,2);
    const stats=Array.isArray(parsed) ? "Array · "+parsed.length+" item(s)" : typeof parsed==="object" && parsed!==null ? "Object · "+Object.keys(parsed).length+" key(s)" : typeof parsed;
    addHeading("Structured JSON viewer", "Parsed locally; nested values are shown as formatted JSON.");
    metaStrip([["ROOT TYPE",stats],["CHARACTERS",String(text.length)],["FORMAT","JSON"]]);
    addPre(pretty,"FORMATTED JSON");
    currentPreview={type:"json",value:parsed,text:pretty};
    $("#viewerCopy").disabled=false;
  }
  async function renderYaml(file) {
    const text=await file.slice(0,MAX_TEXT_BYTES).text();
    addHeading("YAML viewer","Raw YAML remains available even if the optional parser does not load.");
    try {
      await loadScript(LIB.yaml,()=>!!window.jsyaml);
      const value=window.jsyaml.load(text,{json:true});
      metaStrip([["PARSER","js-yaml"],["CHARACTERS",String(text.length)],["TYPE",Array.isArray(value)?"sequence":typeof value]]);
      addPre(JSON.stringify(value,null,2),"PARSED VALUE · JSON VIEW");
      currentPreview={type:"yaml",value:value,text:text};
      $("#viewerCopy").disabled=false;
    } catch(err) {
      addPre(text,"RAW YAML");
      addNotice("YAML parse was unavailable or failed: "+err.message,"warn");
      currentPreview={type:"yaml",text:text};
      $("#viewerCopy").disabled=false;
    }
  }
  function xmlDescendants(node, name) {
    return Array.from(node && node.getElementsByTagName ? node.getElementsByTagName("*") : []).filter((item) => item.localName === name);
  }
  function xmlFirst(node, name) {
    return xmlDescendants(node, name)[0] || null;
  }
  function xmlCoordinates(node) {
    const raw = (node && node.textContent || "").trim();
    return raw.split(/\s+/).filter(Boolean).map((tuple) => tuple.split(",").map(Number))
      .filter((coords) => coords.length >= 2 && Number.isFinite(coords[0]) && Number.isFinite(coords[1]))
      .map((coords) => coords.slice(0, 2));
  }
  function kmlGeometry(node) {
    if (!node) return null;
    const children = Array.from(node.children || []);
    if (node.localName === "MultiGeometry") {
      const geometries = children.map(kmlGeometry).filter(Boolean);
      return geometries.length === 1 ? geometries[0] : geometries.length ? { type: "GeometryCollection", geometries } : null;
    }
    if (node.localName === "Point") {
      const points = xmlCoordinates(xmlFirst(node, "coordinates"));
      return points.length ? { type: "Point", coordinates: points[0] } : null;
    }
    if (node.localName === "LineString" || node.localName === "LinearRing") {
      const points = xmlCoordinates(xmlFirst(node, "coordinates"));
      return points.length ? { type: "LineString", coordinates: points } : null;
    }
    if (node.localName === "Polygon") {
      const outer = xmlDescendants(node, "outerBoundaryIs").map((boundary) => xmlCoordinates(xmlFirst(boundary, "coordinates"))).find((ring) => ring.length);
      if (!outer) return null;
      const holes = xmlDescendants(node, "innerBoundaryIs").map((boundary) => xmlCoordinates(xmlFirst(boundary, "coordinates"))).filter((ring) => ring.length);
      return { type: "Polygon", coordinates: [outer, ...holes] };
    }
    return null;
  }
  function simpleXmlProperties(node) {
    const properties = {};
    const name = xmlFirst(node, "name");
    if (name && name.textContent.trim()) properties.name = name.textContent.trim();
    const description = xmlFirst(node, "description");
    if (description && description.textContent.trim()) properties.description = description.textContent.trim();
    xmlDescendants(node, "Data").forEach((data) => {
      const key = data.getAttribute("name");
      const value = xmlFirst(data, "value");
      if (key && value) properties[key] = value.textContent.trim();
    });
    xmlDescendants(node, "SimpleData").forEach((data) => {
      const key = data.getAttribute("name");
      if (key) properties[key] = data.textContent.trim();
    });
    return properties;
  }
  function parseKmlDocument(doc) {
    const features = [];
    xmlDescendants(doc, "Placemark").forEach((placemark, index) => {
      const geometryNodes = Array.from(placemark.children || []).filter((child) =>
        ["Point", "LineString", "LinearRing", "Polygon", "MultiGeometry"].includes(child.localName));
      const geometries = geometryNodes.map(kmlGeometry).filter(Boolean);
      const geometry = geometries.length === 1 ? geometries[0] : geometries.length ? { type: "GeometryCollection", geometries } : null;
      if (geometry) features.push({ type: "Feature", id: index + 1, properties: simpleXmlProperties(placemark), geometry });
    });
    return { type: "FeatureCollection", features };
  }
  function parseGpxDocument(doc) {
    const features = [];
    const pointFrom = (node) => {
      const lon = Number(node.getAttribute("lon")), lat = Number(node.getAttribute("lat"));
      return Number.isFinite(lon) && Number.isFinite(lat) ? [lon, lat] : null;
    };
    const pointProperties = (node) => {
      const properties = simpleXmlProperties(node);
      const ele = xmlFirst(node, "ele"), time = xmlFirst(node, "time"), type = xmlFirst(node, "type");
      if (ele) properties.elevation = Number(ele.textContent.trim());
      if (time) properties.time = time.textContent.trim();
      if (type) properties.type = type.textContent.trim();
      return properties;
    };
    xmlDescendants(doc, "wpt").forEach((node, i) => {
      const point = pointFrom(node);
      if (point) features.push({ type: "Feature", id: "wpt-" + i, properties: pointProperties(node), geometry: { type: "Point", coordinates: point } });
    });
    xmlDescendants(doc, "rte").forEach((node, i) => {
      const points = Array.from(node.children || []).filter((child) => child.localName === "rtept").map(pointFrom).filter(Boolean);
      if (points.length) features.push({ type: "Feature", id: "rte-" + i, properties: pointProperties(node), geometry: { type: "LineString", coordinates: points } });
    });
    xmlDescendants(doc, "trk").forEach((node, i) => {
      const segments = xmlDescendants(node, "trkseg").map((segment) =>
        Array.from(segment.children || []).filter((child) => child.localName === "trkpt").map(pointFrom).filter(Boolean))
        .filter((points) => points.length);
      if (segments.length) {
        const geometry = segments.length === 1 ? { type: "LineString", coordinates: segments[0] } : { type: "GeometryCollection", geometries: segments.map((coordinates) => ({ type: "LineString", coordinates })) };
        features.push({ type: "Feature", id: "trk-" + i, properties: pointProperties(node), geometry });
      }
    });
    return { type: "FeatureCollection", features };
  }
  async function renderKmlOrGpx(file) {
    if (file.size > MAX_TEXT_BYTES) throw new Error("KML / GPX spatial preview is limited to 32 MB in the browser.");
    const text = await file.text();
    const doc = new DOMParser().parseFromString(text, "application/xml");
    if (doc.querySelector("parsererror")) throw new Error("XML is malformed; no spatial features could be parsed.");
    const data = extOf(file) === ".gpx" ? parseGpxDocument(doc) : parseKmlDocument(doc);
    if (!data.features.length) throw new Error("No supported KML placemarks or GPX waypoints, routes or tracks were found.");
    addHeading(extOf(file) === ".gpx" ? "GPX route & waypoint viewer" : "KML placemark viewer",
      "Features are converted into a lightweight local GeoJSON preview. Coordinates are shown as supplied; this is not a reprojection, geodesic calculation or topology validator.");
    await renderGeoJSON(new File([JSON.stringify(data)], file.name.replace(/\.[^.]+$/, "") + ".geojson", { type: "application/geo+json" }));
    currentPreview = { type: "geojson", value: data, text: JSON.stringify(data, null, 2) };
    setTargets([{ value: "shape-geojson", label: "Export features → GeoJSON" }, { value: "geojson-csv", label: "Feature properties + geometry → CSV" }, { value: "report-json", label: "Export file report → JSON" }, { value: "zip", label: "Create ZIP archive" }]);
    addNotice("Decoded " + data.features.length + " spatial feature(s) in the browser. Original coordinates and attributes remain unchanged.", "success");
  }
  async function renderXml(file) {
    const text=await file.slice(0,MAX_TEXT_BYTES).text();
    addHeading("XML / label viewer","PDS labels, VOTable, GML, KML and other XML-family files are shown as source, not silently rewritten.");
    const doc=new DOMParser().parseFromString(text,"application/xml");
    const error=doc.querySelector("parsererror");
    metaStrip([["ROOT",doc.documentElement && doc.documentElement.nodeName || "unavailable"],["CHARACTERS",String(text.length)],["PARSE",error?"error":"well-formed XML"]]);
    addPre(text,"XML SOURCE");
    if(error) addNotice("XML parser error detected: "+error.textContent.slice(0,300),"warn");
    currentPreview={type:"xml",text:text};
    $("#viewerCopy").disabled=false;
  }
  async function renderWorkbook(file) {
    if(file.size>MAX_CONVERT_BYTES) throw new Error("Workbook exceeds the 100 MB browser safety limit. Use the official local conversion tool for large spreadsheets.");
    await loadScript(LIB.sheet,()=>!!window.XLSX);
    const workbook=window.XLSX.read(await file.arrayBuffer(),{type:"array",cellDates:true});
    if(!workbook.SheetNames.length) throw new Error("No worksheets found in this workbook.");
    const picker=$("#viewerSheet"); picker.replaceChildren();
    workbook.SheetNames.forEach((name)=>{const op=document.createElement("option");op.value=name;op.textContent=name;picker.append(op);});
    picker.classList.remove("hidden");
    addHeading("Spreadsheet viewer","Choose a worksheet. Preview is limited to "+MAX_TABLE_ROWS+" rows × 40 columns; formulas are displayed as cached values.");
    const displaySheet=(sheetName)=>{
      const sheet=workbook.Sheets[sheetName];
      const rows=window.XLSX.utils.sheet_to_json(sheet,{header:1,raw:false,defval:"",blankrows:false});
      const headers=(rows[0] || []).map((v,i)=>v || "Column "+(i+1));
      const body=rows.slice(1,MAX_TABLE_ROWS+1);
      stage().querySelector(".viewer-table-wrap")?.remove();
      addTable(body,headers,"Worksheet: "+sheetName+" · "+Math.max(0,rows.length-1)+" data row(s) · sheet export uses cached/display values.");
      currentPreview={type:"workbook",workbook:workbook,rows:rows,headers:headers,sheetName:sheetName};
    };
    displaySheet(workbook.SheetNames[0]);
    picker.onchange=()=>displaySheet(picker.value);
    metaStrip([["SHEETS",String(workbook.SheetNames.length)],["FIRST SHEET ROWS",String(Math.max(0,window.XLSX.utils.sheet_to_json(workbook.Sheets[workbook.SheetNames[0]],{header:1}).length-1))],["WORKBOOK",extLabel(file)]]);
    $("#viewerCopy").disabled=false;
  }
  async function renderPdf(file) {
    if(file.size>MAX_CONVERT_BYTES)throw new Error("PDF viewing is capped at 100 MB in this browser. Use a local PDF application for larger documents.");
    await loadScript(LIB.pdf,()=>!!window.pdfjsLib);
    window.pdfjsLib.GlobalWorkerOptions.workerSrc="https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js";
    const pdf=await window.pdfjsLib.getDocument({data:await file.arrayBuffer()}).promise;
    currentPreview={type:"pdf",pdf:pdf,page:1};
    addHeading("PDF page viewer","Page raster preview. PDF→PNG/JPEG exports the currently displayed page and is not a searchable PDF conversion.");
    metaStrip([["PAGES",String(pdf.numPages)],["PDF VERSION","PDF.js"],["RENDER MODE","Local page canvas"]]);
    const controls=document.createElement("div"); controls.className="viewer-page-controls";
    const prev=document.createElement("button"); prev.className="btn small"; prev.id="pdfPrev"; prev.textContent="← Previous";
    const label=document.createElement("span"); label.id="pdfPageLabel"; label.textContent="Page 1 / "+pdf.numPages;
    const next=document.createElement("button"); next.className="btn small"; next.id="pdfNext"; next.textContent="Next →";
    controls.append(prev,label,next); stage().append(controls);
    const canvas=document.createElement("canvas");canvas.className="viewer-pdf-canvas";stage().append(canvas);
    currentPreview.canvas=canvas;
    const renderPage=async(n)=>{
      currentPreview.page=n;
      const page=await pdf.getPage(n);
      const base=page.getViewport({scale:1});
      const scale=Math.min(1.65,1200/base.width);
      const viewport=page.getViewport({scale:scale});
      canvas.width=Math.floor(viewport.width);canvas.height=Math.floor(viewport.height);
      await page.render({canvasContext:canvas.getContext("2d"),viewport:viewport}).promise;
      label.textContent="Page "+n+" / "+pdf.numPages;
      prev.disabled=n<=1;next.disabled=n>=pdf.numPages;
    };
    prev.onclick=()=>renderPage(Math.max(1,currentPreview.page-1)).catch((e)=>status("PDF render error: "+e.message,"error"));
    next.onclick=()=>renderPage(Math.min(pdf.numPages,currentPreview.page+1)).catch((e)=>status("PDF render error: "+e.message,"error"));
    await renderPage(1);
    $("#viewerCopy").disabled=true;
  }
  async function isHDF5File(file) {
    const bytes=await readHead(file,Math.min(file.size,65536));
    const sig=[0x89,0x48,0x44,0x46,0x0d,0x0a,0x1a,0x0a];
    for(let offset=0;offset+8<=bytes.length;offset=(offset===0?512:offset*2)){
      let ok=true;for(let i=0;i<8;i++)if(bytes[offset+i]!==sig[i]){ok=false;break;}
      if(ok)return true;
    }
    return false;
  }
  async function renderNetCDF(file) {
    if (file.size > MAX_SCIENCE_BYTES) throw new Error("NetCDF files over 400 MB are too large for this browser tab. Use Panoply or xarray instead.");
    const module = await importModule(MODULES.netcdf);
    if (typeof module.NetCDFReader !== "function") throw new Error("NetCDF JavaScript reader API was not available.");
    const reader = new module.NetCDFReader(new Uint8Array(await file.arrayBuffer()));
    const sci = netcdfScience(reader);
    addHeading("NetCDF classic viewer", "Reads NetCDF classic and 64-bit offset files with netcdfjs. Choose a variable on the left to export it as CSV, Excel, JSON or a PNG image. Scale factors, offsets and fill values from the file are applied, and CF time axes become real dates.");
    metaStrip([["VERSION",reader.version || "NetCDF"],["DIMENSIONS",String((reader.dimensions || []).length)],["VARIABLES",String(sci.items.length)]]);
    renderScienceSummary(sci);
    const dims = sci.metadata.dimensions.map((d) => [d.name, d.length.toLocaleString() + (d.unlimited ? " (unlimited)" : "")]);
    if (dims.length) addTable(dims,["Dimension","Length"],"Named dimensions.");
    const attrs = Object.entries(sci.metadata.globalAttributes).map(([k, v]) => [k, typeof v === "object" ? JSON.stringify(v) : safeText(v)]);
    if (attrs.length) addTable(attrs,["Global attribute","Value"],"Global attributes.");
    attachScience(sci);
    currentPreview = {type:"netcdf", text: window.SpaceConvert.toJSON(sci.metadata)};
    $("#viewerCopy").disabled = false;
  }
  async function renderHDF5(file) {
    if (file.size > MAX_SCIENCE_BYTES) throw new Error("HDF5 files over 400 MB are too large for this browser tab. Use HDFView, Panoply or h5py instead.");
    const module = await importModule(MODULES.hdf5);
    const h5 = module.default || module.h5wasm || module;
    if (!h5 || !h5.ready) throw new Error("HDF5 WebAssembly reader did not initialize.");
    const loaded = await h5.ready;
    const FS = (loaded && loaded.FS) || h5.FS;
    if (!FS || typeof h5.File !== "function") throw new Error("HDF5 reader API is unavailable in this browser.");
    const safeName = "/space-" + Date.now() + "-" + file.name.replace(/[^a-zA-Z0-9_.-]/g,"_").slice(-90);
    FS.writeFile(safeName, new Uint8Array(await file.arrayBuffer()));
    let handle = null;
    const release = () => { try { if (handle && typeof handle.close === "function") handle.close(); } catch (_) {} try { FS.unlink(safeName); } catch (_) {} handle = null; };
    try {
      handle = new h5.File(safeName,"r");
      const sci = h5Science(handle);
      addHeading(sci.format + " viewer","Lists every group and dataset with h5wasm (WebAssembly HDF5). Choose a dataset on the left to export it as CSV, Excel, JSON or a PNG image. NetCDF-4 dimensions, scale factors and fill values are applied.");
      metaStrip([["CONTAINER",sci.format],["DATASETS",String(sci.metadata.datasets.length)],["GROUPS",String(sci.metadata.groups.length)],["FILE SIZE",formatBytes(file.size)]]);
      renderScienceSummary(sci);
      const rootAttrs = Object.entries(sci.metadata.rootAttributes).map(([k, v]) => [k, typeof v === "object" ? window.SpaceConvert.toJSON(v, 0) : safeText(v)]);
      if (rootAttrs.length) addTable(rootAttrs,["File attribute","Value"],"Attributes on the root group.");
      attachScience(sci);
      activeViewerCleanup = release;
      currentPreview={type:"hdf5",text:window.SpaceConvert.toJSON(sci.metadata)};
      $("#viewerCopy").disabled=false;
    } catch (err) { release(); throw err; }
  }
  async function parseParquetFile(file) {
    if (file.size > MAX_CONVERT_BYTES) throw new Error("Parquet preview is limited to 100 MB in the browser. Use a row-group/columnar query engine for larger files.");
    const module=await importModule(MODULES.parquet);
    if(typeof module.parquetMetadataAsync!=="function" || typeof module.parquetReadObjects!=="function") throw new Error("Parquet parser exports are unavailable.");
    const buffer=await file.arrayBuffer();
    const asyncBuffer={byteLength:buffer.byteLength,slice:(start,end)=>buffer.slice(start,end)};
    const metadata=await module.parquetMetadataAsync(asyncBuffer);
    const schema=module.parquetSchema(metadata);
    const columns=(schema.children||[]).map((child)=>child.element && child.element.name).filter(Boolean).slice(0,40);
    const totalRows=Number(metadata.num_rows || 0);
    const rows=await parquetRows(module,{file:asyncBuffer,columns:columns.length?columns:undefined,rowStart:0,rowEnd:Math.min(MAX_TABLE_ROWS,totalRows || MAX_TABLE_ROWS)});
    const allFields=(schema.children||[]).map((child)=>child.element && child.element.name).filter(Boolean);
    return {rows:rows,fields:columns.length?columns:Array.from(new Set(rows.flatMap((row)=>Object.keys(row)))),allFields:allFields,metadata:metadata,schema:schema};
  }
  /* Compressed Arrow and Parquet files: LZ4 and ZSTD (Arrow), and gzip, brotli, zstd, lz4 (Parquet). */
  async function arrowTableFromBytes(module, bytes) {
    const registry = module.compressionRegistry, types = module.CompressionType;
    if (registry && types && !registry.get(types.LZ4_FRAME)) registry.set(types.LZ4_FRAME, { decode: (b) => window.SpaceConvert.lz4FrameDecode(b) });
    try { return module.tableFromIPC(bytes); }
    catch (err) {
      if (!/codec not found/i.test(String(err && err.message)) || !registry || !types || registry.get(types.ZSTD)) throw err;
      const zstd = await importModule(MODULES.zstd).catch(() => null);
      if (!zstd || typeof zstd.decompress !== "function") throw new Error("This Arrow file uses ZSTD compression and the ZSTD decoder could not be loaded. Check your connection and try again.");
      registry.set(types.ZSTD, { decode: (b) => { const out = zstd.decompress(b); return out.byteOffset % 8 ? out.slice() : out; } });
      return module.tableFromIPC(bytes);
    }
  }
  async function parquetRows(module, options) {
    try { return await module.parquetReadObjects(options); }
    catch (err) {
      if (!/compress|codec|unsupported/i.test(String(err && err.message))) throw err;
      const codecs = await importModule(MODULES.parquetCodecs).catch(() => null);
      if (!codecs || !codecs.compressors) throw new Error("This Parquet file uses a compression the basic reader does not include, and the extra decoders could not be loaded. Check your connection and try again.");
      return module.parquetReadObjects(Object.assign({}, options, { compressors: codecs.compressors }));
    }
  }
  async function parseArrowFile(file) {
    if(file.size>MAX_CONVERT_BYTES)throw new Error("Arrow / Feather preview is limited to 100 MB in the browser.");
    const module=await importModule(MODULES.arrow);
    if(typeof module.tableFromIPC!=="function")throw new Error("Apache Arrow IPC reader did not expose tableFromIPC.");
    const table=await arrowTableFromBytes(module,new Uint8Array(await file.arrayBuffer()));
    const fields=(table.schema.fields||[]).map((field)=>field.name).slice(0,40);
    const n=Math.min(MAX_TABLE_ROWS,Number(table.numRows||0));
    const rows=[];
    for(let i=0;i<n;i++){
      const row={};
      fields.forEach((field)=>{let value;try{value=arrowCell(table.getChild(field)?.get(i),arrowIsTime(table.schema.fields.find((f)=>f.name===field)));}catch(_){value="";}row[field]=value===undefined?null:value;});
      rows.push(row);
    }
    return {rows:rows,fields:fields,totalRows:Number(table.numRows||0),schema:table.schema,table:table};
  }
  async function renderArrow(file) {
    addHeading("Apache Arrow / Feather viewer","Reads Arrow IPC files and Feather v2/IPC data through apache-arrow. The preview is bounded to 250 rows and 40 columns; this is not a full analytical query engine.");
    const parsed=await parseArrowFile(file);
    metaStrip([["TOTAL ROWS",Number(parsed.totalRows).toLocaleString()],["COLUMNS",String(parsed.fields.length)],["SAMPLE ROWS",String(parsed.rows.length)]]);
    addTable(parsed.rows.map((row)=>parsed.fields.map((field)=>row[field])),parsed.fields,"Bounded row sample. Nested Arrow values are displayed as values, not flattened.");
    const sci=arrowScience(file,parsed.table);
    const schemaText=window.SpaceConvert.toJSON(sci.metadata.schema);
    addPre(schemaText,"ARROW SCHEMA");
    attachScience(sci);
    addNotice("The table above shows the first "+parsed.rows.length+" rows. Conversions export every row and every column.");
    currentPreview={type:"arrow",rows:parsed.rows,headers:parsed.fields,text:schemaText};
    $("#viewerCopy").disabled=false;
  }
  async function renderParquet(file) {
    addHeading("Apache Parquet / GeoParquet viewer","Reads a bounded row sample in-browser using hyparquet. This supports inspection and small exports, not full-size analytical queries; Compressed files (Snappy, gzip, ZSTD, LZ4, Brotli) are supported; extra decoders load only when needed.");
    status("Reading Parquet footer and selected rows…");
    const parsed=await parseParquetFile(file);
    const meta=parsed.metadata;
    const total=Number(meta.num_rows||0);
    metaStrip([["ROWS",Number.isFinite(total)?total.toLocaleString():"unknown"],["COLUMNS",String(parsed.fields.length)],["SAMPLE ROWS",String(parsed.rows.length)]]);
    addTable(parsed.rows.map((r)=>parsed.fields.map((f)=>r[f])),parsed.fields,"Row sample only. Full record count may be much larger; no rows beyond the preview limit are loaded.");
    const schemaText=window.SpaceConvert.toJSON(parsed.schema);
    addPre(schemaText,"PARQUET SCHEMA");
    attachScience(parquetScience(file,meta,parsed.allFields.length?parsed.allFields:parsed.fields));
    addNotice("The table above shows the first "+parsed.rows.length+" rows. Conversions export every row"+(total>window.SpaceConvert.LIMITS.tableRows?" up to "+window.SpaceConvert.LIMITS.tableRows.toLocaleString():"")+" and every column.");
    currentPreview={type:"parquet",rows:parsed.rows,headers:parsed.fields,text:schemaText};
    $("#viewerCopy").disabled=false;
  }
  function fitsValue(view,bitpix,offset) {
    if(bitpix===8) return view.getUint8(offset);
    if(bitpix===16) return view.getInt16(offset,false);
    if(bitpix===32) return view.getInt32(offset,false);
    if(bitpix===-32) return view.getFloat32(offset,false);
    if(bitpix===-64) return view.getFloat64(offset,false);
    return null;
  }
  async function hasFitsPrimarySignature(file) {
    const bytes=await readHead(file,16);
    const signature=Array.from(bytes.slice(0,9)).map((byte)=>String.fromCharCode(byte)).join("");
    return signature.startsWith("SIMPLE  =");
  }
  async function renderMatHeader(file) {
    if(file.size<128)throw new Error("MAT-file is shorter than a Level-5 header.");
    const header=await readHead(file,128);
    const text=Array.from(header.slice(0,116)).map((b)=>String.fromCharCode(b)).join("").replace(/\0+$/,"").trim();
    const endian=String.fromCharCode(header[126]||0,header[127]||0);
    const versionHex="0x"+header[125].toString(16).padStart(2,"0")+header[124].toString(16).padStart(2,"0");
    const isHdf5=await isHDF5File(file);
    addHeading("MATLAB MAT-file reader","Reads numeric, logical and text variables from MATLAB v5 to v7 files (compressed or not), including variables inside structs and cells. MATLAB v7.3 files are HDF5 and open in the HDF5 reader.");
    metaStrip([["CONTAINER",isHdf5?"MATLAB v7.3 / HDF5":"MATLAB MAT-file"],["SIZE",formatBytes(file.size)],["ENDIAN MARKER",endian||"unknown"],["HEADER VERSION",versionHex]]);
    addPre(text||"MATLAB Level-5 header is not readable as text.", "MAT-FILE DESCRIPTIVE HEADER");
    const notice=addNotice(isHdf5?"This file has an HDF5 signature. Try the HDF5 reader for group and dataset metadata. MATLAB object semantics and sparse/cell structures may need MATLAB-compatible software.":"Header inspection only. Full MATLAB Level-5 parsing and variable export are not implemented for all classes/compression layouts; use MATLAB, GNU Octave or a specialist MAT-file reader for scientific conversions.","warn");
    currentPreview={type:"mat",text:text,headerVersion:versionHex,endian:endian,hdf5:isHdf5};
    $("#viewerCopy").disabled=false;
    setTargets([{value:"report-json",label:"Export file report → JSON"},{value:"zip",label:"Create ZIP archive"}]);
    if(isHdf5)return;
    const sci=await matScience(file).catch((err)=>{addNotice("Variables could not be read: "+((err&&err.message)||err),"warn");return null;});
    if(sci&&sci.items.length){
      notice.remove();
      attachScience(sci);
      renderScienceSummary(sci,"Variables you can convert");
      if(sci.skipped.length)addNotice("Not converted: "+sci.skipped.join(", ")+". Sparse matrices and MATLAB objects need MATLAB, Octave or scipy.","warn");
    }
  }
  async function inspectFitsHdus(file) {
    if(file.size>MAX_CONVERT_BYTES)return {hdus:[],error:"HDU enumeration skipped above the 100 MB browser safety limit."};
    try {
      await loadScript(LIB.fitsjs,()=>!!(window.astro&&window.astro.FITS));
      const parsed=await new Promise((resolve,reject)=>{
        let complete=false;
        const timeout=setTimeout(()=>{if(!complete){complete=true;reject(new Error("FITS.js HDU scan timed out; showing the basic header view instead."));}},15000);
        try {
          new window.astro.FITS(file,function(){
            if(complete)return;
            complete=true;clearTimeout(timeout);resolve(this);
          });
        } catch(err) {
          complete=true;clearTimeout(timeout);reject(err);
        }
      });
      const hdus=(parsed.hdus||[]).map((hdu,index)=>{
        const header=hdu.header;
        const axisCount=Number(header.get("NAXIS")||0);
        const dimensions=[];
        for(let i=1;i<=Math.min(axisCount,9);i++)dimensions.push(header.get("NAXIS"+i));
        const extType=header.get("XTENSION")||header.extensionType||(index===0?"PRIMARY":"IMAGE");
        const dataUnit=hdu.data;
        let type=dataUnit&&dataUnit.constructor&&dataUnit.constructor.name||"No data";
        return {index:index,extType:safeText(extType),bitpix:header.get("BITPIX"),naxis:axisCount,dimensions:dimensions,extname:header.get("EXTNAME")||"",bunit:header.get("BUNIT")||"",dataType:type,header:header,dataUnit:dataUnit};
      });
      return {hdus:hdus,error:null};
    } catch(err) {
      return {hdus:[],error:(err&&err.message)||String(err)};
    }
  }
  async function readFitsTableSample(hdus) {
    const candidate=(hdus||[]).find((hdu)=>hdu.dataUnit && typeof hdu.dataUnit.getRows==="function" && Array.isArray(hdu.dataUnit.columns) && Number(hdu.dataUnit.rows)>0);
    if(!candidate)return null;
    const table=candidate.dataUnit;
    const fields=table.columns.filter((field)=>field!=null).map((field)=>String(field));
    if(!fields.length)return null;
    const count=Math.min(MAX_TABLE_ROWS,Number(table.rows)||0);
    const rows=await new Promise((resolve,reject)=>{
      let settled=false;
      const timer=setTimeout(()=>{if(!settled){settled=true;reject(new Error("FITS table sample read timed out."));}},12000);
      const done=(value)=>{if(settled)return;settled=true;clearTimeout(timer);resolve(Array.isArray(value)?value:[]);};
      try {
        const result=table.getRows(0,count,(value)=>done(value));
        if(Array.isArray(result))done(result);
      } catch(err) {if(!settled){settled=true;clearTimeout(timer);reject(err);}}
    });
    const normalized=rows.slice(0,count).map((row)=>{
      const output={};
      fields.forEach((field)=>{
        let value=row && row[field];
        if(value instanceof ArrayBuffer)value=Array.from(new Uint8Array(value));
        else if(ArrayBuffer.isView(value))value=Array.from(value);
        else if(Array.isArray(value))value=value.slice(0,1000);
        output[field]=value==null?null:value;
      });
      return output;
    });
    return {hdu:candidate.index,name:candidate.extname||("HDU "+candidate.index),rows:normalized,fields:fields,totalRows:Number(table.rows)||0};
  }
  const FITS_RANGE_CHUNK_BYTES = 10 * 2880;
  const FITS_MAX_HEADER_BYTES = 16 * 1024 * 1024;
  const FITS_MAX_PREVIEW_READ_BYTES = 48 * 1024 * 1024;
  const FITS_MAX_SAMPLE_ROWS = 192;
  const FITS_MAX_DISPLAY_DIMENSION = 1200;
  function parseFitsHeaderValue(card) {
    let raw=card.slice(10),quoted=false,cut=raw.length;
    for(let i=0;i<raw.length;i++) {
      if(raw[i]==="'") {
        if(quoted && raw[i+1]==="'"){i++;continue;}
        quoted=!quoted;
      } else if(raw[i]==="/" && !quoted){cut=i;break;}
    }
    raw=raw.slice(0,cut).trim();
    if(raw.startsWith("'")) {
      let value=raw.slice(1);
      if(value.endsWith("'"))value=value.slice(0,-1);
      return value.replace(/''/g,"'").trim();
    }
    if(raw==="T")return true;
    if(raw==="F")return false;
    if(raw==="")return "";
    const num=Number(raw.replace(/[dD]/,"E"));
    return Number.isFinite(num)?num:raw;
  }
  async function readFitsHeaderAt(file, baseOffset=0) {
    const chunks=[];
    let total=0,headerEnd=-1;
    const available=Math.max(0,file.size-baseOffset);
    while(total<Math.min(available,FITS_MAX_HEADER_BYTES)) {
      const start=total,end=Math.min(available,total+FITS_RANGE_CHUNK_BYTES);
      if(end<=start)break;
      const bytes=new Uint8Array(await file.slice(baseOffset+start,baseOffset+end).arrayBuffer());
      if(!bytes.length)break;
      chunks.push(bytes);total+=bytes.length;
      for(let p=0;p+80<=bytes.length;p+=80) {
        const key=Array.from(bytes.subarray(p,p+8)).map((byte)=>String.fromCharCode(byte)).join("").trim();
        if(key==="END"){headerEnd=start+p+80;break;}
      }
      if(headerEnd>=0) {
        const all=new Uint8Array(total);let offset=0;
        chunks.forEach((chunk)=>{all.set(chunk,offset);offset+=chunk.length;});
        const headers={},headerCards=[];
        for(let p=0;p<headerEnd;p+=80) {
          const card=Array.from(all.subarray(p,p+80)).map((byte)=>String.fromCharCode(byte)).join("");
          const key=card.slice(0,8).trim();
          if(key==="END")break;
          if(card[8]==="=") {
            const value=parseFitsHeaderValue(card);
            headers[key]=value;
            headerCards.push({key:key,value:value,card:card});
          }
        }
        if(baseOffset===0) {
          const signature=headerCards.find((card)=>card.key==="SIMPLE");
          if(!signature || signature.value!==true)throw new Error("The file does not have a valid SIMPLE = T primary FITS header.");
        } else if(!headers.XTENSION) {
          throw new Error("Expected a FITS extension header at byte offset "+baseOffset+".");
        }
        const paddedHeaderBytes=Math.ceil(headerEnd/2880)*2880;
        return {headers,headerCards,headerStart:baseOffset,headerEnd:baseOffset+headerEnd,headerLength:headerEnd,dataOffset:baseOffset+paddedHeaderBytes,headerBytes:all.slice(0,paddedHeaderBytes)};
      }
    }
    throw new Error(total>=FITS_MAX_HEADER_BYTES
      ? "No END card found within the 16 MB HDU-header safety limit."
      : "FITS HDU header is incomplete or missing its END card at byte offset "+baseOffset+".");
  }
  async function readFitsPrimaryHeader(file) {
    return readFitsHeaderAt(file,0);
  }
  function fitsHduDataLength(headers) {
    const naxis=Number(headers.NAXIS||0),bitpix=Math.abs(Number(headers.BITPIX||0));
    if(!Number.isInteger(naxis)||naxis<0||naxis>9||!Number.isFinite(bitpix)||bitpix%8!==0)return null;
    let elements=naxis===0?0:1;
    for(let i=1;i<=naxis;i++) {
      const dimension=Number(headers["NAXIS"+i]);
      if(!Number.isSafeInteger(dimension)||dimension<0)return null;
      elements*=dimension;
      if(!Number.isSafeInteger(elements))return null;
    }
    const pcount=Number(headers.PCOUNT||0),gcount=Number(headers.GCOUNT==null?1:headers.GCOUNT);
    if(!Number.isSafeInteger(pcount)||pcount<0||!Number.isSafeInteger(gcount)||gcount<1)return null;
    const size=(elements*bitpix/8+pcount)*gcount;
    return Number.isSafeInteger(size)&&size>=0?size:null;
  }
  async function scanFitsHdus(file,maxHdus=32) {
    const hdus=[];
    let offset=0;
    for(let index=0;index<maxHdus&&offset<file.size;index++) {
      let parsed;
      try {parsed=await readFitsHeaderAt(file,offset);} catch(err) {
        if(index===0)throw err;
        break;
      }
      const headers=parsed.headers,dataLength=fitsHduDataLength(headers);
      const xtension=safeText(headers.XTENSION||"PRIMARY").toUpperCase();
      const record={index:index,headers:headers,headerCards:parsed.headerCards,headerStart:parsed.headerStart,headerEnd:parsed.headerEnd,headerBytes:parsed.headerBytes,dataOffset:parsed.dataOffset,dataLength:dataLength,xtension:xtension};
      hdus.push(record);
      if(dataLength==null)break;
      const nextOffset=parsed.dataOffset+Math.ceil(dataLength/2880)*2880;
      if(!Number.isSafeInteger(nextOffset)||nextOffset<=offset||nextOffset>file.size)break;
      offset=nextOffset;
    }
    return hdus;
  }
  function isFitsNumericImage(hdu) {
    const h=hdu.headers||{},type=safeText(h.XTENSION||"").toUpperCase();
    const naxis=Number(h.NAXIS||0),bitpix=Number(h.BITPIX);
    return type!=="BINTABLE" && h.ZIMAGE!==true && naxis>=2 && [8,16,32,-32,-64].includes(bitpix)
      && Number(h.NAXIS1)>0 && Number(h.NAXIS2)>0 && hdu.dataLength!=null;
  }
  function isFitsBinaryTable(hdu) {
    const h=hdu.headers||{};
    return safeText(h.XTENSION||"").toUpperCase()==="BINTABLE" && Number(h.NAXIS1)>0 && Number(h.NAXIS2)>=0 && Number(h.TFIELDS||0)>0;
  }
  function decodeFitsBinaryTable(hdu, bytes, rowCount) {
    const h=hdu.headers,rowBytes=Number(h.NAXIS1),numFields=Number(h.TFIELDS||0);
    const fields=[],descriptors=[];
    let byteOffset=0;
    for(let i=1;i<=Math.min(numFields,512);i++) {
      const name=safeText(h["TTYPE"+i]||("COL_"+i));
      const form=safeText(h["TFORM"+i]||"").replace(/\s+/g,"").toUpperCase();
      const match=form.match(/^(\d*)([LXBIJKAEDCMPQ])(?:\(\d+\))?/);
      if(!match)throw new Error("Unsupported FITS binary-table format descriptor: "+form+" ("+name+").");
      const repeat=Number(match[1]||1),type=match[2];
      const unit=({L:1,X:0,B:1,I:2,J:4,K:8,A:1,E:4,D:8,C:8,M:16,P:8,Q:16})[type];
      const size=type==="X"?Math.ceil(repeat/8):repeat*unit;
      if(!Number.isSafeInteger(size)||size<0||byteOffset+size>rowBytes)throw new Error("FITS TFORM fields exceed NAXIS1 row width.");
      descriptors.push({name,form,repeat,type,offset:byteOffset,size});
      fields.push(name);byteOffset+=size;
    }
    if(byteOffset>rowBytes)throw new Error("Parsed FITS table columns exceed the declared row width.");
    const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
    const decoder=new TextDecoder("latin1");
    const readOne=(offset,type)=>{
      if(type==="L")return String.fromCharCode(view.getUint8(offset));
      if(type==="B")return view.getUint8(offset);
      if(type==="I")return view.getInt16(offset,false);
      if(type==="J")return view.getInt32(offset,false);
      if(type==="K")return typeof view.getBigInt64==="function"?String(view.getBigInt64(offset,false)):String(view.getInt32(offset,false));
      if(type==="E")return view.getFloat32(offset,false);
      if(type==="D")return view.getFloat64(offset,false);
      if(type==="C")return [view.getFloat32(offset,false),view.getFloat32(offset+4,false)];
      if(type==="M")return [view.getFloat64(offset,false),view.getFloat64(offset+8,false)];
      return null;
    };
    const rows=[];
    for(let rowIndex=0;rowIndex<rowCount;rowIndex++) {
      const base=rowIndex*rowBytes,row={};
      descriptors.forEach((field)=>{
        const start=base+field.offset;
        let value;
        if(field.type==="A")value=decoder.decode(bytes.subarray(start,start+field.size)).replace(/\0+$/g,"").trimEnd();
        else if(field.type==="X") {
          const bitCount=Math.min(field.repeat,256),bits=[];
          for(let b=0;b<bitCount;b++)bits.push((view.getUint8(start+Math.floor(b/8))>>(7-b%8))&1);
          value=bits.join("");
        } else if(field.type==="P"||field.type==="Q") {
          const values=[];
          for(let j=0;j<Math.min(field.repeat,8);j++) {
            const at=start+j*(field.type==="P"?8:16);
            values.push(field.type==="P"?[view.getInt32(at,false),view.getInt32(at+4,false)]:
              [typeof view.getBigInt64==="function"?String(view.getBigInt64(at,false)):view.getInt32(at,false),
               typeof view.getBigInt64==="function"?String(view.getBigInt64(at+8,false)):view.getInt32(at+8,false)]);
          }
          value=field.repeat===1?values[0]:values;
        } else if(field.repeat===1)value=readOne(start,field.type);
        else {
          const unit=field.type==="C"?8:field.type==="M"?16:({L:1,B:1,I:2,J:4,K:8,E:4,D:8})[field.type]||1;
          const n=Math.min(field.repeat,256),values=[];
          for(let j=0;j<n;j++)values.push(readOne(start+j*unit,field.type));
          value=values;
        }
        if(field.type==="L") {
          if(Array.isArray(value))value=value.map((v)=>v==="T");
          else value=value==="T";
        }
        row[field.name]=value;
      });
      rows.push(row);
    }
    return {fields:fields,rows:rows,columns:descriptors};
  }
  async function renderLargeFitsTable(file,hdu,directory) {
    const h=hdu.headers,rowBytes=Number(h.NAXIS1),totalRows=Number(h.NAXIS2);
    if(!Number.isSafeInteger(rowBytes)||rowBytes<=0||!Number.isSafeInteger(totalRows)||totalRows<0)
      throw new Error("FITS BINTABLE has invalid NAXIS1/NAXIS2 dimensions.");
    if(rowBytes>FITS_MAX_PREVIEW_READ_BYTES)throw new Error("A single FITS table row exceeds the 48 MB read budget.");
    const rowLimit=Math.min(MAX_TABLE_ROWS,totalRows,Math.floor(FITS_MAX_PREVIEW_READ_BYTES/rowBytes));
    addHeading(file.isRangeSource?"Remote FITS table viewer":"Large FITS binary-table viewer",
      "Shows typed values from a bounded prefix of the BINTABLE rows using byte-range reads. The original table is not fully loaded or changed; variable-length P/Q payloads are shown as descriptors rather than dereferenced heap data.");
    addPre(hdu.headerCards.map((card)=>card.key.padEnd(8," ")+" = "+safeText(card.value)).join("\n"),"SELECTED BINTABLE HEADER");
    metaStrip([["SOURCE SIZE",formatBytes(file.size)],["HDU",String(hdu.index)],["TABLE",safeText(h.NAXIS2)+" rows"],["ROW WIDTH",formatBytes(rowBytes)],["SAMPLE ROWS",String(rowLimit)],["HEADER / HEAP",formatBytes(hdu.dataLength)]]);
    const rowsBufferLength=rowBytes*rowLimit;
    const bytes=rowsBufferLength?new Uint8Array(await file.slice(hdu.dataOffset,hdu.dataOffset+rowsBufferLength).arrayBuffer()):new Uint8Array(0);
    if(bytes.length!==rowsBufferLength)throw new Error("FITS BINTABLE sample range returned fewer bytes than NAXIS1 × sampled rows.");
    const decoded=decodeFitsBinaryTable(hdu,bytes,rowLimit);
    addTable(decoded.rows.map((row)=>decoded.fields.map((field)=>row[field])),decoded.fields,
      "Showing "+rowLimit+" of "+totalRows.toLocaleString()+" rows from HDU "+hdu.index+". Exports contain only this sample.");
    addNotice("FITS table exports contain at most "+MAX_TABLE_ROWS+" sampled rows. P/Q variable-length column descriptors are not dereferenced; scientific units, time systems and calibration metadata require a FITS-aware workflow.","warn");
    if(file.isRangeSource)addNotice("Remote preview fetched only FITS headers and the first table sample range. The complete source was not downloaded.","success");
    const text=JSON.stringify({hdu:hdu.index,headers:h,rowCount:totalRows,fields:decoded.fields,rows:decoded.rows},null,2);
    currentPreview={type:"fits",text:text,hdus:directory.map((entry)=>({index:entry.index,type:entry.xtension,dimensions:[entry.headers.NAXIS1,entry.headers.NAXIS2].filter((value)=>value!=null)})),fitsRows:decoded.rows,fitsFields:decoded.fields,fitsTableHdu:safeText(h.EXTNAME||("HDU "+hdu.index)),fitsTableRows:totalRows,largeFile:true,rangeBased:true,bytesRead:rowsBufferLength};
    $("#viewerCopy").disabled=false;
    setTargets([{value:"fits-table-csv",label:"Table sample → CSV"},{value:"fits-table-json",label:"Table sample → JSON"},{value:"fits-table-xlsx",label:"Table sample → XLSX"},{value:"report-json",label:"Export file report → JSON"},{value:"zip",label:"Create ZIP archive"}]);
  }
  async function renderFitsRangePreview(file) {
    const directory=await scanFitsHdus(file,32);
    if(!directory.length)throw new Error("No valid FITS HDU headers were found.");
    const imageHdu=directory.find(isFitsNumericImage);
    const tableHdu=directory.find(isFitsBinaryTable);
    if(!imageHdu) {
      if(tableHdu)return renderLargeFitsTable(file,tableHdu,directory);
      const first=directory[0],headers=first.headers;
      const details=first.headerCards.map((card)=>card.key.padEnd(8," ")+" = "+safeText(card.value)).join("\n");
      addHeading(file.isRangeSource?"Remote FITS range viewer":"Large FITS viewer",
        "HDU headers were scanned by byte offset, but no supported numeric image plane or BINTABLE was found.");
      addPre(details,"PRIMARY HDU HEADER");
      addTable(directory.map((hdu)=>[hdu.index,hdu.xtension,hdu.headers.BITPIX??"",hdu.headers.NAXIS??"",hdu.headers.NAXIS1??"",hdu.headers.NAXIS2??"",hdu.headers.EXTNAME??""]),
        ["HDU","Type","BITPIX","NAXIS","NAXIS1","NAXIS2","EXTNAME"],"HDU directory sample.");
      addNotice("This large FITS file may contain a compressed image extension, ASCII table, random-groups data, or unsupported extension. Header inventory is available; use a FITS-aware application for its payload.","warn");
      currentPreview={type:"fits",text:details,largeFile:true,hdus:directory};
      $("#viewerCopy").disabled=false;
      setTargets([{value:"report-json",label:"Export file report → JSON"},{value:"zip",label:"Create ZIP archive"}]);
      return;
    }
    const hdu=imageHdu,headers=hdu.headers,headerEnd=hdu.headerEnd,dataOffset=hdu.dataOffset;
    const bitpix=Number(headers.BITPIX),naxis=Number(headers.NAXIS),width=Number(headers.NAXIS1),height=Number(headers.NAXIS2);
    const details=hdu.headerCards.map((card)=>card.key.padEnd(8," ")+" = "+safeText(card.value)).join("\n");
    addHeading(file.isRangeSource?"Remote FITS range viewer":"Large FITS image viewer",
      "Reads the selected image HDU header and a distributed set of pixel rows. Large cubes use the first 2-D plane. The full source is not loaded into memory and is never changed.");
    addPre(details,"HDU "+hdu.index+" HEADER");
    if(directory.length>1)addTable(directory.map((entry)=>[entry.index,entry.xtension,entry.headers.BITPIX??"",entry.headers.NAXIS??"",entry.headers.NAXIS1??"",entry.headers.NAXIS2??"",entry.headers.EXTNAME??""]),
      ["HDU","Type","BITPIX","NAXIS","NAXIS1","NAXIS2","EXTNAME"],"Header-only directory; payload bytes are skipped by their FITS offsets.");
    const bytesPerPixel=Math.abs(bitpix)/8;
    const rowBytes=width*bytesPerPixel,pixelCount=width*height;
    if(!Number.isSafeInteger(rowBytes)||!Number.isSafeInteger(pixelCount)||rowBytes<=0||dataOffset+rowBytes>file.size) {
      throw new Error("FITS dimensions and file size disagree, or a pixel row is too large to address safely.");
    }
    if(dataOffset+pixelCount*bytesPerPixel>file.size) {
      addNotice("The selected image plane appears to extend beyond the declared source length. The preview will fail safely if any sampled range is incomplete.","warn");
    }
    if(rowBytes>FITS_MAX_PREVIEW_READ_BYTES)throw new Error("One FITS image row exceeds the 48 MB read budget. Use a native FITS application for this unusually wide image.");
    const scale=Math.min(1,FITS_MAX_DISPLAY_DIMENSION/width,FITS_MAX_DISPLAY_DIMENSION/height);
    const displayW=Math.max(1,Math.round(width*scale)),displayH=Math.max(1,Math.round(height*scale));
    const sampleRows=Math.max(1,Math.min(displayH,FITS_MAX_SAMPLE_ROWS,Math.floor(FITS_MAX_PREVIEW_READ_BYTES/rowBytes)));
    const sample=new Float64Array(displayW*sampleRows);
    const bscale=Number(headers.BSCALE==null?1:headers.BSCALE),bzero=Number(headers.BZERO==null?0:headers.BZERO);
    const blank=bitpix>0 && headers.BLANK!=null ? Number(headers.BLANK) : null;
    const selectedRows=Array.from({length:sampleRows},(_,i)=>Math.min(height-1,Math.floor(i*height/sampleRows)));
    let min=Infinity,max=-Infinity,completed=0;
    const concurrency=6;
    for(let cursor=0;cursor<selectedRows.length;cursor+=concurrency) {
      const batch=selectedRows.slice(cursor,cursor+concurrency);
      const rowBuffers=await Promise.all(batch.map(async(sourceY)=>{
        const start=dataOffset+sourceY*rowBytes;
        const bytes=new Uint8Array(await file.slice(start,start+rowBytes).arrayBuffer());
        if(bytes.length!==rowBytes)throw new Error("Range read returned a partial FITS pixel row at source row "+sourceY+".");
        return {sourceY,view:new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength)};
      }));
      for(const row of rowBuffers) {
        const sampleY=selectedRows.indexOf(row.sourceY);
        for(let x=0;x<displayW;x++) {
          const sourceX=Math.min(width-1,Math.floor(x*width/displayW));
          const raw=fitsValue(row.view,bitpix,sourceX*bytesPerPixel);
          const idx=sampleY*displayW+x,value=raw===blank?NaN:raw*bscale+bzero;
          sample[idx]=value;
          if(Number.isFinite(value)){if(value<min)min=value;if(value>max)max=value;}
        }
      }
      completed+=rowBuffers.length;
      status("Sampling FITS HDU "+hdu.index+": "+completed+" / "+sampleRows+" rows; sampling at most "+formatBytes(rowBytes*sampleRows)+" of pixel data.");
    }
    const span=(max-min)||1,sampledCanvas=document.createElement("canvas");
    sampledCanvas.width=displayW;sampledCanvas.height=sampleRows;
    const sampleCtx=sampledCanvas.getContext("2d"),sampleImage=sampleCtx.createImageData(displayW,sampleRows);
    for(let i=0;i<sample.length;i++) {
      const value=sample[i],v=Number.isFinite(value)?Math.max(0,Math.min(255,Math.round((value-min)/span*255))):0;
      sampleImage.data[i*4]=v;sampleImage.data[i*4+1]=v;sampleImage.data[i*4+2]=v;sampleImage.data[i*4+3]=Number.isFinite(value)?255:0;
    }
    sampleCtx.putImageData(sampleImage,0,0);
    const canvas=document.createElement("canvas");canvas.className="viewer-science-canvas";canvas.width=displayW;canvas.height=displayH;
    canvas.getContext("2d").drawImage(sampledCanvas,0,0,displayW,displayH);
    const wrap=document.createElement("div");wrap.className="viewer-image-frame";wrap.append(canvas);stage().append(wrap);
    metaStrip([["SOURCE SIZE",formatBytes(file.size)],["HDU",String(hdu.index)],["IMAGE",width+" × "+height],["BITPIX",String(bitpix)],["PREVIEW",displayW+" × "+displayH],["ROWS READ",String(sampleRows)+" / "+height],["PIXEL DATA",formatBytes(rowBytes*sampleRows)+" maximum"]]);
    addNotice("Downsampled preview only: "+sampleRows+" rows were sampled across the full height. Pixel intensity uses a linear stretch of sampled values; cube preview selects the first 2-D plane, and no scientific calibration or FITS compliance validation is performed.","warn");
    if(file.isRangeSource)addNotice("Remote preview uses HTTP Range. Only selected header blocks and image rows were fetched; the server's full file was not downloaded.","success");
    currentPreview={type:"fits",canvas:canvas,text:details,largeFile:true,rangeBased:true,dimensions:[width,height],bitpix:bitpix,hdu:hdu.index,rowsRead:sampleRows,bytesRead:rowBytes*sampleRows+hdu.headerBytes.length,hdus:directory};
    $("#viewerCopy").disabled=false;
    setTargets([{value:"png",label:"Rendered thumbnail → PNG"},{value:"jpeg",label:"Rendered thumbnail → JPEG"},{value:"report-json",label:"Export file report → JSON"},{value:"zip",label:"Create ZIP archive"}]);
  }
  function validateRemoteFITSUrl(raw) {
    let url;
    try {url=new URL(String(raw||"").trim());} catch(_){throw new Error("Enter a complete public HTTPS URL to a FITS file.");}
    if(url.protocol!=="https:")throw new Error("Remote FITS preview requires HTTPS.");
    if(url.username||url.password)throw new Error("Do not include a username or password in the URL.");
    const host=url.hostname.toLowerCase();
    if(host==="localhost"||host.endsWith(".localhost")||host.endsWith(".local")||host.endsWith(".internal")||host==="metadata.google.internal")throw new Error("Private/local hosts are not allowed in remote preview.");
    const ipv4=host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
    if(ipv4) {
      const a=Number(ipv4[1]),b=Number(ipv4[2]);
      if(a===0||a===10||a===127||a>=224||(a===169&&b===254)||(a===172&&b>=16&&b<=31)||(a===192&&b===168)||(a===100&&b>=64&&b<=127)||(a===198&&(b===18||b===19)))throw new Error("Private, loopback, link-local or reserved IP destinations are not allowed.");
    }
    if(/\.fits\.gz$|\.fz$|\.fits\.fz$/i.test(url.pathname))throw new Error("Range preview needs an uncompressed, seekable FITS file. GZIP/FITS tile-compressed streams need a specialized indexed reader.");
    return url;
  }
  async function fetchRemoteRange(url,start,end) {
    if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<0||end<=start)throw new Error("Invalid FITS byte range.");
    let response;
    try {
      response=await fetch(url.href,{method:"GET",headers:{Range:"bytes="+start+"-"+(end-1)},mode:"cors",credentials:"omit",cache:"no-store",redirect:"error"});
    } catch(err) {
      throw new Error("Browser could not read the remote FITS range. Check the URL, HTTPS, CORS permission, and whether the server redirects; paste the final public file URL rather than a landing page.");
    }
    if(response.status!==206) {
      try {if(response.body&&response.body.cancel)await response.body.cancel();} catch(_){}
      if(response.status===200)throw new Error("Server ignored the Range header and returned a full response. SPACE stopped without downloading the large file.");
      throw new Error("Range request failed with HTTP "+response.status+". Confirm the public URL permits CORS, byte ranges, and redirects to the final file URL.");
    }
    const contentRange=response.headers.get("content-range");
    const match=contentRange&&contentRange.match(/^bytes\s+(\d+)-(\d+)\/(\d+)$/i);
    if(!match)throw new Error("The server did not expose a valid Content-Range header. Its CORS policy must expose Content-Range for large-file preview.");
    const actualStart=Number(match[1]),actualEnd=Number(match[2]),total=Number(match[3]);
    if(actualStart!==start||actualEnd!==Math.min(end,total)-1||!Number.isSafeInteger(total)||total<=actualEnd)throw new Error("Server returned an unexpected Content-Range for the requested FITS bytes.");
    const bytes=new Uint8Array(await response.arrayBuffer());
    if(bytes.length!==actualEnd-actualStart+1)throw new Error("Range response length did not match its Content-Range header.");
    return {bytes,total,start:actualStart,end:actualEnd+1};
  }
  async function createRemoteFitsFile(rawUrl) {
    const url=validateRemoteFITSUrl(rawUrl);
    const initial=await fetchRemoteRange(url,0,FITS_RANGE_CHUNK_BYTES);
    const cache=[{start:0,end:initial.end,bytes:initial.bytes}];
    return {
      name:(/\.(fits?|fts)$/i.test(url.pathname.split("/").pop()||"")?(url.pathname.split("/").pop()||"remote.fits"):((url.pathname.split("/").pop()||"remote")+".fits")),
      type:"application/fits",
      size:initial.total,
      isRangeSource:true,
      url:url.href,
      slice(start,end) {
        const from=Math.max(0,Number(start)||0),to=Math.min(this.size,Number(end)||this.size);
        const ready=(async()=>{
          if(to<=from) return new Uint8Array(0);
          const saved=cache.find((item)=>item.start<=from&&item.end>=to);
          if(saved)return saved.bytes.slice(from-saved.start,to-saved.start);
          const response=await fetchRemoteRange(url,from,to);
          if(response.total!==this.size)throw new Error("Remote file size changed during preview. Reload the source.");
          return response.bytes;
        })();
        return {
          size:Math.max(0,to-from),
          arrayBuffer:async()=>{const bytes=await ready;return bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength);},
          text:async()=>new TextDecoder().decode(await ready)
        };
      }
    };
  }
  async function openRemoteFits() {
    const input=$("#remoteFitsUrl"),button=$("#openRemoteFits"),url=String(input.value||"").trim();
    if(!url){status("Enter a public HTTPS FITS URL to preview.");input.focus();return;}
    button.disabled=true;status("Checking range support and reading the FITS header…");
    try {
      const file=await createRemoteFitsFile(url);
      await renderFile(file);
    } catch(err) {status((err&&err.message)||String(err),"error");}
    finally {button.disabled=false;}
  }
  async function renderFits(file) {
    let viewError=null;
    try { await renderFitsView(file); } catch(err) { viewError=err; }
    try {
      let sci=await fitsScience(file);
      const compressed=sci.items.filter((it)=>it.attrs&&(it.attrs.ZIMAGE===true||String(it.attrs.ZIMAGE).trim().toUpperCase()==="T"));
      if(compressed.length&&window.SpaceReaders&&window.SpaceReaders.fz){
        try{
          const fz=await window.SpaceReaders.fz.read(file,readerContext(file));
          const keep=sci.items.filter((it)=>!compressed.includes(it)&&!(fz.items||[]).some((f)=>f.label===it.label));
          sci=Object.assign({},sci,{items:keep.concat(fz.items||[]),headerText:fz.headerText||sci.headerText});
        }catch(err){addNotice("A tile-compressed image in this file could not be decompressed: "+err.message,"warn");}
      }
      attachScience(sci);
      renderScienceSummary(sci,{title:"What you can convert",note:"Every image and table in this FITS file, read straight from the data. Pick one on the left. Tables export in full, images at full resolution."});
      if(!currentPreview || currentPreview.type!=="fits") currentPreview={type:"fits",text:sci.headerText};
      if(viewError) addNotice("The preview could not be drawn ("+viewError.message+"), but the data can still be converted.","warn");
    } catch(err) {
      if(viewError) throw viewError;
      addNotice("FITS conversion reader: "+err.message,"warn");
    }
  }
  async function renderFitsView(file) {
    if(file.isRangeSource || file.size>MAX_CONVERT_BYTES) return renderFitsRangePreview(file);
    const fitsInspection=await inspectFitsHdus(file);
    const bytes=await readHead(file,Math.min(file.size,2880*32));
    const text=Array.from(bytes).map((b)=>String.fromCharCode(b)).join("");
    const headers={}; let end=-1;
    for(let i=0;i+80<=text.length;i+=80) {
      const card=text.slice(i,i+80); const key=card.slice(0,8).trim();
      if(key==="END") {end=i+80;break;}
      if(card[8]==="=") {
        let raw=card.slice(10).split("/")[0].trim();
        if(raw.startsWith("'")&&raw.endsWith("'")) raw=raw.slice(1,-1).trim();
        const num=Number(raw); headers[key]=raw!=="" && Number.isFinite(num) && !raw.startsWith("'") ? num : raw;
      }
    }
    addHeading("FITS astronomy viewer","FITS.js parses available HDUs / extension headers; SPACE renders a conservative primary 2-D image preview. This is not FITSverify or scientific compliance validation.");
    const details=Object.entries(headers).map((e)=>e[0].padEnd(8," ")+" = "+e[1]).join("\n");
    addPre(details || text.slice(0,2880),"PRIMARY HDU HEADER");
    const bitpix=Number(headers.BITPIX), width=Number(headers.NAXIS1), height=Number(headers.NAXIS2), naxis=Number(headers.NAXIS);
    metaStrip([["BITPIX",String(headers.BITPIX||"unknown")],["DIMENSIONS",naxis>=2 ? width+" × "+height : String(naxis||"unknown")+" axis/axes"],["HEADER",end>=0?"END card found":"header incomplete"]]);
    if(fitsInspection.hdus.length) {
      addTable(fitsInspection.hdus.map((hdu)=>[hdu.index,hdu.extType,hdu.bitpix==null?"":hdu.bitpix,hdu.naxis,hdu.dimensions.join(" × "),hdu.extname,hdu.dataType,hdu.bunit]),
        ["HDU","Type","BITPIX","Axes","Dimensions","EXTNAME","Data unit","BUNIT"],
        "Parsed by astrojs/fitsjs · HDU summaries only. Image preview below is still the primary plane.");
    } else if(fitsInspection.error) addNotice("Extended FITS reader: "+fitsInspection.error,"warn");
    let fitsTableSample=null;
    try {
      fitsTableSample=await readFitsTableSample(fitsInspection.hdus);
      if(fitsTableSample) {
        addTable(fitsTableSample.rows.map((row)=>fitsTableSample.fields.map((field)=>row[field])),
          fitsTableSample.fields,
          fitsTableSample.name+" · "+fitsTableSample.totalRows.toLocaleString()+" total rows; showing up to "+MAX_TABLE_ROWS+". Table values are parsed by FITS.js.");
      }
    } catch(err) { addNotice("FITS table preview could not be read: "+err.message,"warn"); }
    if(end<0 || naxis<2 || !width || !height || ![8,16,32,-32,-64].includes(bitpix)) {
      addNotice("This FITS file has no supported primary 2-D image plane. A recognized table extension is shown above when available; cubes, compressed images and full scientific validation still need a specialized workflow.","warn");
      currentPreview={type:"fits",text:details,hdus:fitsInspection.hdus,fitsRows:fitsTableSample&&fitsTableSample.rows,fitsFields:fitsTableSample&&fitsTableSample.fields,fitsTableHdu:fitsTableSample&&fitsTableSample.name};$("#viewerCopy").disabled=false;return;
    }
    const dataOffset=Math.ceil(end/2880)*2880;
    const pixelCount=width*height, bytesPerPixel=Math.abs(bitpix)/8;
    if(!Number.isSafeInteger(pixelCount) || pixelCount>4000000 || dataOffset+pixelCount*bytesPerPixel>file.size) {
      addNotice("Image plane is too large or incomplete for browser rendering. Header details are available above.","warn");
      currentPreview={type:"fits",text:details};$("#viewerCopy").disabled=false;return;
    }
    const outW=Math.min(1400,width),outH=Math.min(1400,height,Math.max(1,Math.round(height*outW/width)));
    const sample=new Float64Array(outW*outH); const view=new DataView(await file.slice(dataOffset,dataOffset+pixelCount*bytesPerPixel).arrayBuffer());
    const bscale=Number(headers.BSCALE ?? 1), bzero=Number(headers.BZERO ?? 0);
    let min=Infinity,max=-Infinity;
    for(let y=0;y<outH;y++) for(let x=0;x<outW;x++) {
      const sx=Math.min(width-1,Math.floor(x*width/outW)),sy=Math.min(height-1,Math.floor(y*height/outH));
      const v=fitsValue(view,bitpix,(sy*width+sx)*bytesPerPixel)*bscale+bzero,idx=y*outW+x;
      sample[idx]=v;
      if(Number.isFinite(v)){if(v<min)min=v;if(v>max)max=v;}
    }
    const canvas=document.createElement("canvas");canvas.className="viewer-science-canvas";canvas.width=outW;canvas.height=outH;
    const ctx=canvas.getContext("2d"),img=ctx.createImageData(outW,outH),span=(max-min)||1;
    for(let i=0;i<sample.length;i++){const v=Math.max(0,Math.min(255,Math.round((sample[i]-min)/span*255)));img.data[i*4]=v;img.data[i*4+1]=v;img.data[i*4+2]=v;img.data[i*4+3]=Number.isFinite(sample[i])?255:0;}
    ctx.putImageData(img,0,0);
    const wrap=document.createElement("div");wrap.className="viewer-image-frame";wrap.append(canvas);stage().append(wrap);
    currentPreview={type:"fits",canvas:canvas,text:details,hdus:fitsInspection.hdus,fitsRows:fitsTableSample&&fitsTableSample.rows,fitsFields:fitsTableSample&&fitsTableSample.fields,fitsTableHdu:fitsTableSample&&fitsTableSample.name};
    metaStrip([["PIXEL SCALE",String(min)+" → "+String(max)],["PREVIEW",outW+" × "+outH],["RENDER","Grayscale stretch"]]);
    $("#viewerCopy").disabled=false;
  }
  async function renderGeoTiff(file) {
    if(file.size>MAX_SCIENCE_BYTES)throw new Error("GeoTIFF files over 400 MB are too large for this browser tab. Use GDAL or QGIS for larger rasters.");
    await loadScript(LIB.geotiff,()=>!!window.GeoTIFF);
    const tiff=await window.GeoTIFF.fromBlob(file);
    const image=await tiff.getImage();
    const width=image.getWidth(),height=image.getHeight(),samples=image.getSamplesPerPixel()||1;
    const outW=Math.min(1200,width),outH=Math.max(1,Math.round(height*outW/width));
    const data=await image.readRasters({width:outW,height:outH,interleave:true});
    let nodata=null;try{nodata=image.getGDALNoData();}catch(_){}
    const isNoData=(v)=>!Number.isFinite(v)||(nodata!=null&&v===nodata);
    const min=[Infinity,Infinity,Infinity],max=[-Infinity,-Infinity,-Infinity];
    const count=outW*outH;
    for(let p=0;p<count;p++)for(let c=0;c<Math.min(3,samples);c++){const v=Number(data[p*samples+c]);if(!isNoData(v)){min[c]=Math.min(min[c],v);max[c]=Math.max(max[c],v);}}
    const canvas=document.createElement("canvas");canvas.className="viewer-science-canvas";canvas.width=outW;canvas.height=outH;
    const ctx=canvas.getContext&&canvas.getContext("2d");
    if(ctx){
      const img=ctx.createImageData(outW,outH);
      for(let p=0;p<count;p++) {
        let empty=false;
        for(let c=0;c<3;c++){
          const band=Math.min(c,samples-1),v=Number(data[p*samples+band]),span=(max[band]-min[band])||1;
          if(isNoData(v))empty=true;
          img.data[p*4+c]=Math.max(0,Math.min(255,Math.round((v-min[band])/span*255)));
        }
        img.data[p*4+3]=empty?0:255;
      }
      ctx.putImageData(img,0,0);
    }
    addHeading("GeoTIFF / cloud-optimized raster viewer","A downsampled display stretch is used for preview. Raw raster values, georeferencing and scientific units are not altered in the original file.");
    const frame=document.createElement("div");frame.className="viewer-image-frame";frame.append(canvas);stage().append(frame);
    metaStrip([["RASTER",width+" × "+height],["BANDS",String(samples)],["PREVIEW",outW+" × "+outH]]);
    const info={};
    try { info.origin=image.getOrigin(); info.resolution=image.getResolution(); info.boundingBox=image.getBoundingBox(); } catch(_){}
    addPre(JSON.stringify(info,null,2),"GEOREFERENCE METADATA");
    currentPreview={type:"tiff",canvas:canvas,metadata:info};
    try {
      const sci=await geotiffScience(tiff,image,file);
      attachScience(sci);
      renderScienceSummary(sci,{title:"What you can convert",note:"Each band at full resolution. CSV exports include map coordinates for every pixel when the file is georeferenced."});
    } catch(err) { addNotice("Band export is unavailable: "+err.message,"warn"); }
  }
  function inspectZipCentralDirectory(bytes) {
    const u16=(offset)=>bytes[offset] | (bytes[offset+1] << 8);
    const u32=(offset)=>(bytes[offset] | (bytes[offset+1]<<8) | (bytes[offset+2]<<16) | (bytes[offset+3]<<24)) >>> 0;
    if(bytes.length<22)throw new Error("ZIP archive is too short to contain a central directory.");
    let eocd=-1;
    const lower=Math.max(0,bytes.length-65557);
    for(let i=bytes.length-22;i>=lower;i--) {
      if(u32(i)===0x06054b50 && i+22+u16(i+20)<=bytes.length){eocd=i;break;}
    }
    if(eocd<0)throw new Error("ZIP end-of-central-directory record was not found. ZIP64 and self-extracting variants may require a desktop archive utility.");
    if(u16(eocd+4)!==0 || u16(eocd+6)!==0)throw new Error("Multi-disk ZIP archives are not supported in the browser.");
    const diskEntries=u16(eocd+8),entryCount=u16(eocd+10),directorySize=u32(eocd+12),directoryOffset=u32(eocd+16);
    if(entryCount===0xffff||diskEntries===0xffff||directorySize===0xffffffff||directoryOffset===0xffffffff)throw new Error("ZIP64 archives are not supported by this bounded browser extractor yet.");
    if(entryCount>MAX_ARCHIVE_ENTRIES)throw new Error("Archive contains more than "+MAX_ARCHIVE_ENTRIES+" entries. Use a desktop archive utility for very large packages.");
    if(directoryOffset+directorySize>eocd || directoryOffset+directorySize>bytes.length)throw new Error("ZIP central directory size or offset is invalid.");
    let offset=directoryOffset,totalExpanded=0,totalCompressed=0;
    for(let i=0;i<entryCount;i++){
      if(offset+46>bytes.length || u32(offset)!==0x02014b50)throw new Error("ZIP central directory entry is malformed or truncated.");
      const flags=u16(offset+8),compressed=u32(offset+20),expanded=u32(offset+24);
      const nameLength=u16(offset+28),extraLength=u16(offset+30),commentLength=u16(offset+32);
      if(flags&1)throw new Error("Encrypted ZIP entries are not supported by this browser reader.");
      if(compressed===0xffffffff||expanded===0xffffffff)throw new Error("ZIP64 entry sizes are not supported in this browser.");
      totalExpanded+=expanded;totalCompressed+=compressed;
      if(totalExpanded>MAX_ARCHIVE_EXPANDED_BYTES)throw new Error("Archive expands beyond the "+formatBytes(MAX_ARCHIVE_EXPANDED_BYTES)+" browser safety limit. Extract it with a desktop archive utility.");
      offset+=46+nameLength+extraLength+commentLength;
      if(offset>directoryOffset+directorySize || offset>bytes.length)throw new Error("ZIP directory entry extends outside the declared central directory.");
    }
    return {entryCount:entryCount,compressedBytes:totalCompressed,expandedBytes:totalExpanded};
  }
  async function gunzipBounded(bytes, maxBytes=MAX_ARCHIVE_EXPANDED_BYTES) {
    return new Promise((resolve,reject)=>{
      const chunks=[];let total=0,settled=false,stream=null;
      const finishError=(error)=>{if(settled)return;settled=true;clearTimeout(timer);try{stream&&stream.terminate();}catch(_){}reject(error);};
      const timer=setTimeout(()=>finishError(new Error("GZIP decompression timed out. Use a local archive tool for this payload.")),45000);
      try {
        stream=new window.fflate.Gunzip((chunk,final)=>{
          if(settled)return;
          total+=chunk.byteLength;
          if(total>maxBytes){finishError(new Error("Expanded data exceeds the "+formatBytes(maxBytes)+" browser safety limit."));return;}
          chunks.push(chunk);
          if(final){
            settled=true;clearTimeout(timer);
            const result=new Uint8Array(total);let offset=0;
            chunks.forEach((part)=>{result.set(part,offset);offset+=part.byteLength;});
            resolve(result);
          }
        });
        const blockSize=16*1024;
        for(let offset=0;offset<bytes.length && !settled;offset+=blockSize) {
          const end=Math.min(bytes.length,offset+blockSize);
          stream.push(bytes.subarray(offset,end),end===bytes.length);
        }
      } catch(err) {finishError(err);}
    });
  }
  function parseTarArchive(bytes) {
    const entries={};
    const readString=(offset,length)=>new TextDecoder("utf-8",{fatal:false}).decode(bytes.subarray(offset,offset+length)).replace(/\0.*$/s,"").trim();
    const readOctal=(offset,length)=>{const raw=readString(offset,length).trim();if(!raw)return 0;const val=parseInt(raw.replace(/^\x00+/,""),8);return Number.isFinite(val)&&val>=0?val:0;};
    let offset=0,longName="";
    while(offset+512<=bytes.length){
      const block=bytes.subarray(offset,offset+512);
      if(block.every((value)=>value===0))break;
      const name=readString(offset,100);
      const prefix=readString(offset+345,155);
      const fullName=(prefix?prefix+"/":"")+name;
      const size=readOctal(offset+124,12);
      const type=String.fromCharCode(bytes[offset+156]||48);
      const start=offset+512;
      if(size<0 || start+size>bytes.length)throw new Error("TAR entry size is invalid or the archive is truncated.");
      if(type==="L")longName=new TextDecoder().decode(bytes.subarray(start,start+size)).replace(/\0.*$/s,"");
      else if(type==="0"||type==="\0"||type==="7"){
        const entryName=(longName||fullName).replace(/^\.\//,"");
        longName="";
        if(entryName && !entryName.endsWith("/"))entries[entryName]=bytes.slice(start,start+size);
      }
      const padded=Math.ceil(size/512)*512;
      if(!Number.isSafeInteger(padded) || padded<0 || start+padded>bytes.length)break;
      offset=start+padded;
    }
    return entries;
  }
  async function renderTarFile(file) {
    if(file.size>MAX_CONVERT_BYTES)throw new Error("TAR archive preview is limited to 100 MB in the browser.");
    let bytes=new Uint8Array(await file.arrayBuffer());
    if(/\.tar\.gz$/i.test(file.name)||/\.tgz$/i.test(file.name)){
      await loadScript(LIB.fflate,()=>!!window.fflate);
      bytes=await gunzipBounded(bytes);
    }
    const entries=parseTarArchive(bytes),names=Object.keys(entries);
    addHeading("TAR / TAR.GZ archive viewer","Shows regular files in a local TAR archive; compressed .tar.gz and .tgz files are expanded in memory. PAX metadata, sparse files and uncommon extensions may be skipped.");
    metaStrip([["ENTRIES",String(names.length)],["ARCHIVE SIZE",formatBytes(file.size)],["EXPANDED",formatBytes(bytes.byteLength)]]);
    addTable(names.slice(0,1000).map((name)=>[name,formatBytes(entries[name].byteLength),entries[name].byteLength]),["Entry path","Expanded size","Bytes"],names.length>1000?"First 1,000 entries shown.":"Regular files only.");
    const list=document.createElement("div");list.className="viewer-archive-list";
    names.slice(0,500).forEach((name)=>{
      const row=document.createElement("div");row.className="viewer-archive-item";
      const title=document.createElement("span");title.textContent=name;
      const info=document.createElement("small");info.textContent=formatBytes(entries[name].byteLength);
      const btn=document.createElement("button");btn.className="btn small";btn.textContent="Extract";
      btn.onclick=()=>downloadBlob(new Blob([entries[name]]),name.split("/").pop()||"extracted.bin");
      row.append(title,info,btn);list.append(row);
    });
    stage().append(list);
    currentPreview={type:"tar",entries:entries,text:JSON.stringify(names,null,2)};
    setTargets([{value:"report-json",label:"Export archive inventory → JSON"},{value:"zip",label:"Wrap original archive in ZIP"}]);
  }
  async function renderZarrArchive(entries, file) {
    const allNames=Object.keys(entries).filter((name)=>!name.endsWith("/"));
    const metadataPaths=allNames.filter((name)=>/(^|\/)(\.zarray|zarr\.json)$/.test(name));
    if(!metadataPaths.length)throw new Error("No Zarr array metadata (.zarray or zarr.json) found inside this archive.");
    const firstParts=allNames.map((name)=>name.split("/")[0]).filter(Boolean);
    const commonTop=firstParts.length && firstParts.every((part)=>part===firstParts[0]) && allNames.every((name)=>name.includes("/")) ? firstParts[0]+"/" : "";
    const store=new Map();
    for(const name of allNames){
      const clean=commonTop && name.startsWith(commonTop) ? name.slice(commonTop.length) : name;
      store.set("/"+clean.replace(/^\/+/,""),entries[name]);
    }
    const zarr=await importModule(MODULES.zarr);
    const arrays=[];
    for(const path of metadataPaths){
      const clean=commonTop && path.startsWith(commonTop) ? path.slice(commonTop.length) : path;
      let metadata={};
      try {metadata=JSON.parse(new TextDecoder().decode(entries[path]));} catch(_){continue;}
      const isArray=clean.endsWith("/.zarray") || clean===".zarray" || ((clean.endsWith("/zarr.json")||clean==="zarr.json") && metadata.node_type==="array");
      if(isArray){
        const arrayPath=clean.replace(/\/(\.zarray|zarr\.json)$/,"");
        arrays.push({path:arrayPath,metadata,metaFile:path});
      }
    }
    if(!arrays.length)throw new Error("Zarr group metadata was found, but no array metadata could be parsed. This ZIP may contain a group with no directly listed arrays.");
    const selected=arrays[0];
    const location=zarr.root(store).resolve(selected.path ? "/"+selected.path : "/");
    const array=await zarr.open(location,{kind:"array"});
    const shape=Array.from(array.shape||[]);
    const attrs=array.attrs||selected.metadata.attributes||{};
    const chunks=Array.from(array.chunks||selected.metadata.chunks||[]);
    addHeading("Zarr v2 / v3 array viewer","Reads one array from a zipped Zarr store through zarrita.js. The preview is a bounded sample slice; chunk codecs vary by Zarr version and store.");
    metaStrip([["ZARR ARRAYS",String(arrays.length)],["SHAPE",shape.join(" × ")||"unknown"],["DTYPE",String(array.dtype||selected.metadata.dtype||selected.metadata.data_type||"unknown")],["CHUNKS",chunks.join(" × ")||"metadata-defined"]]);
    addPre(JSON.stringify({selectedArray:selected.path||"/",metadata:selected.metadata,attributes:attrs},null,2),"ARRAY METADATA & ATTRIBUTES");
    const rows=[],headers=[];
    let sample=null,sampleShape=[];
    try {
      if(shape.length) {
        const selection=shape.map((dim,i)=>zarr.slice(0,Math.min(Number(dim)||1,i===0?30:i===1?40:1)));
        sample=await zarr.get(array,selection);
        sampleShape=Array.from(sample.shape||[]);
        const values=Array.from(sample.data||[]);
        if(shape.length===1) {
          headers.push("Index","Value");
          for(let i=0;i<Math.min(values.length,MAX_TABLE_ROWS);i++)rows.push([i,values[i]]);
        } else {
          const width=sampleShape[1]||1,height=sampleShape[0]||1;
          for(let c=0;c<Math.min(width,40);c++)headers.push("Column "+(c+1));
          for(let row=0;row<Math.min(height,MAX_TABLE_ROWS);row++){
            const valuesRow=[];
            for(let col=0;col<headers.length;col++){const idx=row*width+col;valuesRow.push(idx<values.length?values[idx]:"");}
            rows.push(valuesRow);
          }
        }
      }
    } catch(err) {
      addNotice("Array metadata loaded, but sample decoding failed: "+err.message+". The store may use a codec or datatype that needs additional support.","warn");
    }
    if(rows.length)addTable(rows,headers,"Bounded sample: "+sampleShape.join(" × ")+". Higher dimensions are sampled at index 0 beyond the first two axes.");
    else addNotice("Array metadata is available, but sample values could not be decoded. Try a Zarr store with supported codecs or the provider's official reader.","warn");
    const extra=allNames.length>1000 ? " First 1,000 archive entries listed." : "";
    addTable(allNames.slice(0,1000).map((name)=>[name,formatBytes(entries[name].byteLength)]),["Store key","Bytes"],"Local store inventory."+extra);
    const printableRows=rows.map((row)=>Object.fromEntries(headers.map((header,i)=>[header,row[i]])));
    currentPreview={type:"zarr",rows:printableRows,headers:headers,shape:shape,dtype:String(array.dtype||selected.metadata.dtype||selected.metadata.data_type||""),metadata:selected.metadata,attributes:attrs,sampleShape:sampleShape,arrayPath:selected.path,text:JSON.stringify({metadata:selected.metadata,attributes:attrs},null,2)};
    $("#viewerCopy").disabled=false;
    const fakeZarrFile=new File([new Uint8Array(0)],file.name.replace(/\.zip$/i,"").replace(/\.zarr$/i,"")+".zarr",{type:"application/octet-stream"});
    activeFormatRecord=await findFormatRecord(fakeZarrFile);
    try { const sci=await zarrScience(zarr,store,arrays); attachScience(sci); if(sci.items.length>1) renderScienceSummary(sci,{title:"What you can convert",note:"Every array in this Zarr store. Pick one on the left."}); } catch(err) { addNotice("Full-array export is unavailable: "+err.message,"warn"); }
    setTargets(targetsFor(file,"zarr"));
  }
  async function renderArchive(file) {
    if(file.size>MAX_CONVERT_BYTES) throw new Error("Archive is over the 100 MB browser extraction limit; use a desktop archive tool for larger data.");
    const ext=extOf(file);
    if(ext!==".bz2")await loadScript(LIB.fflate,()=>!!window.fflate);
    const bytes=new Uint8Array(await file.arrayBuffer());
    let entries;
    if(ext===".bz2") {
      await loadScript(LIB.bz2,()=>!!window.bz2 && typeof window.bz2.decompress==="function");
      const output=window.bz2.decompress(bytes,true);activeDecompressedBytes=output;
      addHeading("BZIP2 decompression viewer","Decompressed locally with the MIT-licensed SheetJS bz2 reader. Expanded data stays in browser memory until you download it.");
      metaStrip([["COMPRESSED",formatBytes(file.size)],["EXPANDED",formatBytes(output.byteLength)],["TYPE","BZIP2 stream"]]);
      const preview=output.subarray(0,Math.min(output.length,2*1024*1024));
      addPre(new TextDecoder("utf-8",{fatal:false}).decode(preview),"DECOMPRESSED TEXT PREVIEW");
      if(preview.length<output.length)addNotice("Text preview truncated; the complete decompressed payload is available for download.");
      currentPreview={type:"bz2",bytes:output};setTargets([{value:"decompress",label:"Download decompressed payload"},{value:"report-json",label:"Export file report → JSON"},{value:"zip",label:"Wrap original in ZIP"}]);
      const btn=document.createElement("button");btn.className="btn small";btn.textContent="Download decompressed file";btn.onclick=()=>downloadBlob(new Blob([output]),file.name.replace(/\.bz2$/i,"")||"decompressed.bin");stage().append(btn);
      return;
    }
    if(ext===".gz" || /\.gz$/i.test(file.name)) {
      const output=await gunzipBounded(bytes);activeDecompressedBytes=output;
      addHeading("GZIP inspector","The compressed payload has been decompressed locally in memory. Use the download button to save it separately.");
      metaStrip([["COMPRESSED",formatBytes(file.size)],["EXPANDED",formatBytes(output.byteLength)],["TYPE","GZIP stream"]]);
      const preview=output.subarray(0,Math.min(output.length,2*1024*1024));
      addPre(new TextDecoder("utf-8",{fatal:false}).decode(preview),"DECOMPRESSED TEXT PREVIEW");
      if(preview.length<output.length)addNotice("Text preview truncated; the decompressed data can still be downloaded in full.");
      currentPreview={type:"gzip",bytes:output};setTargets([{value:"decompress",label:"Download decompressed payload"},{value:"report-json",label:"Export file report → JSON"},{value:"zip",label:"Wrap original in ZIP"}]);
      const btn=document.createElement("button");btn.className="btn small";btn.textContent="Download decompressed file";btn.onclick=()=>downloadBlob(new Blob([output]),file.name.replace(/\.gz$/i,"")||"decompressed.bin");stage().append(btn);
      return;
    }
    const archiveStats=inspectZipCentralDirectory(bytes);
    entries=window.fflate.unzipSync(bytes);activeArchive=entries;
    const names=Object.keys(entries);
    const hasZarrMetadata=names.some((name)=>/(^|\/)(\.zarray|zarr\.json)$/.test(name));
    if(hasZarrMetadata) {
      await renderZarrArchive(entries,file);
      addNotice("Zarr archive preflight counted "+archiveStats.entryCount+" entries and "+formatBytes(archiveStats.expandedBytes)+" uncompressed. Exports refer only to the displayed sample slice, not the complete multidimensional store.","warn");
      return;
    }
    const kmlName=names.find((name)=>/\.kml$/i.test(name));
    if(kmlName) {
      const kmlFile=new File([entries[kmlName]],kmlName,{type:"application/vnd.google-earth.kml+xml"});
      activeFormatRecord=await findFormatRecord(kmlFile);
      await renderKmlOrGpx(kmlFile);
      addNotice("KMZ archive parsed locally: "+kmlName+". Archive preflight counted "+archiveStats.entryCount+" entries and "+formatBytes(archiveStats.expandedBytes)+" uncompressed. Other archive entries remain in the original download.","success");
      return;
    }
    if(names.some((name)=>/\.shp$/i.test(name))) {
      await loadScript(LIB.shpJs,()=>typeof window.shp==="function");
      addHeading("Shapefile / ZIP geospatial viewer","Reading a local ZIP that contains one or more .shp layers with shpjs. CRS files are preserved in the input package; coordinates are displayed as delivered and are not reprojected.");
      const decoded=await window.shp(bytes.buffer);
      const layers=(Array.isArray(decoded)?decoded:[decoded]).filter(Boolean);
      const features=[];
      layers.forEach((layer)=>{
        if(layer.type==="FeatureCollection")features.push(...(layer.features||[]).map((feature)=>Object.assign({},feature,{properties:Object.assign({__layer:layer.fileName||"layer"},feature.properties||{})})));
        else if(layer.type==="Feature")features.push(Object.assign({},layer,{properties:layer.properties||{}}));
      });
      if(!features.length)throw new Error("SHP entries were present but no features could be decoded from this ZIP.");
      const geo={type:"FeatureCollection",features:features};
      const geoFile=new File([JSON.stringify(geo)],file.name.replace(/\.zip$/i,"")+".geojson",{type:"application/geo+json"});
      activeFormatRecord=await findFormatRecord(geoFile);
      await renderGeoJSON(geoFile);
      addNotice("Shapefile archive parsed locally: "+layers.length+" layer(s), "+features.length+" feature(s). ZIP preflight counted "+archiveStats.entryCount+" entries and "+formatBytes(archiveStats.expandedBytes)+" uncompressed. Attribute schemas, CRS/projection and topology should still be checked in a GIS.","success");
      currentPreview={type:"geojson",value:geo,text:JSON.stringify(geo,null,2)};
      setTargets([{value:"shape-geojson",label:"Export features → GeoJSON"},{value:"geojson-csv",label:"Feature properties + geometry → CSV"},{value:"report-json",label:"Export file report → JSON"},{value:"zip",label:"Create ZIP archive"}]);
      return;
    }
    addHeading("ZIP archive browser","Archive entries are listed locally. Extraction uses the original entry bytes; no server upload is performed.");
    metaStrip([["ENTRIES",String(names.length)],["ARCHIVE SIZE",formatBytes(file.size)],["EXPANDED",formatBytes(archiveStats.expandedBytes)],["EXTRACTION","Local only"]]);
    const rows=names.slice(0,1000).map((name)=>[name,formatBytes(entries[name].byteLength),entries[name].byteLength]);
    addTable(rows,["Entry path","Expanded size","Bytes"],names.length>1000?"First 1,000 entries shown.":"Archive entry listing.");
    const list=document.createElement("div");list.className="viewer-archive-list";
    names.slice(0,500).forEach((name)=>{
      const row=document.createElement("div");row.className="viewer-archive-item";
      const title=document.createElement("span");title.textContent=name;
      const info=document.createElement("small");info.textContent=formatBytes(entries[name].byteLength);
      const btn=document.createElement("button");btn.className="btn small";btn.textContent="Extract";
      btn.onclick=()=>downloadBlob(new Blob([entries[name]]),name.split("/").pop()||"extracted.bin");
      row.append(title,info,btn);list.append(row);
    });
    stage().append(list);
    currentPreview={type:"zip",entries:entries};
    setTargets([{value:"report-json",label:"Export archive inventory → JSON"},{value:"zip",label:"Create ZIP of original archive (nested)"}]);
  }
  async function renderGeoJSON(file) {
    const text=await file.slice(0,MAX_TEXT_BYTES).text();
    if(file.size>MAX_TEXT_BYTES) throw new Error("GeoJSON preview is limited to 32 MB in this browser.");
    const data=JSON.parse(text);
    const features=data.type==="FeatureCollection" ? (data.features||[]) : data.type==="Feature" ? [data] : [];
    const pairs=[];
    const collect=(c)=>{if(Array.isArray(c)&&c.length>=2&&typeof c[0]==="number"&&typeof c[1]==="number"){if(pairs.length<25000)pairs.push([c[0],c[1]]);return;}if(Array.isArray(c))c.forEach(collect);};
    features.forEach((feature)=>collect(feature.geometry&&feature.geometry.coordinates));
    addHeading("GeoJSON feature viewer","Local longitude/latitude extent sketch for inspection. Not a map projection, geodesic rendering or GIS topology validator.");
    const geometryCounts={};
    features.forEach((f)=>{const type=f.geometry&&f.geometry.type||"No geometry";geometryCounts[type]=(geometryCounts[type]||0)+1;});
    metaStrip([["FEATURES",String(features.length)],["COORDINATES",String(pairs.length)],["GEOMETRIES",Object.keys(geometryCounts).length ? Object.keys(geometryCounts).join(", ") : "none"]]);
    if(pairs.length){
      const minX=pairs.reduce((m,p)=>Math.min(m,p[0]),Infinity),maxX=pairs.reduce((m,p)=>Math.max(m,p[0]),-Infinity),minY=pairs.reduce((m,p)=>Math.min(m,p[1]),Infinity),maxY=pairs.reduce((m,p)=>Math.max(m,p[1]),-Infinity),dx=maxX-minX||1,dy=maxY-minY||1;
      const svgNS="http://www.w3.org/2000/svg";
      const svg=document.createElementNS(svgNS,"svg");svg.setAttribute("viewBox","0 0 800 420");svg.setAttribute("role","img");svg.setAttribute("aria-label","GeoJSON coordinate extent preview");svg.classList.add("viewer-geojson-map");
      const bg=document.createElementNS(svgNS,"rect");bg.setAttribute("x","0");bg.setAttribute("y","0");bg.setAttribute("width","800");bg.setAttribute("height","420");bg.setAttribute("rx","12");bg.setAttribute("fill","#f0f7f8");svg.append(bg);
      for(let x=60;x<800;x+=70){const line=document.createElementNS(svgNS,"path");line.setAttribute("d","M"+x+" 0 V420");line.setAttribute("stroke","#dce7ea");line.setAttribute("stroke-width","1");svg.append(line);}
      for(let y=50;y<420;y+=60){const line=document.createElementNS(svgNS,"path");line.setAttribute("d","M0 "+y+" H800");line.setAttribute("stroke","#dce7ea");line.setAttribute("stroke-width","1");svg.append(line);}
      const xy=(point)=>[24+(point[0]-minX)/dx*752,396-(point[1]-minY)/dy*372];
      const pointsFrom=(coords)=>{const out=[];const walk=(c)=>{if(out.length>=25000)return;if(Array.isArray(c)&&c.length>=2&&typeof c[0]==="number"&&typeof c[1]==="number"){out.push(c);return;}if(Array.isArray(c))c.forEach(walk);};walk(coords);return out;};
      const pathD=(coords,close)=>{const p=pointsFrom(coords);if(!p.length)return "";return p.map((point,i)=>{const q=xy(point);return (i?"L":"M")+q[0].toFixed(2)+" "+q[1].toFixed(2);}).join(" ")+(close?" Z":"");};
      const addPath=(d,fill,stroke)=>{if(!d)return;const el=document.createElementNS(svgNS,"path");el.setAttribute("d",d);el.setAttribute("fill",fill||"none");el.setAttribute("stroke",stroke||"#087f9d");el.setAttribute("stroke-width","1.7");el.setAttribute("stroke-linejoin","round");el.setAttribute("stroke-linecap","round");el.setAttribute("fill-rule","evenodd");svg.append(el);};
      const renderGeom=(geom)=>{
        if(!geom)return;
        const c=geom.coordinates;
        if(geom.type==="Point"){const q=xy(c);const el=document.createElementNS(svgNS,"circle");el.setAttribute("cx",q[0]);el.setAttribute("cy",q[1]);el.setAttribute("r","4");el.setAttribute("fill","#087f9d");el.setAttribute("stroke","#ffffff");el.setAttribute("stroke-width","1.5");svg.append(el);}
        else if(geom.type==="MultiPoint") pointsFrom(c).forEach((pt)=>{const q=xy(pt),el=document.createElementNS(svgNS,"circle");el.setAttribute("cx",q[0]);el.setAttribute("cy",q[1]);el.setAttribute("r","3.3");el.setAttribute("fill","#087f9d");svg.append(el);});
        else if(geom.type==="LineString")addPath(pathD(c,false),"none","#187fa4");
        else if(geom.type==="MultiLineString")c.forEach((line)=>addPath(pathD(line,false),"none","#187fa4"));
        else if(geom.type==="Polygon")c.forEach((ring,i)=>addPath(pathD(ring,true),i===0?"rgba(25,143,155,.19)":"none","#187f82"));
        else if(geom.type==="MultiPolygon")c.forEach((poly)=>{poly.forEach((ring,i)=>addPath(pathD(ring,true),i===0?"rgba(25,143,155,.19)":"none","#187f82"));});
        else if(geom.type==="GeometryCollection")(geom.geometries||[]).forEach(renderGeom);
      };
      features.slice(0,250).forEach((feature)=>renderGeom(feature.geometry));
      const frame=document.createElement("div");frame.className="viewer-image-frame";frame.append(svg);stage().append(frame);
      metaStrip([["LONGITUDE",minX.toFixed(5)+" … "+maxX.toFixed(5)],["LATITUDE",minY.toFixed(5)+" … "+maxY.toFixed(5)],["DRAWN FEATURES",String(Math.min(features.length,250))]]);
    } else addNotice("No coordinate pairs were found. Displaying the document structure below.","warn");
    if(pairs.length>=25000)addNotice("Spatial display is sampled to the first 25,000 coordinate pairs and first 250 features for responsiveness. The original GeoJSON is unchanged.","warn");
    const propertyRows=features.slice(0,100).map((f,i)=>[i+1,f.geometry&&f.geometry.type||"",JSON.stringify(f.properties||{})]);
    if(propertyRows.length)addTable(propertyRows,["#","Geometry","Properties"],"First 100 features.");
    addPre(JSON.stringify(data,null,2).slice(0,200000),"GEOJSON STRUCTURE");
    currentPreview={type:"geojson",value:data,text:JSON.stringify(data,null,2)};
    $("#viewerCopy").disabled=false;
  }
  async function renderPointCloud(file, extension) {
    const MAX_LAS_BYTES=50*1024*1024;
    const MAX_RENDER_POINTS=200000;
    const MAX_EXPORT_POINTS=100000;
    if(file.size>MAX_LAS_BYTES)throw new Error("LAS/LAZ parsing is capped at 50 MB here because the reader expands point records into memory. Use PDAL or CloudCompare for larger point clouds.");
    const [core,lasModule,THREE,ControlsModule]=await Promise.all([
      importModule(MODULES.loadersCore),
      importModule(MODULES.loadersLas),
      importModule(MODULES.three),
      importModule(MODULES.orbitControls)
    ]);
    if(typeof core.parse!=="function" || !lasModule.LASLoader)throw new Error("The LAS/LAZ reader did not expose the expected loaders.gl API.");
    status("Reading point-cloud header and records…");
    const buffer=await file.arrayBuffer();
    const parsed=await core.parse(buffer,lasModule.LASLoader);
    const positionAttribute=parsed && parsed.attributes && parsed.attributes.POSITION;
    const positions=positionAttribute && (positionAttribute.value || positionAttribute);
    if(!positions || positions.length<3 || positions.length%3!==0)throw new Error("LAS/LAZ reader did not return a usable XYZ point array.");
    const totalPoints=Math.floor(positions.length/3);
    const sampleCount=Math.min(totalPoints,MAX_EXPORT_POINTS);
    const exportPoints=[];
    const intensityAttr=parsed.attributes.intensity;
    const intensityValues=intensityAttr && (intensityAttr.value || intensityAttr);
    const classAttr=parsed.attributes.classification;
    const classValues=classAttr && (classAttr.value || classAttr);
    let minX=Infinity,minY=Infinity,minZ=Infinity,maxX=-Infinity,maxY=-Infinity,maxZ=-Infinity;
    for(let n=0;n<sampleCount;n++){
      const i=Math.min(totalPoints-1,Math.floor(n*totalPoints/sampleCount));
      const x=Number(positions[i*3]),y=Number(positions[i*3+1]),z=Number(positions[i*3+2]);
      if(!Number.isFinite(x)||!Number.isFinite(y)||!Number.isFinite(z))continue;
      minX=Math.min(minX,x);minY=Math.min(minY,y);minZ=Math.min(minZ,z);
      maxX=Math.max(maxX,x);maxY=Math.max(maxY,y);maxZ=Math.max(maxZ,z);
      exportPoints.push({
        x:x,y:y,z:z,
        intensity:intensityValues && intensityValues[i]!=null ? Number(intensityValues[i]) : null,
        classification:classValues && classValues[i]!=null ? Number(classValues[i]) : null
      });
    }
    if(!exportPoints.length)throw new Error("No finite XYZ point records could be read.");
    const center=[(minX+maxX)/2,(minY+maxY)/2,(minZ+maxZ)/2];
    const renderStride=Math.max(1,Math.ceil(totalPoints/MAX_RENDER_POINTS));
    const renderCount=Math.ceil(totalPoints/renderStride);
    const displayPositions=new Float32Array(renderCount*3);
    const colors=new Float32Array(renderCount*3);
    let rendered=0;
    const minIntensity=exportPoints.reduce((m,p)=>p.intensity==null?m:Math.min(m,p.intensity),Infinity);
    const maxIntensity=exportPoints.reduce((m,p)=>p.intensity==null?m:Math.max(m,p.intensity),-Infinity);
    for(let i=0;i<totalPoints;i+=renderStride){
      if(rendered>=renderCount)break;
      const x=Number(positions[i*3])-center[0],y=Number(positions[i*3+1])-center[1],z=Number(positions[i*3+2])-center[2];
      displayPositions[rendered*3]=x;displayPositions[rendered*3+1]=y;displayPositions[rendered*3+2]=z;
      const intensity=intensityValues && intensityValues[i]!=null ? Number(intensityValues[i]) : null;
      const ratio=intensity!=null && Number.isFinite(minIntensity) && maxIntensity>minIntensity ? Math.max(0,Math.min(1,(intensity-minIntensity)/(maxIntensity-minIntensity))) : Math.max(0,Math.min(1,(Number(positions[i*3+2])-minZ)/(maxZ-minZ||1)));
      colors[rendered*3]=0.04+0.9*ratio;
      colors[rendered*3+1]=0.42+0.22*(1-Math.abs(ratio-.5)*2);
      colors[rendered*3+2]=0.62+0.15*(1-ratio);
      rendered++;
    }
    addHeading("LAS / LAZ point-cloud viewer","Interactive XYZ preview powered by loaders.gl and Three.js. View colors emphasize intensity where it exists, otherwise height. Rendering and exports are deliberately sampled; coordinates are kept in source units, without reprojection.");
    const wrap=document.createElement("div");wrap.className="viewer-3d-wrap";
    const canvas=document.createElement("canvas");canvas.className="viewer-3d-canvas";wrap.append(canvas);stage().append(wrap);
    const renderer=new THREE.WebGLRenderer({canvas:canvas,antialias:true,alpha:false,preserveDrawingBuffer:true});
    renderer.setPixelRatio(Math.min(window.devicePixelRatio||1,1.5));renderer.setClearColor(0xf0f7f8,1);
    const scene=new THREE.Scene();scene.background=new THREE.Color(0xf0f7f8);
    const camera=new THREE.PerspectiveCamera(45,1,.01,1e12);
    const geometry=new THREE.BufferGeometry();
    geometry.setAttribute("position",new THREE.Float32BufferAttribute(displayPositions,3));
    geometry.setAttribute("color",new THREE.Float32BufferAttribute(colors.subarray(0,rendered*3),3));
    const points=new THREE.Points(geometry,new THREE.PointsMaterial({size:2.3,vertexColors:true,sizeAttenuation:false}));
    scene.add(points);
    const extent=Math.max(maxX-minX,maxY-minY,maxZ-minZ)||1;
    camera.position.set(extent*1.45,extent*1.25,extent*2.4);
    camera.near=Math.max(extent/1e7,.0001);camera.far=Math.max(extent*100,1000);camera.updateProjectionMatrix();
    const controls=new ControlsModule.OrbitControls(camera,renderer.domElement);
    controls.enableDamping=true;controls.target.set(0,0,0);
    const render=()=>{
      const w=Math.max(1,wrap.clientWidth-2),h=Math.max(240,Math.min(560,window.innerWidth<600?330:470));
      renderer.setSize(w,h,false);camera.aspect=w/h;camera.updateProjectionMatrix();renderer.render(scene,camera);
    };
    controls.addEventListener("change",()=>renderer.render(scene,camera));
    const resizeObserver=typeof ResizeObserver!=="undefined"?new ResizeObserver(render):null;if(resizeObserver)resizeObserver.observe(wrap);
    render();
    const header=parsed.header||{};
    const bbox=Array.isArray(header.boundingBox)?header.boundingBox:[[minX,minY,minZ],[maxX,maxY,maxZ]];
    metaStrip([["TOTAL POINTS",Number(totalPoints).toLocaleString()],["RENDERED",Number(rendered).toLocaleString()],["EXPORT SAMPLE",Number(exportPoints.length).toLocaleString()],["BOUNDS",bbox.map((row)=>row.map((n)=>Number(n).toPrecision(5)).join(", ")).join(" → ")]]);
    addTable(exportPoints.slice(0,10).map((p)=>[p.x,p.y,p.z,p.intensity==null?"":p.intensity,p.classification==null?"":p.classification]),["X","Y","Z","Intensity","Class"],"First sample rows. CSV/JSON/PLY exports are sampled to at most "+MAX_EXPORT_POINTS.toLocaleString()+" points.");
    if(totalPoints>rendered)addNotice("To protect browser memory, "+(totalPoints-rendered).toLocaleString()+" points were omitted from the WebGL display. The source file itself is unchanged.","warn");
    if(totalPoints>exportPoints.length)addNotice("Export actions contain a distributed sample of "+exportPoints.length.toLocaleString()+" points, not the entire dataset.","warn");
    currentPreview={type:"pointcloud",points:exportPoints,totalPoints:totalPoints,renderedPoints:rendered,bounds:bbox,version:header.version||null,pointFormat:header.pointFormatId||header.pointsFormatId||null,text:JSON.stringify({header:header,totalPoints:totalPoints,renderedPoints:rendered,exportSample:exportPoints.length},null,2)};
    $("#viewerCopy").disabled=false;
    setTargets(targetsFor(file,"pointcloud"));
    activeViewerCleanup=()=>{if(resizeObserver)resizeObserver.disconnect();controls.dispose();renderer.dispose();renderer.forceContextLoss();geometry.dispose();points.material.dispose();scene.clear();};
  }
  async function renderMesh3D(file, extension) {
    if(file.size>MAX_CONVERT_BYTES)throw new Error("3D mesh preview is limited to 100 MB in the browser.");
    const isCad=[".step",".stp",".iges",".igs",".brep",".brp"].includes(extension);
    const [THREE,ControlsModule,LoaderModule]=await Promise.all([
      importModule(MODULES.three),
      importModule(MODULES.orbitControls),
      isCad ? Promise.resolve(null) : importModule(extension===".stl"?MODULES.stlLoader:extension===".ply"?MODULES.plyLoader:extension===".vtk"?MODULES.vtkLoader:extension===".3mf"?MODULES.threeMFLoader:extension===".dae"?MODULES.colladaLoader:extension===".3ds"?MODULES.tdsLoader:extension===".wrl"?MODULES.vrmlLoader:MODULES.objLoader)
    ]);
    const controlsClass=ControlsModule.OrbitControls;
    const loader=extension===".stl"?new LoaderModule.STLLoader():extension===".ply"?new LoaderModule.PLYLoader():extension===".vtk"?new LoaderModule.VTKLoader():extension===".3mf"?new LoaderModule.ThreeMFLoader():extension===".dae"?new LoaderModule.ColladaLoader():extension===".3ds"?new LoaderModule.TDSLoader():extension===".wrl"?new LoaderModule.VRMLLoader():new LoaderModule.OBJLoader();
    addHeading("Interactive 3D model viewer",isCad?"OpenCascade WebAssembly triangulation for STEP/IGES/BREP (millimetre output). The tessellated preview is not an authoritative CAD model; features, constraints, PMI and exact surfaces are not preserved in mesh exports.":"Drag to orbit, scroll or pinch to zoom. This is a geometry preview; engineering dimensions and topology should be checked in a dedicated CAD/mesh tool.");
    const wrap=document.createElement("div");wrap.className="viewer-3d-wrap";
    const canvas=document.createElement("canvas");canvas.className="viewer-3d-canvas";wrap.append(canvas);stage().append(wrap);
    const renderer=new THREE.WebGLRenderer({canvas:canvas,antialias:true,alpha:false,preserveDrawingBuffer:true});
    renderer.setPixelRatio(Math.min(window.devicePixelRatio||1,1.5));renderer.setClearColor(0xf0f7f8,1);
    const scene=new THREE.Scene();scene.background=new THREE.Color(0xf0f7f8);
    const camera=new THREE.PerspectiveCamera(45,1,0.01,100000);
    scene.add(new THREE.HemisphereLight(0xffffff,0x9bb5c1,2));
    const keyLight=new THREE.DirectionalLight(0xffffff,2.2);keyLight.position.set(4,6,8);scene.add(keyLight);
    const fillLight=new THREE.DirectionalLight(0x82bfd0,1.2);fillLight.position.set(-5,-2,-4);scene.add(fillLight);
    let object;
    if(isCad) {
      await loadScript(LIB.occtJs,()=>typeof window.occtimportjs==="function");
      const occt=await window.occtimportjs({locateFile:(path)=>path.endsWith(".wasm")?MODULES.occtWasm:path});
      const bytes=new Uint8Array(await file.arrayBuffer());
      const options={linearUnit:"millimeter",linearDeflectionType:"bounding_box_ratio",linearDeflection:0.001,angularDeflection:0.5};
      let imported;
      if(extension===".step"||extension===".stp")imported=occt.ReadStepFile(bytes,options);
      else if(extension===".iges"||extension===".igs")imported=occt.ReadIgesFile(bytes,options);
      else imported=occt.ReadBrepFile(bytes,options);
      if(!imported || !imported.success || !Array.isArray(imported.meshes) || !imported.meshes.length)throw new Error("OpenCascade could not triangulate this CAD file. Check source validity, units and supported entities.");
      object=new THREE.Group();
      imported.meshes.forEach((source)=>{
        const attr=source.attributes||{},position=attr.position&&attr.position.array,normal=attr.normal&&attr.normal.array,index=source.index&&source.index.array;
        if(!position || !position.length)return;
        const geometry=new THREE.BufferGeometry();
        geometry.setAttribute("position",new THREE.Float32BufferAttribute(position,3));
        if(normal&&normal.length)geometry.setAttribute("normal",new THREE.Float32BufferAttribute(normal,3));else geometry.computeVertexNormals();
        if(index&&index.length)geometry.setIndex(index);
        const c=source.color;
        const color=Array.isArray(c)&&c.length>=3?new THREE.Color(Number(c[0]),Number(c[1]),Number(c[2])):new THREE.Color(0x238ca5);
        object.add(new THREE.Mesh(geometry,new THREE.MeshStandardMaterial({color:color,metalness:.1,roughness:.5,side:THREE.DoubleSide})));
      });
      if(!object.children.length)throw new Error("CAD import returned no renderable mesh surfaces.");
    } else if([".obj",".dae",".wrl"].includes(extension)) {
      const parsed=loader.parse(await file.text(),extension===".dae"?"":undefined);
      object=parsed.scene||parsed;
    } else if([".3mf",".3ds"].includes(extension)) {
      const parsed=loader.parse(await file.arrayBuffer());
      object=parsed.scene||parsed;
    } else {
      let sourceBuffer=await file.arrayBuffer();
      if(extension===".vtk" && sourceBuffer.byteLength<256) {
        const padded=new Uint8Array(256);padded.fill(32);padded.set(new Uint8Array(sourceBuffer),0);sourceBuffer=padded.buffer;
      }
      const geometry=loader.parse(sourceBuffer);
      if(!geometry.attributes.normal)geometry.computeVertexNormals();
      const hasColor=!!geometry.attributes.color;
      const material=new THREE.MeshStandardMaterial({color:hasColor?0xffffff:0x238ca5,vertexColors:hasColor,metalness:.13,roughness:.48,side:THREE.DoubleSide});
      object=new THREE.Mesh(geometry,material);
    }
    object.traverse((child)=>{
      if(child.isMesh){
        if(child.geometry && !child.geometry.attributes.normal)child.geometry.computeVertexNormals();
        if(extension===".obj")child.material=new THREE.MeshStandardMaterial({color:0x238ca5,metalness:.12,roughness:.5,side:THREE.DoubleSide});
      }
    });
    const bounds=new THREE.Box3().setFromObject(object),size=bounds.getSize(new THREE.Vector3()),center=bounds.getCenter(new THREE.Vector3());
    object.position.sub(center);scene.add(object);
    const maxEdge=Math.max(size.x,size.y,size.z)||1;
    camera.near=Math.max(maxEdge/10000,.0001);camera.far=Math.max(maxEdge*100,100);camera.position.set(maxEdge*1.6,maxEdge*1.25,maxEdge*2.2);camera.updateProjectionMatrix();
    const controls=new controlsClass(camera,renderer.domElement);controls.enableDamping=true;controls.target.set(0,0,0);
    const render=()=>{const w=Math.max(1,wrap.clientWidth-2),h=Math.max(240,Math.min(560,window.innerWidth<600?330:470));renderer.setSize(w,h,false);camera.aspect=w/h;camera.updateProjectionMatrix();renderer.render(scene,camera);};
    controls.addEventListener("change",()=>renderer.render(scene,camera));
    const resizeObserver=typeof ResizeObserver!=="undefined"?new ResizeObserver(render):null;if(resizeObserver)resizeObserver.observe(wrap);
    render();
    metaStrip([["MODEL TYPE",extension.toUpperCase()],["BOUNDING SIZE",[size.x,size.y,size.z].map((n)=>Number(n.toPrecision(5))).join(" × ")],["VIEWER",isCad?"OpenCascade WASM":"WebGL · orbit controls"]]);
    currentPreview={type:"mesh3d",object:object,THREE:THREE};
    $("#viewerCopy").disabled=false;
    activeViewerCleanup=()=>{if(resizeObserver)resizeObserver.disconnect();controls.dispose();renderer.dispose();renderer.forceContextLoss();scene.traverse((o)=>{if(o.geometry)o.geometry.dispose();if(Array.isArray(o.material))o.material.forEach((m)=>m.dispose());else if(o.material)o.material.dispose();});};
  }
  async function renderModel(file) {
    if(file.size>MAX_CONVERT_BYTES)throw new Error("GLB/glTF viewing is capped at 100 MB in this browser. Use a dedicated 3D application for larger models.");
    await loadScript(LIB.modelViewer,()=>!!customElements.get("model-viewer"),true);
    await customElements.whenDefined("model-viewer");
    addHeading("3D model viewer","GLB is the most portable single-file input. External buffers referenced by a .gltf file may need to be selected alongside the model.");
    const url=newObjectUrl(file),model=document.createElement("model-viewer");
    model.setAttribute("src",url);model.setAttribute("camera-controls","");model.setAttribute("auto-rotate","");model.setAttribute("shadow-intensity","1");
    model.style.width="100%";model.style.height="520px";model.style.background="linear-gradient(135deg,#e3eef4,#f4f6f0)";model.style.borderRadius="18px";
    stage().append(model);
    currentPreview={type:"model",url:url};
  }
  async function renderSQLite(file) {
    if(file.size>MAX_CONVERT_BYTES)throw new Error("SQLite preview is limited to 100 MB in the browser.");
    await loadScript(LIB.sqlJs,()=>typeof window.initSqlJs==="function");
    const SQL=await window.initSqlJs({mainScriptUrlOrBlob:LIB.sqlJs,locateFile:(name)=>!name||name.endsWith(".wasm")?MODULES.sqlWasm:name});
    const db=new SQL.Database(new Uint8Array(await file.arrayBuffer()));
    const tables=db.exec("SELECT name, type, sql FROM sqlite_master WHERE type IN ('table','view') AND name NOT LIKE 'sqlite_%' ORDER BY type, name")[0];
    const items=tables?tables.values.map((r)=>({name:String(r[0]),type:String(r[1]),sql:String(r[2]||"")})):[];
    addHeading("SQLite database & query viewer","The database is opened read-only in memory from the original bytes. Queries are restricted to a single read-only SELECT statement; the original database file is never modified.");
    metaStrip([["OBJECTS",String(items.length)],["DATABASE SIZE",formatBytes(file.size)],["QUERY MODE","SELECT only"]]);
    if(items.length)addTable(items.map((item)=>[item.name,item.type,item.sql]),["Object","Type","Definition"],"Tables and views detected in this database.");
    const area=document.createElement("textarea");area.className="viewer-sql-input";area.id="viewerSqlQuery";area.rows=4;area.spellcheck=false;
    const defaultTable=items.find((item)=>item.type==="table");
    area.value=defaultTable?'SELECT * FROM "'+defaultTable.name.replace(/"/g,'""')+'" LIMIT 250;':"SELECT name, type FROM sqlite_master LIMIT 250;";
    area.setAttribute("aria-label","Read-only SQLite query");
    const run=document.createElement("button");run.type="button";run.className="btn primary small";run.textContent="Run read-only query";
    const queryStatus=document.createElement("div");queryStatus.className="viewer-query-status";queryStatus.setAttribute("role","status");
    const out=document.createElement("div");out.className="viewer-query-output";
    const wrap=document.createElement("div");wrap.className="viewer-query-box";
    const label=document.createElement("label");label.htmlFor="viewerSqlQuery";label.textContent="SQL query (SELECT only · Ctrl/⌘ + Enter to run)";
    wrap.append(label,area,run,queryStatus,out);stage().append(wrap);
    const queryState={rows:[],fields:[],sql:area.value};
    const execute=()=>{
      const query=area.value.trim().replace(/;+\s*$/,"");
      if(!/^SELECT\b/i.test(query)||query.includes(";")) {
        queryStatus.textContent="Only one read-only SELECT query is allowed. WITH, mutating statements and multiple statements are rejected.";
        queryStatus.className="viewer-query-status error";return;
      }
      try {
        const result=db.exec("SELECT * FROM ("+query+") LIMIT "+MAX_TABLE_ROWS);
        const first=result[0];
        queryState.fields=first?first.columns:[];
        queryState.rows=first?first.values.slice(0,MAX_TABLE_ROWS).map((values)=>Object.fromEntries(queryState.fields.map((field,i)=>[field,values[i]]))):[];
        queryState.sql=query;
        out.replaceChildren();
        if(first)addTable(queryState.rows.map((row)=>queryState.fields.map((field)=>row[field])),queryState.fields,"At most "+MAX_TABLE_ROWS+" rows are shown, to protect browser memory. Add ORDER BY / LIMIT in your query as required.",out);
        else {const note=document.createElement("p");note.className="viewer-caption";note.textContent="The statement returned no row set.";out.append(note);}
        queryStatus.textContent="Query completed: up to "+queryState.rows.length+" row(s), "+queryState.fields.length+" column(s).";
        queryStatus.className="viewer-query-status success";
        currentPreview={type:"sqlite",db:db,rows:queryState.rows,headers:queryState.fields,sql:queryState.sql,tables:items};
        setTargets(targetsFor(file,"sqlite"));
        $("#viewerCopy").disabled=!queryState.rows.length;
      } catch(err) {queryStatus.textContent="SQLite error: "+err.message;queryStatus.className="viewer-query-status error";}
    };
    run.addEventListener("click",execute);
    area.addEventListener("keydown",(e)=>{if(e.key==="Enter"&&(e.ctrlKey||e.metaKey)){e.preventDefault();execute();}});
    currentPreview={type:"sqlite",db:db,rows:[],headers:[],sql:area.value,tables:items};
    setTargets(targetsFor(file,"sqlite"));
    if(items.length)execute();
    $("#viewerCopy").disabled=true;
    activeViewerCleanup=()=>{try{db.close();}catch(_){}};
  }
  async function renderShapefileComponent(file, extension) {
    if(file.size>MAX_CONVERT_BYTES)throw new Error("Shapefile component inspection is limited to 100 MB in the browser.");
    await loadScript(LIB.shpJs,()=>typeof window.shp==="function");
    const bytes=new Uint8Array(await file.arrayBuffer());
    if(extension===".dbf") {
      const records=window.shp.parseDbf(bytes);
      if(!Array.isArray(records))throw new Error("DBF attribute table could not be decoded.");
      const fields=Array.from(new Set(records.flatMap((record)=>Object.keys(record||{}))));
      const rows=records.slice(0,MAX_TABLE_ROWS).map((record)=>fields.map((field)=>record[field]));
      addHeading("dBASE / Shapefile attribute table","Reads the DBF sidecar attributes directly. It cannot reconstruct geometries without the matching .shp component.");
      metaStrip([["RECORDS",String(records.length)],["FIELDS",String(fields.length)],["PREVIEW",String(rows.length)]]);
      addTable(rows,fields,"DBF attributes. Pair this file with its same-stem .shp, .shx, .prj and optional .cpg files for the complete layer.");
      currentPreview={type:"table",rows:records.slice(0,MAX_TABLE_ROWS),headers:fields,text:JSON.stringify(records.slice(0,MAX_TABLE_ROWS),null,2)};
      $("#viewerCopy").disabled=false;
      setTargets(targetsFor(file,"table"));
      return;
    }
    if(extension===".shp") {
      const geometries=window.shp.parseShp(bytes);
      if(!Array.isArray(geometries))throw new Error("The SHP geometry stream could not be decoded.");
      const data=window.shp.combine([geometries]);
      data.features=data.features.map((feature,index)=>Object.assign({},feature,{id:index+1,properties:{}}));
      if(!data.features.length)throw new Error("The SHP file did not contain renderable features.");
      addHeading("Shapefile geometry viewer","The .shp geometry stream can be inspected on its own, but attributes and coordinate-reference information live in sibling files. Select the complete set as a ZIP to retain attributes and projection data.");
      await renderGeoJSON(new File([JSON.stringify(data)],file.name.replace(/\.shp$/i,"")+".geojson",{type:"application/geo+json"}));
      currentPreview={type:"geojson",value:data,text:JSON.stringify(data,null,2)};
      setTargets([{value:"shape-geojson",label:"Export geometry → GeoJSON"},{value:"report-json",label:"Export file report → JSON"},{value:"zip",label:"Create ZIP archive"}]);
      addNotice("Geometry decoded without DBF attributes or PRJ reprojection. For a complete GIS layer, load a ZIP containing matching .shp/.shx/.dbf and optional .prj/.cpg files.","warn");
    }
  }
  function hideScienceSelect() {
    const select=$("#viewerVariable"),label=$("#viewerVariableLabel");
    if(select){select.classList.add("hidden");select.replaceChildren();}
    if(label)label.classList.add("hidden");
  }
  const SPICE_TEXT_EXT=[".tf",".ti",".tls",".tsc",".tm",".fk",".ik",".lsk",".sclk",".tpc",".pck"];
  /* ---------- Readers in readers/*.js: CDF, GRIB, HDF4, JPEG 2000, tile-compressed FITS, PDS4 ---------- */
  let companionFiles = [];
  const READER_INFO = {
    fz: ["Compressed FITS image", "Tile-compressed FITS (RICE, GZIP, PLIO, HCOMPRESS) is decompressed here, with quantization and dithering undone, so the values match fpack/funpack and astropy."],
    pds4: ["PDS4 product", "The XML label describes the data file(s). Arrays and tables are read from the data file with scaling and special constants applied."],
    hdf4: ["HDF4 / HDF-EOS2 file", "Scientific datasets are read with their dimension names, scales, fill values and calibration (scale and offset) applied."],
    grib: ["GRIB weather and climate data", "Each GRIB message is one field. Values are unpacked (simple, complex, PNG, JPEG 2000, CCSDS) and missing points are left empty."],
    cdf: ["NASA CDF file", "Variables are read with their DEPEND_ coordinates, fill values and epoch times (EPOCH, EPOCH16, TT2000) as dates."],
    jp2: ["JPEG 2000 image", "Each band is decoded at full bit depth. GeoJP2 and GMLJP2 georeferencing gives map coordinates."]
  };
  function readerContext(file) {
    return {
      fflate: async () => { await loadScript(LIB.fflate, () => !!window.fflate); return window.fflate; },
      importModule: (url) => importModule(url),
      loadScript: (url, test) => loadScript(url, test),
      findFile: async (name) => {
        const want = String(name || "").toLowerCase().split(/[\\/]/).pop();
        const pool = companionFiles.concat([file]);
        return pool.find((f) => f.name.toLowerCase() === want) || null;
      }
    };
  }
  /* Several files chosen together (a PDS4 label with its data files): open the label, keep the rest at hand. */
  function primaryOf(files) {
    companionFiles = files.slice();
    if (files.length < 2) return files[0] || null;
    return files.find((f) => /\.(xml|lblx)$/i.test(f.name)) || files.find((f) => /\.(lbl|hdr)$/i.test(f.name)) || files[0];
  }
  function safeSniff(reader, head) { try { return !!reader.sniff(head); } catch (_) { return false; } }
  async function pickSpaceReader(file, ext) {
    const R = window.SpaceReaders;
    if (!R || file.isRangeSource) return null;
    const name = file.name.toLowerCase(), head = await readHead(file, 4096);
    const extHit = (k) => R[k] && R[k].extensions.some((e) => name.endsWith(e));
    if (R.fz && (extHit("fz") || safeSniff(R.fz, head))) return "fz";
    if (R.pds4 && [".xml", ".lblx"].includes(ext) && safeSniff(R.pds4, head)) return "pds4";
    if (R.hdf4 && safeSniff(R.hdf4, head)) return "hdf4";
    if (R.cdf && safeSniff(R.cdf, head)) return "cdf";
    if (R.jp2 && safeSniff(R.jp2, head)) return "jp2";
    if (R.grib && (extHit("grib") || String.fromCharCode(head[0], head[1], head[2], head[3]) === "GRIB") && safeSniff(R.grib, head)) return "grib";
    return null;
  }
  function renderMissingCompanions(file, names) {
    addHeading("PDS4 label: data file needed", "This label describes data stored in a separate file. Add it and the label will be read again.");
    addTable(names.map((n) => [n]), ["Data file the label points to"], "");
    const wrap = document.createElement("div"); wrap.className = "viewer-actions";
    const input = document.createElement("input"); input.type = "file"; input.multiple = true; input.className = "viewer-file-input"; input.setAttribute("aria-label", "Choose the data file named in the label");
    const button = document.createElement("button"); button.type = "button"; button.className = "btn primary"; button.textContent = names.length > 1 ? "Add the data files" : "Add " + names[0];
    button.addEventListener("click", () => input.click());
    input.addEventListener("change", () => { const added = Array.from(input.files || []); if (!added.length) return; companionFiles = companionFiles.concat(added); renderFile(file).catch((err) => status(err.message, "error")); });
    wrap.append(button, input); stage().append(wrap);
    addNotice("Tip: you can also select or drop the label and its data files together.", "");
    currentPreview = { type: "pds4-label", text: "" };
    status("Add " + names.join(", ") + " to read this PDS4 product.", "");
  }
  async function renderSpaceReader(file, ext) {
    const key = await pickSpaceReader(file, ext);
    if (!key) return false;
    let sci;
    try { sci = await window.SpaceReaders[key].read(file, readerContext(file)); }
    catch (err) {
      const message = String((err && err.message) || err);
      if (key === "pds4" && message.startsWith("PDS4_DATA_MISSING:")) { renderMissingCompanions(file, message.slice(18).split("|").filter(Boolean)); return true; }
      throw err;
    }
    const info = READER_INFO[key];
    addHeading(info[0] + " · " + (sci.format || key.toUpperCase()), info[1]);
    const items = sci.items || [];
    metaStrip([["FORMAT", sci.format || key.toUpperCase()], ["ARRAYS", String(items.filter((i) => i.kind === "dataset" && !i.isCoordinate).length)], ["TABLES", String(items.filter((i) => i.kind === "table").length)], ["SIZE", formatBytes(file.size)]]);
    attachScience(sci);
    renderScienceSummary(sci, "What you can convert");
    if (sci.warnings && sci.warnings.length) sci.warnings.slice(0, 8).forEach((w) => addNotice(String(w), "warn"));
    if (sci.headerText) addPre(String(sci.headerText).slice(0, 60000) + (sci.headerText.length > 60000 ? "\n… (export Headers → TXT for the rest)" : ""), "HEADERS AND LABELS");
    currentPreview = { type: key, text: sci.headerText || "" };
    $("#viewerCopy").disabled = !sci.headerText;
    return true;
  }

  async function renderSpecialScience(file,ext) {
    let sci=null,title="",note="";
    if([".img",".lbl",".qub",".imq"].includes(ext) || [".vic",".vicar"].includes(ext) || ext===".cub" || [".dat",".raw"].includes(ext)) {
      sci=await isisScience(file) || await vicarScience(file) || await pds3Science(file);
      if(sci) { title=sci.format+" product"; note="Label read from the file. Pick an image on the left to export it as PNG, CSV, Excel or JSON. Label values for scaling and missing data are applied."; }
    }
    if(!sci && ext===".ict" && file.size<=MAX_TEXT_BYTES) { sci=icarttScience(await file.text(),file); title="ICARTT measurements"; note="Header lines are kept as metadata; missing-value flags become empty cells."; }
    if(!sci && SPICE_TEXT_EXT.includes(ext) && file.size<=MAX_TEXT_BYTES) {
      const text=await file.text(); sci=spiceTextScience(text,file);
      if(sci) { addHeading("SPICE text kernel","Variables from the \\begindata sections. Export them as CSV, Excel or JSON. Use the NAIF SPICE toolkit to load the kernel for real geometry work."); addPre(text,"KERNEL TEXT"); currentPreview={type:"spice",text:text}; renderScienceSummary(sci); attachScience(sci); return true; }
    }
    if(!sci && [".pkt",".tlm",".bin",".raw",".dat",".ccsds"].includes(ext)) { sci=await ccsdsScience(file); title="CCSDS space packets"; note="Primary headers of every packet: APID, sequence count and length. The packet data field is shown as hex (first 64 bytes); decoding it needs the mission's packet definitions."; }
    if(!sci) return false;
    addHeading(title,note);
    metaStrip([["FORMAT",sci.format],["CONTENTS",String(sci.items.length)],["SIZE",formatBytes(file.size)]]);
    renderScienceSummary(sci);
    if(sci.headerText) addPre(sci.headerText.slice(0,200000),"LABEL / HEADER");
    attachScience(sci);
    currentPreview={type:sci.format.split(" ")[0].toLowerCase(),text:sci.headerText||window.SpaceConvert.toJSON(sci.metadata)};
    return true;
  }
  async function renderFile(file) {
    if(!file) return;
    clearStage();activeFile=file;activeFormatRecord=null;
    activeFormatRecord=await findFormatRecord(file);
    noteFile(file,activeFormatRecord ? activeFormatRecord.name : "Detecting format…");
    setTargets([{value:"report-json",label:"Export file report → JSON"},{value:"zip",label:"Create ZIP archive"}]);
    $("#viewerSheet").classList.add("hidden");$("#viewerSheet").replaceChildren();hideScienceSelect();
    status(file.isRangeSource ? "Preparing a byte-range preview from the remote source. The full file is not downloaded." : "Reading "+file.name+" locally. No upload is performed.");
    const ext=extOf(file);
    try {
      let kind="binary";
      if(ext===".pdf" || file.type==="application/pdf") {
        kind="pdf";setTargets(targetsFor(file,kind));await renderPdf(file);
      } else if(await renderSpaceReader(file,ext)) {
        kind=currentPreview.type||"science";
      } else if([".png",".jpg",".jpeg",".webp",".gif",".bmp",".avif",".svg",".ico"].includes(ext) || (file.type&&file.type.startsWith("image/")&&![".jp2",".jpeg2000"].includes(ext))) {
        kind="image";setTargets(targetsFor(file,kind));await renderImage(file,kind);
      } else if([".tif",".tiff",".cog",".geotiff"].includes(ext)) {
        kind="tiff";setTargets(targetsFor(file,kind));await renderGeoTiff(file);
      } else if(ext===".mat" && await isHDF5File(file)) {
        kind="hdf5";setTargets([{value:"report-json",label:"Export file report → JSON"},{value:"zip",label:"Create ZIP archive"}]);await renderHDF5(file);
      } else if(ext===".mat") {
        kind="mat";await renderMatHeader(file);
      } else if([".fits",".fit",".fts"].includes(ext) || ([".evt",".lc",".pha",".arf",".rmf",".rsp",".bdf",".bc",".fits.fz",".fz"].includes(ext) && await hasFitsPrimarySignature(file))) {
        kind="fits";await renderFits(file);
        setTargets(currentPreview.canvas || (currentPreview.fitsRows && currentPreview.fitsRows.length) ? targetsFor(file,"fits") : [{value:"report-json",label:"Export file report → JSON"},{value:"zip",label:"Create ZIP archive"}]);
      } else if([".nc",".nc3",".netcdf"].includes(ext)) {
        if(await isHDF5File(file)){kind="hdf5";setTargets(targetsFor(file,kind));await renderHDF5(file);}
        else {kind="netcdf";setTargets(targetsFor(file,kind));await renderNetCDF(file);}
      } else if([".h5",".hdf5",".nc4",".he5"].includes(ext) || (ext===".hdf" && await isHDF5File(file))) {
        kind="hdf5";setTargets(targetsFor(file,kind));await renderHDF5(file);
      } else if(ext===".parquet") {
        kind="parquet";setTargets(targetsFor(file,kind));await renderParquet(file);
      } else if([".arrow",".feather",".arrows"].includes(ext)) {
        kind="arrow";setTargets(targetsFor(file,kind));await renderArrow(file);
      } else if([".sqlite",".sqlite3",".db"].includes(ext)) {
        kind="sqlite";await renderSQLite(file);
      } else if([".csv",".tsv",".tab"].includes(ext)) {
        kind="table";setTargets(targetsFor(file,kind));await renderCsv(file,ext===".tsv"||ext===".tab"?"\t":"");
      } else if([".xlsx",".xlsm",".xlsb",".xls",".ods"].includes(ext)) {
        kind="workbook";setTargets(targetsFor(file,kind));await renderWorkbook(file);
      } else if(ext===".shp") {
        kind="geojson";setTargets([{value:"report-json",label:"Export file report → JSON"},{value:"zip",label:"Create ZIP archive"}]);await renderShapefileComponent(file,ext);
      } else if(ext===".dbf") {
        kind="table";await renderShapefileComponent(file,ext);
      } else if(ext===".geojson") {
        kind="geojson";setTargets(targetsFor(file,kind));await renderGeoJSON(file);
      } else if([".jsonl",".ndjson"].includes(ext)) {
        kind="jsonl";setTargets(targetsFor(file,kind));await renderJsonLines(file);
      } else if(ext===".json") {
        kind="json";setTargets(targetsFor(file,kind));await renderJson(file);
      } else if([".yaml",".yml"].includes(ext)) {
        kind="yaml";setTargets(targetsFor(file,kind));await renderYaml(file);
      } else if([".kml",".gpx"].includes(ext)) {
        kind="geojson";setTargets(targetsFor(file,kind));await renderKmlOrGpx(file);
      } else if([".xml",".gml",".lbl.xml",".votable.xml",".votable",".vot",".pvl"].includes(ext)) {
        kind="xml";setTargets(targetsFor(file,kind));await renderXml(file);
        try { const doc=new DOMParser().parseFromString(currentPreview.text||"","application/xml"); if(doc.documentElement && /VOTABLE/i.test(doc.documentElement.localName||"")) { const sci=votableScience(doc,file); if(sci){attachScience(sci);renderScienceSummary(sci,{title:"VOTable tables",note:"Tables in this VOTable. Pick one on the left to export it."});} } } catch(_) {}
      } else if(ext===".tar" || ext===".tar.gz" || /\.tgz$/i.test(file.name)) {
        kind="tar";await renderTarFile(file);
      } else if([".zip",".kmz",".zarr.zip"].includes(ext) || ext===".gz" || ext===".bz2" || /\.gz$/i.test(file.name)) {
        kind=ext===".gz"?"gzip":"zip";await renderArchive(file);
      } else if([".mp3",".wav",".ogg",".flac",".m4a",".aac"].includes(ext) || (file.type&&file.type.startsWith("audio/"))) {
        kind="audio";addHeading("Audio player","Playback depends on the codecs supported by this browser.");
        const audio=document.createElement("audio");audio.controls=true;audio.src=newObjectUrl(file);audio.className="viewer-media";stage().append(audio);currentPreview={type:"audio"};
        metaStrip([["FILE",file.name],["SIZE",formatBytes(file.size)],["PLAYBACK","Native browser audio"]]);setTargets([{value:"report-json",label:"Export file report → JSON"},{value:"zip",label:"Create ZIP archive"}]);
      } else if([".mp4",".mov",".webm",".mkv",".avi",".m4v"].includes(ext) || (file.type&&file.type.startsWith("video/"))) {
        kind="video";addHeading("Video player","Only codecs supported by this browser can play. The file is not transcoded in-place.");
        const video=document.createElement("video");video.controls=true;video.preload="metadata";video.src=newObjectUrl(file);video.className="viewer-media";stage().append(video);currentPreview={type:"video"};
        metaStrip([["FILE",file.name],["SIZE",formatBytes(file.size)],["PLAYBACK","Native browser video"]]);setTargets([{value:"report-json",label:"Export file report → JSON"},{value:"zip",label:"Create ZIP archive"}]);
      } else if([".las",".laz"].includes(ext)) {
        kind="pointcloud";await renderPointCloud(file,ext);
      } else if([".stl",".obj",".ply",".vtk",".3mf",".dae",".3ds",".wrl"].includes(ext)) {
        kind="mesh3d";setTargets(targetsFor(file,kind));await renderMesh3D(file,ext);
      } else if([".glb",".gltf"].includes(ext)) {
        kind="model";await renderModel(file);setTargets([{value:"report-json",label:"Export file report → JSON"},{value:"zip",label:"Create ZIP archive"}]);
      } else if(await renderSpecialScience(file,ext)) {
        kind=currentPreview.type||"science";
      } else if(supportedTextExt(ext)) {
        kind="text";const text=await file.slice(0,MAX_TEXT_BYTES).text();
        addHeading("Text / source viewer","Shown as text, never executed as HTML or script.");
        addPre(text,"TEXT SOURCE"+(file.size>MAX_TEXT_BYTES?" · FIRST 32 MB ONLY":""));
        if(file.size>MAX_TEXT_BYTES)addNotice("Text preview truncated at 32 MB. Large scientific text products are better inspected with a local streaming tool.","warn");
        currentPreview={type:"text",text:text};$("#viewerCopy").disabled=false;
        setTargets([{value:"text",label:"Save as UTF-8 text"},{value:"report-json",label:"Export file report → JSON"},{value:"zip",label:"Create ZIP archive"}]);
      } else {
        kind="binary";addHeading("Binary / scientific-format viewer","No generic parser can safely interpret every mission-specific binary layout. This view shows the signature and a byte-level window; the format atlas links the official reader / validator.");
        const bytes=await readHead(file,512);
        const readable=likelyText(bytes);
        metaStrip([["EXTENSION",extLabel(file)],["SIZE",formatBytes(file.size)],["VIEWER","Signature + hex"]]);
        renderBinary(bytes,file.name);
        if(readable) addNotice("These initial bytes appear text-like. Use the format-specific documentation to interpret records and units.");
        addNotice("Scientific binary families such as CDF, HDF5, GRIB, PDS, CCSDS telemetry and SPICE kernels need specialist parsers for full fidelity.","warn");
        currentPreview={type:"binary",bytes:bytes};
        setTargets([{value:"report-json",label:"Export file report → JSON"},{value:"zip",label:"Create ZIP archive"}]);
      }
      if(activeScience) {
        refreshScienceUI();
        if(!currentPreview.canvas) { try { await renderSciencePreview(selectedScienceItem()); } catch(err) { addNotice("Preview image could not be drawn: "+err.message,"warn"); } }
      }
      renderRegistryContext(activeFormatRecord);
      noteFile(file,(currentPreview.type||kind).toUpperCase()+" VIEW"+(activeFormatRecord ? " · "+activeFormatRecord.name : ""));
      if(currentPreview.text || (currentPreview.rows && currentPreview.rows.length)) $("#viewerCopy").disabled=false;
      if(currentPreview.type!=="pds4-label") status("Loaded "+file.name+". Preview and conversions run in this browser tab.","success");
    } catch(err) {
      addHeading("Viewer could not fully decode this file","The file remains local; try the matching official reader from the Format Atlas.");
      const bytes=await readHead(file,256).catch(()=>new Uint8Array());
      renderBinary(bytes,file.name);
      addNotice((err && err.message) || String(err),"warn");
      currentPreview={type:"binary",bytes:bytes};
      renderRegistryContext(activeFormatRecord);
      noteFile(file,"BASIC BYTE VIEW"+(activeFormatRecord ? " · "+activeFormatRecord.name : ""));
      setTargets([{value:"report-json",label:"Export file report → JSON"},{value:"zip",label:"Create ZIP archive"}]);
      if(activeScience) refreshScienceUI(); else hideScienceSelect();
      status("Specialized reader unavailable; showing a safe byte preview instead.","error");
    }
  }
  async function parseTableFile(file) {
    if(file.size>MAX_CONVERT_BYTES) throw new Error("Conversion is limited to 100 MB in this browser. Use a local streaming tool for large files.");
    await loadScript(LIB.papa,()=>!!window.Papa);
    return new Promise((resolve,reject)=>{
      window.Papa.parse(file,{header:true,skipEmptyLines:true,worker:true,complete:(r)=>{
        if(r.errors&&r.errors.length>20) reject(new Error("Too many CSV parsing errors. Inspect delimiters, quoting and line endings first."));
        else resolve({rows:r.data,fields:r.meta.fields||[],delimiter:r.meta.delimiter||","});
      },error:reject});
    });
  }
  async function parseFileValue(file) {
    const ext=extOf(file);
    if(file.size>MAX_CONVERT_BYTES) throw new Error("Conversion exceeds the 100 MB browser safety limit.");
    if([".jsonl",".ndjson"].includes(ext)) {
      const parsed=await parseJsonLinesFile(file,MAX_NDJSON_ROWS);
      if(parsed.errors.length)throw new Error("JSON Lines contains malformed records; fix errors before conversion. First error: "+parsed.errors[0]);
      if(parsed.truncated)throw new Error("JSON Lines export exceeds the "+MAX_NDJSON_ROWS+"-record browser limit. Use a streaming CLI tool instead of silently exporting a partial dataset.");
      return parsed;
    }
    if([".json",".geojson"].includes(ext)) return JSON.parse(await file.text());
    if([".yaml",".yml"].includes(ext)) {
      await loadScript(LIB.yaml,()=>!!window.jsyaml);
      return window.jsyaml.load(await file.text(),{json:true});
    }
    if([".csv",".tsv",".tab"].includes(ext)) return parseTableFile(file);
    if(ext===".dbf") { await loadScript(LIB.shpJs,()=>typeof window.shp==="function"); return window.shp.parseDbf(new Uint8Array(await file.arrayBuffer())); }
    if(ext===".parquet") return parseParquetFile(file);
    if([".arrow",".feather",".arrows"].includes(ext)) return parseArrowFile(file);
    if([".xml",".gml",".kml",".gpx",".pvl"].includes(ext)) return xmlToObject(new DOMParser().parseFromString(await file.text(),"application/xml").documentElement);
    if([".xlsx",".xlsm",".xlsb",".xls",".ods"].includes(ext)) {
      await loadScript(LIB.sheet,()=>!!window.XLSX);
      const wb=window.XLSX.read(await file.arrayBuffer(),{type:"array",cellDates:true});
      const sheet=$("#viewerSheet").value||wb.SheetNames[0];
      return window.XLSX.utils.sheet_to_json(wb.Sheets[sheet],{raw:false,defval:""});
    }
    throw new Error("This format has no safe generic structured-data converter.");
  }
  function xmlToObject(node) {
    if(!node) return null;
    const obj={};
    if(node.attributes) Array.from(node.attributes).forEach((a)=>{obj["@"+a.name]=a.value;});
    const elements=Array.from(node.children||[]);
    if(!elements.length) return Object.keys(obj).length ? Object.assign(obj,{"#text":node.textContent.trim()}) : node.textContent.trim();
    elements.forEach((child)=>{
      const value=xmlToObject(child);
      if(Object.prototype.hasOwnProperty.call(obj,child.nodeName)) {
        if(!Array.isArray(obj[child.nodeName])) obj[child.nodeName]=[obj[child.nodeName]];
        obj[child.nodeName].push(value);
      } else obj[child.nodeName]=value;
    });
    const ownText=Array.from(node.childNodes||[]).filter((n)=>n.nodeType===Node.TEXT_NODE).map((n)=>n.textContent.trim()).join("").trim();
    if(ownText) obj["#text"]=ownText;
    return obj;
  }
  function objectToXml(value, tag) {
    const validTag=String(tag||"item").replace(/[^a-zA-Z0-9_.-]/g,"_").replace(/^[^a-zA-Z_]+/,"item")||"item";
    const xmlEsc=(v)=>safeText(v).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;").replace(/'/g,"&apos;");
    if(value===null || value===undefined) return "<"+validTag+"/>";
    if(Array.isArray(value)) return value.map((v)=>objectToXml(v,validTag.slice(0,-1)||"item")).join("");
    if(typeof value==="object") return "<"+validTag+">"+Object.keys(value).filter((k)=>!k.startsWith("@")&&k!=="#text").map((k)=>objectToXml(value[k],k)).join("")+"</"+validTag+">";
    return "<"+validTag+">"+xmlEsc(value)+"</"+validTag+">";
  }
  function asRecords(value) {
    if(value && !Array.isArray(value) && Array.isArray(value.data)) value=value.data;
    if(!Array.isArray(value)) throw new Error("CSV export needs a JSON array of records. Scalar/object metadata cannot be flattened without choosing fields.");
    if(value.some((x)=>!x || typeof x!=="object" || Array.isArray(x))) throw new Error("CSV export needs an array of objects, such as [{\"time\":\"…\",\"value\":42}].");
    return value;
  }
  /* ===================== Science data model for conversions =====================
     Each reader below describes what a file holds as "items":
       dataset: numeric (or text) array with a shape, read on demand → CSV, XLSX, JSON, PNG
       table:   rows and named columns, read on demand → CSV, TSV, XLSX, JSON
     plus a metadata object (headers / attributes) that exports as JSON. */
  const MAX_SCIENCE_BYTES = 400 * 1024 * 1024;
  const MAX_SCIENCE_VALUES = 60_000_000;
  let activeScience = null;

  function scienceItemLabel(item) {
    if (item.kind === "table") return item.label + " · table" + (item.rowCount != null ? " · " + Number(item.rowCount).toLocaleString() + " rows" : "");
    return item.label + " · " + (item.shape && item.shape.length ? item.shape.join(" × ") : "scalar") + (item.dtype ? " · " + item.dtype : "");
  }
  function attachScience(sci) {
    if (!sci || (!sci.items || !sci.items.length) && !sci.metadata) return;
    const items = (sci.items || []).filter(Boolean);
    const preferred = items.find((item) => item.kind === "dataset" && item.shape && item.shape.length >= 2 && !item.isCoordinate)
      || items.find((item) => item.kind === "table") || items.find((item) => !item.isCoordinate) || items[0];
    activeScience = { items, metadata: sci.metadata || null, source: sci.source || (activeFile && activeFile.name) || "", format: sci.format || "", headerText: sci.headerText || "", selected: preferred ? preferred.id : "" };
  }
  function refreshScienceUI() {
    const select = $("#viewerVariable"), label = $("#viewerVariableLabel");
    if (!select) return;
    select.replaceChildren();
    if (!activeScience || !activeScience.items.length) { select.classList.add("hidden"); if (label) label.classList.add("hidden"); return; }
    const groups = { dataset: [], table: [] };
    activeScience.items.forEach((item) => groups[item.kind === "table" ? "table" : "dataset"].push(item));
    [["dataset", "Arrays / variables"], ["table", "Tables"]].forEach(([key, name]) => {
      if (!groups[key].length) return;
      const group = document.createElement("optgroup"); group.label = name;
      groups[key].forEach((item) => { const option = document.createElement("option"); option.value = item.id; option.textContent = scienceItemLabel(item); group.append(option); });
      select.append(group);
    });
    select.value = activeScience.selected;
    select.classList.remove("hidden"); if (label) label.classList.remove("hidden");
    setTargets(scienceTargets());
  }
  function selectedScienceItem() {
    if (!activeScience) return null;
    return activeScience.items.find((item) => item.id === activeScience.selected) || null;
  }
  function scienceTargets() {
    const item = selectedScienceItem(), out = [];
    if (item && item.kind === "table") {
      out.push({value:"sci-table-csv",label:"Table → CSV (Excel, Sheets, pandas)"},{value:"sci-table-xlsx",label:"Table → Excel workbook (XLSX)"},{value:"sci-table-json",label:"Table → JSON"},{value:"sci-table-tsv",label:"Table → TSV"});
    } else if (item) {
      const image = item.numeric !== false && item.shape && item.shape.length >= 2;
      const planes = image ? item.shape.slice(0, -2).reduce((a, b) => a * b, 1) : 0;
      if (image) {
        const many = planes > 1 ? " · ZIP of " + Math.min(planes, window.SpaceConvert.LIMITS.pngPlanes) + " images" : "";
        out.push({value:"sci-png-color",label:"Image → PNG, colour map"+many},{value:"sci-png-gray",label:"Image → PNG, greyscale"+many},{value:"sci-png-16",label:"Image → 16-bit PNG, more detail"+many});
      }
      out.push({value:"sci-csv-long",label:"Values → CSV, one row per value"});
      if (image) out.push({value:"sci-csv-grid",label:"Values → CSV grid, rows × columns"});
      out.push({value:"sci-xlsx",label:"Values → Excel workbook (XLSX)"},{value:"sci-json",label:"Values → JSON"});
    }
    if (activeScience && activeScience.metadata) out.push({value:"sci-meta-json",label:"Headers & attributes → JSON"});
    if (activeScience && activeScience.headerText) out.push({value:"sci-meta-txt",label:"Headers → TXT"});
    if (activeScience && activeScience.items.length > 1) out.push({value:"sci-all-zip",label:"Everything → ZIP of CSV, PNG and JSON files"});
    return out.concat(extraTargetsForKind());
  }
  function extraTargetsForKind() {
    const keep = [];
    if (currentPreview.type === "tiff" && currentPreview.canvas) keep.push({value:"png",label:"Preview as shown → PNG"});
    keep.push({value:"report-json",label:"File report → JSON"},{value:"zip",label:"Original → ZIP archive"});
    return keep;
  }
  const baseName = (file) => (file && file.name || "data").replace(/\.(fits|fit|fts)\.(gz|fz)$/i, "").replace(/\.zarr\.zip$/i, "").replace(/\.[^.]+$/, "");
  const safePart = (s) => String(s || "data").replace(/^\/+/, "").replace(/[\\/:*?"<>|\s]+/g, "_").slice(0, 80) || "data";

  async function readScienceItem(item) {
    if (item.kind === "table") {
      const table = await item.read();
      table.name = table.name || item.label;
      return table;
    }
    const data = await item.read();
    data.name = data.name || item.name || item.label;
    data.dims = data.dims || item.dims;
    data.dtype = data.dtype || item.dtype;
    data.units = data.units == null ? item.units : data.units;
    data.attrs = data.attrs || item.attrs;
    if (!data.shape) data.shape = item.shape;
    return data;
  }
  async function scienceExport(target) {
    const SC = window.SpaceConvert;
    if (!SC) throw new Error("The converter module did not load. Reload the page and try again.");
    const file = activeFile, base = baseName(file), item = selectedScienceItem();
    const meta = { source: file && file.name };
    if (target === "sci-meta-json") {
      return { blob: new Blob([SC.toJSON({ source: file.name, format: activeScience.format, exportedAt: new Date().toISOString(), metadata: activeScience.metadata, contents: activeScience.items.map((it) => ({ name: it.label, kind: it.kind, shape: it.shape, dimensions: it.dims, dtype: it.dtype, units: it.units, rows: it.rowCount, attributes: it.attrs })) })], { type: "application/json;charset=utf-8" }), name: base + ".metadata.json" };
    }
    if (target === "sci-meta-txt") return { blob: new Blob([activeScience.headerText], { type: "text/plain;charset=utf-8" }), name: base + ".headers.txt" };
    if (target === "sci-all-zip") return exportEverything(base);
    if (!item) throw new Error("Choose a variable or table first.");
    const stem = base + (activeScience.items.length > 1 ? "_" + safePart(item.name || item.label) : "");
    status("Reading " + (item.label || "data") + "…");
    const data = await readScienceItem(item);
    if (item.kind === "table") {
      const extra = data.rows.length < (data.totalRows || 0) ? " (first " + data.rows.length.toLocaleString() + " of " + Number(data.totalRows).toLocaleString() + " rows)" : "";
      if (target === "sci-table-csv") return { blob: SC.tableToDelimited(data, ","), name: stem + ".csv", note: data.rows.length.toLocaleString() + " rows" + extra };
      if (target === "sci-table-tsv") return { blob: SC.tableToDelimited(data, "\t"), name: stem + ".tsv", note: data.rows.length.toLocaleString() + " rows" + extra };
      if (target === "sci-table-json") return { blob: SC.tableToJson(data, meta), name: stem + ".json", note: data.rows.length.toLocaleString() + " rows" + extra };
      if (target === "sci-table-xlsx") { await loadScript(LIB.sheet, () => !!window.XLSX); return { blob: SC.tableToXlsx(data, window.XLSX), name: stem + ".xlsx", note: data.rows.length.toLocaleString() + " rows" + extra }; }
    }
    const count = data.values.length.toLocaleString() + " values";
    if (target === "sci-csv-long") return { blob: SC.datasetToCsv(data, {}), name: stem + ".csv", note: count };
    if (target === "sci-csv-grid") return { blob: SC.datasetToCsv(data, { layout: "grid" }), name: stem + ".grid.csv", note: count };
    if (target === "sci-json") return { blob: SC.datasetToJson(data, meta), name: stem + ".json", note: count };
    if (target === "sci-xlsx") { await loadScript(LIB.sheet, () => !!window.XLSX); return { blob: SC.datasetToXlsx(data, window.XLSX), name: stem + ".xlsx", note: count }; }
    if (target === "sci-png-color" || target === "sci-png-gray" || target === "sci-png-16") {
      await loadScript(LIB.fflate, () => !!window.fflate);
      const result = await SC.datasetToPng(data, { fflate: window.fflate, colormap: target === "sci-png-color" ? "viridis" : null, kind: target === "sci-png-16" ? "gray16" : "rgba", flipY: !!item.flipY, source: file.name });
      const shape = data.shape, w = shape[shape.length - 1], h = shape[shape.length - 2];
      const note = w + " × " + h + " px" + (result.zipped ? ", " + result.planes + " images" : "") + ", display range " + niceNumber(result.range.low) + " to " + niceNumber(result.range.high) + (data.units ? " " + data.units : "") + (result.truncated ? ". Only the first " + result.planes + " planes were included" : "");
      return { blob: result.blob, name: stem + (target === "sci-png-16" ? ".16bit" : target === "sci-png-gray" ? ".gray" : "") + (result.zipped ? ".png.zip" : ".png"), note };
    }
    throw new Error("This conversion is not available for the selected data.");
  }
  const niceNumber = (v) => Number.isFinite(v) ? (Math.abs(v) >= 1e5 || (Math.abs(v) < 1e-3 && v !== 0) ? v.toExponential(3) : String(Number(v.toPrecision(5)))) : String(v);

  async function exportEverything(base) {
    const SC = window.SpaceConvert;
    await loadScript(LIB.fflate, () => !!window.fflate);
    const files = {}, skipped = [];
    let budget = 40_000_000;
    const put = async (name, blob) => { files[name] = new Uint8Array(await blob.arrayBuffer()); };
    for (const item of activeScience.items) {
      const stem = safePart(item.name || item.label);
      try {
        status("Packing " + item.label + "…");
        if (item.kind === "table") {
          const t = await readScienceItem(item);
          await put(stem + ".csv", SC.tableToDelimited(t, ","));
          continue;
        }
        const size = item.shape ? item.shape.reduce((a, b) => a * b, 1) : 0;
        if (size > budget) { skipped.push(item.label + " (too large for one ZIP)"); continue; }
        const data = await readScienceItem(item);
        budget -= data.values.length;
        await put(stem + ".csv", SC.datasetToCsv(data, {}));
        if (item.numeric !== false && data.shape.length >= 2) {
          const png = await SC.datasetToPng(data, { fflate: window.fflate, colormap: "viridis", kind: "rgba", flipY: !!item.flipY, source: activeFile.name });
          await put(stem + (png.zipped ? ".png.zip" : ".png"), png.blob);
        }
      } catch (err) { skipped.push(item.label + " (" + ((err && err.message) || err) + ")"); }
    }
    const summary = { source: activeFile.name, format: activeScience.format, exportedAt: new Date().toISOString(), skipped, metadata: activeScience.metadata };
    await put("metadata.json", new Blob([SC.toJSON(summary)]));
    if (activeScience.headerText) await put("headers.txt", new Blob([activeScience.headerText]));
    const zipped = window.fflate.zipSync(files, { level: 6 });
    return { blob: new Blob([zipped], { type: "application/zip" }), name: base + ".converted.zip", note: Object.keys(files).length + " files" + (skipped.length ? "; skipped " + skipped.join("; ") : "") };
  }

  /* ---------- shared helpers ---------- */
  function flattenValues(value, out = []) {
    if (Array.isArray(value)) { for (const v of value) flattenValues(v, out); }
    else if (ArrayBuffer.isView(value) && !(value instanceof DataView)) { for (let i = 0; i < value.length; i++) out.push(value[i]); }
    else out.push(value);
    return out;
  }
  const scalarAttr = (v) => (ArrayBuffer.isView(v) || Array.isArray(v)) && v.length === 1 ? Number(v[0]) : (typeof v === "bigint" ? Number(v) : v);
  /* CF conventions: scale_factor, add_offset, _FillValue, missing_value, valid_range. */
  function unpackCF(values, attrs, typeName) {
    const notes = [];
    const scale = attrs.scale_factor != null ? Number(scalarAttr(attrs.scale_factor)) : 1;
    const offset = attrs.add_offset != null ? Number(scalarAttr(attrs.add_offset)) : 0;
    const fills = [attrs._FillValue, attrs.missing_value].filter((v) => v != null).flatMap((v) => (ArrayBuffer.isView(v) || Array.isArray(v)) ? Array.from(v, Number) : [Number(v)]).filter((v) => !Number.isNaN(v));
    let validMin = attrs.valid_min != null ? Number(scalarAttr(attrs.valid_min)) : null, validMax = attrs.valid_max != null ? Number(scalarAttr(attrs.valid_max)) : null;
    if (attrs.valid_range != null && (ArrayBuffer.isView(attrs.valid_range) || Array.isArray(attrs.valid_range)) && attrs.valid_range.length === 2) { validMin = Number(attrs.valid_range[0]); validMax = Number(attrs.valid_range[1]); }
    const numeric = values.length === 0 || typeof values[0] === "number" || typeof values[0] === "bigint";
    if (!numeric) return { values, notes, numeric: false };
    const scaled = scale !== 1 || offset !== 0, hasFill = fills.length || validMin != null || validMax != null;
    const isFloat32 = values instanceof Float32Array || typeName === "float" || typeName === "<f" || typeName === "f4";
    if (!scaled && !hasFill) {
      if (ArrayBuffer.isView(values)) return { values: typeof values[0] === "bigint" ? Float64Array.from(values, Number) : values, notes, numeric: true };
      return { values: isFloat32 ? Float32Array.from(values) : Float64Array.from(values, Number), notes, numeric: true };
    }
    const out = (isFloat32 && !scaled) ? new Float32Array(values.length) : new Float64Array(values.length);
    let fillCount = 0;
    for (let i = 0; i < values.length; i++) {
      const raw = Number(values[i]);
      if (fills.includes(raw) || (validMin != null && raw < validMin) || (validMax != null && raw > validMax)) { out[i] = NaN; fillCount++; continue; }
      out[i] = raw * scale + offset;
    }
    if (scaled) notes.push("Applied scale_factor " + scale + " and add_offset " + offset + " from the file, so values are in physical units.");
    if (fillCount) notes.push(fillCount.toLocaleString() + " fill or out-of-range values were left empty.");
    return { values: out, notes, numeric: true };
  }
  /* CF time: "days since 2024-01-01 00:00:00" → ISO dates (standard calendar only). */
  function cfTimes(values, units, calendar) {
    const m = /^\s*(seconds?|secs?|s|minutes?|mins?|hours?|hrs?|h|days?|d)\s+since\s+(-?\d{1,4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{1,2})(?::(\d{1,2}(?:\.\d+)?))?)?\s*(Z|UTC|[+-]\d{1,2}(?::?\d{2})?)?\s*$/i.exec(String(units || ""));
    if (!m) return null;
    const cal = String(calendar || "standard").toLowerCase();
    if (!["standard", "gregorian", "proleptic_gregorian", ""].includes(cal)) return null;
    const unit = m[1].toLowerCase(), factor = unit.startsWith("s") ? 1000 : unit.startsWith("m") ? 60000 : unit.startsWith("h") ? 3600000 : 86400000;
    let base = Date.UTC(Number(m[2]), Number(m[3]) - 1, Number(m[4]), Number(m[5] || 0), Number(m[6] || 0), 0) + Number(m[7] || 0) * 1000;
    if (m[8] && /^[+-]/.test(m[8])) { const tz = m[8].replace(":", ""), sign = tz[0] === "-" ? -1 : 1, hh = Number(tz.slice(1, 3)), mm = Number(tz.slice(3, 5) || 0); base -= sign * (hh * 60 + mm) * 60000; }
    const out = new Array(values.length);
    for (let i = 0; i < values.length; i++) { const v = Number(values[i]); const d = new Date(base + v * factor); out[i] = Number.isFinite(v) && !Number.isNaN(d.getTime()) ? d.toISOString().replace(".000Z", "Z") : ""; }
    return out;
  }
  function coordinateValues(values, attrs) {
    const times = attrs && attrs.units ? cfTimes(values, scalarText(attrs.units), scalarText(attrs.calendar)) : null;
    if (times) return times;
    return values instanceof Float32Array ? Array.from(values, (v) => Number(window.SpaceConvert.formatFloat32(v))) : Array.from(values, (v) => typeof v === "bigint" ? Number(v) : v);
  }
  const scalarText = (v) => v == null ? "" : (ArrayBuffer.isView(v) || Array.isArray(v)) ? (v.length === 1 ? String(v[0]) : Array.from(v).join(",")) : String(v);
  function guardSize(elements, bytesPerValue, what) {
    if (!Number.isFinite(elements) || elements > MAX_SCIENCE_VALUES || elements * (bytesPerValue || 8) > MAX_SCIENCE_BYTES) throw new Error((what || "This dataset") + " has " + Number(elements).toLocaleString() + " values, more than a browser tab can convert safely. Use the official tool for the full array.");
  }

  /* ---------- NetCDF classic (netcdfjs) ---------- */
  function netcdfScience(reader) {
    const dims = reader.dimensions || [], rec = reader.recordDimension || {};
    const dimLen = (i) => (rec && rec.id === i) ? Number(rec.length || 0) : Number(dims[i] && dims[i].size || 0);
    const attrsOf = (v) => Object.fromEntries((v.attributes || []).map((a) => [a.name, a.value]));
    const byName = new Map((reader.variables || []).map((v) => [v.name, v]));
    const coordCache = new Map();
    const coordFor = (name) => {
      if (coordCache.has(name)) return coordCache.get(name);
      let out = null;
      const v = byName.get(name);
      if (v && (v.dimensions || []).length === 1 && v.type !== "char") {
        try { const raw = flattenValues(reader.getDataVariable(name)); out = coordinateValues(unpackCF(v.type === "float" ? Float32Array.from(raw) : raw, attrsOf(v), v.type).values, attrsOf(v)); } catch (_) { out = null; }
      }
      coordCache.set(name, out);
      return out;
    };
    const items = (reader.variables || []).map((v) => {
      const dimIdx = v.dimensions || [], names = dimIdx.map((i) => dims[i] ? dims[i].name : "dim" + i), attrs = attrsOf(v);
      let shape = dimIdx.map(dimLen), dimNames = names;
      const isChar = v.type === "char";
      if (isChar && shape.length) { shape = shape.slice(0, -1); dimNames = names.slice(0, -1); }
      const isCoordinate = dimIdx.length === 1 && names[0] === v.name;
      return {
        kind: "dataset", id: "nc:" + v.name, name: v.name, label: v.name + (attrs.long_name ? " (" + scalarText(attrs.long_name) + ")" : ""), shape, dims: dimNames, dtype: v.type, units: attrs.units != null ? scalarText(attrs.units) : "", attrs, numeric: !isChar, isCoordinate,
        read: async () => {
          const elements = shape.reduce((a, b) => a * b, 1);
          guardSize(elements, 8, v.name);
          let raw = reader.getDataVariable(v.name);
          if (isChar) {
            const width = dimLen(dimIdx[dimIdx.length - 1]) || 1;
            const text = typeof raw === "string" ? raw : flattenValues(raw).map((c) => typeof c === "number" ? String.fromCharCode(c) : String(c ?? "")).join("");
            const strings = [];
            for (let i = 0; i < Math.max(1, elements); i++) strings.push(text.slice(i * width, (i + 1) * width).replace(/\0+$/g, "").trimEnd());
            return { values: shape.length ? strings : [text.replace(/\0+$/g, "")], shape: shape.length ? shape : [1], dims: shape.length ? dimNames : ["index"], coords: dimNames.map((n) => coordFor(n)) };
          }
          raw = flattenValues(raw);
          const typed = v.type === "float" ? Float32Array.from(raw) : v.type === "double" ? Float64Array.from(raw) : raw;
          const unpacked = unpackCF(typed, attrs, v.type);
          return { values: unpacked.values, shape: shape.length ? shape : [unpacked.values.length], dims: shape.length ? dimNames : ["index"], coords: dimNames.map((n) => n === v.name ? null : coordFor(n)), notes: unpacked.notes };
        }
      };
    });
    return { items, format: "NetCDF " + (reader.version || "classic"), metadata: { dimensions: dims.map((d, i) => ({ name: d.name, length: dimLen(i), unlimited: rec && rec.id === i })), globalAttributes: Object.fromEntries((reader.globalAttributes || []).map((a) => [a.name, a.value])), variables: (reader.variables || []).map((v) => ({ name: v.name, type: v.type, dimensions: (v.dimensions || []).map((i) => dims[i] && dims[i].name), attributes: attrsOf(v) })) } };
  }

  /* ---------- HDF5 / NetCDF-4 (h5wasm) ---------- */
  function h5Attrs(node) {
    const out = {};
    let attrs = {};
    try { attrs = node.attrs || {}; } catch (_) { return out; }
    for (const key of Object.keys(attrs)) {
      if (key === "DIMENSION_LIST" || key === "REFERENCE_LIST") continue;
      try { const value = attrs[key].value; out[key] = (ArrayBuffer.isView(value) && value.length === 1) ? value[0] : value; } catch (_) { out[key] = "(unreadable attribute)"; }
    }
    return out;
  }
  function h5Science(handle) {
    const nodes = [], seen = new Set();
    const walk = (group, path, depth) => {
      if (depth > 12 || nodes.length > 2000) return;
      let keys = [];
      try { keys = group.keys(); } catch (_) { return; }
      for (const key of keys) {
        const full = (path === "/" ? "" : path) + "/" + key;
        if (seen.has(full)) continue; seen.add(full);
        let child; try { child = handle.get(full); } catch (_) { continue; }
        if (!child) continue;
        const type = child.type || (typeof child.keys === "function" ? "Group" : "Dataset");
        if (type === "Group" || (typeof child.keys === "function" && !child.shape)) { nodes.push({ path: full, group: true, attrs: h5Attrs(child) }); walk(child, full, depth + 1); }
        else if (child.shape !== undefined) nodes.push({ path: full, dataset: child, attrs: h5Attrs(child) });
      }
    };
    walk(handle, "/", 0);
    const datasets = nodes.filter((n) => n.dataset);
    const dimById = new Map();
    datasets.forEach((n) => { if (n.attrs.CLASS === "DIMENSION_SCALE" && n.attrs._Netcdf4Dimid != null) dimById.set(Number(scalarAttr(n.attrs._Netcdf4Dimid)), n); });
    const scales = datasets.filter((n) => n.attrs.CLASS === "DIMENSION_SCALE");
    const isPhony = (n) => /not a netCDF variable/i.test(scalarText(n.attrs.NAME));
    const nameOf = (n) => n.path.split("/").pop();
    const coordCache = new Map();
    const readRaw = (ds) => { const v = ds.value; return v; };
    const coordFrom = (n) => {
      if (!n || isPhony(n)) return null;
      if (coordCache.has(n.path)) return coordCache.get(n.path);
      let out = null;
      try { const raw = readRaw(n.dataset); if (raw && raw.length != null && typeof raw !== "string") out = coordinateValues(unpackCF(raw, n.attrs, n.dataset.dtype).values, n.attrs); } catch (_) {}
      coordCache.set(n.path, out); return out;
    };
    const items = [];
    datasets.forEach((n) => {
      const ds = n.dataset, shape = Array.from(ds.shape || [], Number), dtype = ds.dtype;
      const compound = dtype && typeof dtype === "object" && dtype.compound_type;
      const dtypeText = typeof dtype === "string" ? dtype : compound ? "compound" : JSON.stringify(dtype);
      if (compound) {
        const fields = (dtype.compound_type.members || []).map((m) => m.name);
        items.push({ kind: "table", id: "h5:" + n.path, name: nameOf(n), label: n.path, rowCount: shape.reduce((a, b) => a * b, 1), attrs: n.attrs, read: async () => {
          guardSize(shape.reduce((a, b) => a * b, 1) * fields.length, 8, n.path);
          const raw = ds.value || [];
          const rows = Array.from(raw, (rec) => Object.fromEntries(fields.map((f, i) => [f, Array.isArray(rec) ? rec[i] : rec && rec[f]])));
          return { fields, rows, totalRows: rows.length };
        } });
        return;
      }
      let dimNames = shape.map((_, i) => "dim_" + i), coordNodes = shape.map(() => null);
      if (n.attrs._Netcdf4Coordinates != null) {
        const ids = (ArrayBuffer.isView(n.attrs._Netcdf4Coordinates) || Array.isArray(n.attrs._Netcdf4Coordinates)) ? Array.from(n.attrs._Netcdf4Coordinates, Number) : String(n.attrs._Netcdf4Coordinates).split(",").map(Number);
        if (ids.length === shape.length) ids.forEach((id, i) => { const s = dimById.get(id); if (s) { dimNames[i] = nameOf(s); coordNodes[i] = s; } });
      } else if (n.attrs.CLASS === "DIMENSION_SCALE" && shape.length === 1) {
        dimNames = [nameOf(n)];
      } else {
        shape.forEach((len, i) => { const match = scales.filter((s) => s !== n && Number((s.dataset.shape || [])[0]) === len && (s.dataset.shape || []).length === 1); if (match.length === 1) { dimNames[i] = nameOf(match[0]); coordNodes[i] = match[0]; } });
      }
      if (isPhony(n)) return;
      const isText = dtype === "S" || /^\|?S|^\|?U|^str/i.test(dtypeText) || (dtype && typeof dtype === "object" && (dtype.string_type || dtype.vlen_type));
      items.push({
        kind: "dataset", id: "h5:" + n.path, name: nameOf(n), label: n.path, shape, dims: dimNames, dtype: dtypeText, units: n.attrs.units != null ? scalarText(n.attrs.units) : "", attrs: n.attrs, numeric: !isText,
        isCoordinate: n.attrs.CLASS === "DIMENSION_SCALE",
        read: async () => {
          const elements = shape.reduce((a, b) => a * b, 1);
          guardSize(elements, 8, n.path);
          let raw = ds.value;
          if (raw == null) throw new Error("This dataset could not be read. It may use a compression filter this browser reader does not include.");
          if (typeof raw === "string" || typeof raw === "number" || typeof raw === "bigint") raw = [raw];
          if (!ArrayBuffer.isView(raw)) raw = flattenValues(raw);
          if (raw.length && typeof raw[0] === "string") return { values: raw, shape: shape.length ? shape : [raw.length], dims: shape.length ? dimNames : ["index"] };
          const unpacked = unpackCF(raw, n.attrs, dtypeText);
          return { values: unpacked.values, shape: shape.length ? shape : [unpacked.values.length], dims: shape.length ? dimNames : ["index"], coords: coordNodes.map((c) => c && c !== n ? coordFrom(c) : null), notes: unpacked.notes };
        }
      });
    });
    const isNetcdf4 = datasets.some((n) => n.attrs._Netcdf4Dimid != null || n.attrs._Netcdf4Coordinates != null);
    return { items, format: isNetcdf4 ? "NetCDF-4 (HDF5)" : "HDF5", metadata: { rootAttributes: h5Attrs(handle), groups: nodes.filter((n) => n.group).map((n) => ({ path: n.path, attributes: n.attrs })), datasets: datasets.map((n) => ({ path: n.path, shape: Array.from(n.dataset.shape || []), dtype: n.dataset.dtype, attributes: n.attrs })) } };
  }

  /* ---------- FITS (own reader: images, binary and ASCII tables, all HDUs) ---------- */
  function fitsAxisCoords(h, axis, length) {
    const ctype = safeText(h["CTYPE" + axis]).trim();
    if (!ctype || /-(TAN|SIN|ARC|STG|ZEA|AIT|CAR|MER|CEA|SFL|ZPN|TPV|TPN|NCP|GLS|PAR|MOL|CSC|QSC|TSC|HPX)(-SIP)?$/i.test(ctype)) return null;
    const crval = Number(h["CRVAL" + axis]), crpix = Number(h["CRPIX" + axis] ?? 1), cdelt = Number(h["CDELT" + axis] ?? h["CD" + axis + "_" + axis]);
    if (![crval, crpix, cdelt].every(Number.isFinite) || cdelt === 0) return null;
    const out = new Array(length);
    for (let i = 0; i < length; i++) out[i] = Number((crval + (i + 1 - crpix) * cdelt).toPrecision(12));
    return out;
  }
  function decodeFitsImage(bytes, bitpix, count) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let out;
    if (bitpix === 8) out = new Uint8Array(count);
    else if (bitpix === 16) out = new Int16Array(count);
    else if (bitpix === 32) out = new Int32Array(count);
    else if (bitpix === 64) out = new Float64Array(count);
    else if (bitpix === -32) out = new Float32Array(count);
    else if (bitpix === -64) out = new Float64Array(count);
    else throw new Error("Unsupported BITPIX " + bitpix + ".");
    const size = Math.abs(bitpix) / 8;
    for (let i = 0; i < count; i++) {
      const o = i * size;
      out[i] = bitpix === 8 ? view.getUint8(o) : bitpix === 16 ? view.getInt16(o, false) : bitpix === 32 ? view.getInt32(o, false) : bitpix === 64 ? Number(view.getBigInt64(o, false)) : bitpix === -32 ? view.getFloat32(o, false) : view.getFloat64(o, false);
    }
    return out;
  }
  function decodeFitsAsciiTable(h, bytes, rowCount) {
    const width = Number(h.NAXIS1), n = Number(h.TFIELDS || 0), cols = [];
    for (let i = 1; i <= n; i++) {
      const form = safeText(h["TFORM" + i]).trim().toUpperCase(), m = /^([AIFED])(\d+)/.exec(form);
      cols.push({ name: safeText(h["TTYPE" + i] || "COL_" + i).trim(), start: Number(h["TBCOL" + i]) - 1, width: m ? Number(m[2]) : 0, type: m ? m[1] : "A", scale: Number(h["TSCAL" + i] ?? 1), zero: Number(h["TZERO" + i] ?? 0), nul: h["TNULL" + i] != null ? safeText(h["TNULL" + i]).trim() : null });
    }
    const decoder = new TextDecoder("latin1"), rows = [];
    for (let r = 0; r < rowCount; r++) {
      const line = decoder.decode(bytes.subarray(r * width, (r + 1) * width)), row = {};
      cols.forEach((c) => {
        const raw = line.substr(c.start, c.width).trim();
        if (c.type === "A") row[c.name] = raw;
        else if (raw === "" || raw === c.nul) row[c.name] = null;
        else { const v = Number(raw.replace(/D/i, "E")); row[c.name] = Number.isFinite(v) ? v * c.scale + c.zero : raw; }
      });
      rows.push(row);
    }
    return { fields: cols.map((c) => c.name), rows };
  }
  function fitsHeaderText(hdus) {
    return hdus.map((hdu) => "=== HDU " + hdu.index + " · " + hdu.xtension + (hdu.headers.EXTNAME ? " · " + hdu.headers.EXTNAME : "") + " ===\n" + (hdu.headerBytes ? new TextDecoder("latin1").decode(hdu.headerBytes.subarray(0, hdu.headerLength || hdu.headerBytes.length)).match(/.{1,80}/g).filter((card) => card.trim()).join("\n") : hdu.headerCards.map((c) => c.card).join("\n"))).join("\n\n");
  }
  async function fitsScience(file) {
    const hdus = await scanFitsHdus(file, 64);
    hdus.forEach((hdu) => { hdu.headerLength = hdu.headerEnd - hdu.headerStart; });
    const items = [];
    hdus.forEach((hdu) => {
      const h = hdu.headers, name = safeText(h.EXTNAME || (hdu.index === 0 ? "PRIMARY" : "HDU" + hdu.index)).trim(), label = "HDU " + hdu.index + " · " + name;
      const naxis = Number(h.NAXIS || 0), bitpix = Number(h.BITPIX);
      if (isFitsBinaryTable(hdu) || (safeText(h.XTENSION).trim().toUpperCase() === "TABLE" && Number(h.NAXIS1) > 0)) {
        const rowsTotal = Number(h.NAXIS2 || 0), ascii = safeText(h.XTENSION).trim().toUpperCase() === "TABLE";
        items.push({ kind: "table", id: "fits:" + hdu.index, name, label, rowCount: rowsTotal, attrs: h, read: async () => {
          const rowBytes = Number(h.NAXIS1), rows = Math.min(rowsTotal, window.SpaceConvert.LIMITS.tableRows), length = rowBytes * rows;
          if (length > MAX_SCIENCE_BYTES) throw new Error("This table is " + formatBytes(rowBytes * rowsTotal) + ", too large to convert in the browser. Use TOPCAT or astropy for the full table.");
          const bytes = new Uint8Array(await file.slice(hdu.dataOffset, hdu.dataOffset + length).arrayBuffer());
          if (bytes.length < length) throw new Error("The table data is shorter than its header says; the file may be cut off.");
          const decoded = ascii ? decodeFitsAsciiTable(h, bytes, rows) : decodeFitsBinaryTable(hdu, bytes, rows);
          if (!ascii) decoded.rows.forEach((row) => decoded.fields.forEach((f, i) => {
            const scale = Number(h["TSCAL" + (i + 1)] ?? 1), zero = Number(h["TZERO" + (i + 1)] ?? 0), nul = h["TNULL" + (i + 1)];
            const fix = (v) => { if (typeof v === "string" && /^-?\d+$/.test(v)) v = Number(v); if (typeof v !== "number") return v; if (nul != null && v === Number(nul)) return null; return (scale !== 1 || zero !== 0) ? v * scale + zero : v; };
            row[f] = Array.isArray(row[f]) ? row[f].map(fix) : fix(row[f]);
          }));
          const units = decoded.fields.map((_, i) => safeText(h["TUNIT" + (i + 1)]).trim());
          return { fields: decoded.fields, rows: decoded.rows, totalRows: rowsTotal, columns: decoded.fields.map((f, i) => ({ name: f, format: safeText(h["TFORM" + (i + 1)]).trim(), unit: units[i] || null })) };
        } });
        return;
      }
      if (naxis >= 1 && [8, 16, 32, 64, -32, -64].includes(bitpix) && h.ZIMAGE !== true) {
        const axes = []; for (let i = 1; i <= naxis; i++) axes.push(Number(h["NAXIS" + i]));
        if (!axes.every((a) => a > 0)) return;
        const shape = axes.slice().reverse(), axisNames = { 1: "x", 2: "y", 3: "z" };
        const dims = shape.map((_, i) => { const axis = naxis - i, ctype = safeText(h["CTYPE" + axis]).trim(); return ctype ? ctype.split("-")[0].toLowerCase() || axisNames[axis] || "axis" + axis : axisNames[axis] || "axis" + axis; });
        items.push({ kind: "dataset", id: "fits:" + hdu.index, name, label, shape, dims, dtype: "BITPIX " + bitpix, units: safeText(h.BUNIT).trim(), attrs: h, flipY: true, read: async () => {
          const count = shape.reduce((a, b) => a * b, 1), size = Math.abs(bitpix) / 8;
          guardSize(count, size, label);
          const bytes = new Uint8Array(await file.slice(hdu.dataOffset, hdu.dataOffset + count * size).arrayBuffer());
          if (bytes.length < count * size) throw new Error("The image data is shorter than its header says; the file may be cut off.");
          let values = decodeFitsImage(bytes, bitpix, count);
          const bscale = Number(h.BSCALE ?? 1), bzero = Number(h.BZERO ?? 0), blank = h.BLANK != null ? Number(h.BLANK) : null, notes = [];
          if (bscale !== 1 || bzero !== 0 || (blank != null && bitpix > 0)) {
            const out = bitpix === -32 && bscale === 1 && bzero === 0 ? new Float32Array(count) : new Float64Array(count);
            for (let i = 0; i < count; i++) { const v = values[i]; out[i] = (blank != null && bitpix > 0 && v === blank) ? NaN : v * bscale + bzero; }
            values = out;
            if (bscale !== 1 || bzero !== 0) notes.push("Applied BSCALE " + bscale + " and BZERO " + bzero + ".");
          }
          notes.push("FITS stores row 1 at the bottom. CSV and JSON keep the file order (y = 0 is the first row in the file); PNG images are flipped so north/up is at the top like in DS9.");
          return { values, shape, dims, coords: shape.map((len, i) => fitsAxisCoords(h, naxis - i, len)), notes };
        } });
      }
    });
    const metadata = { hdus: hdus.map((hdu) => ({ index: hdu.index, type: hdu.xtension, extname: hdu.headers.EXTNAME || null, header: hdu.headers })) };
    return { items, metadata, format: "FITS", headerText: fitsHeaderText(hdus) };
  }

  /* ---------- GeoTIFF bands ---------- */
  async function geotiffScience(tiff, image, file) {
    const width = image.getWidth(), height = image.getHeight(), bands = image.getSamplesPerPixel() || 1;
    let origin = null, res = null, nodata = null, geoKeys = null;
    try { origin = image.getOrigin(); res = image.getResolution(); } catch (_) {}
    try { nodata = image.getGDALNoData(); } catch (_) {}
    try { geoKeys = image.getGeoKeys(); } catch (_) {}
    const projected = geoKeys && geoKeys.GTModelTypeGeoKey === 1, geographic = geoKeys && geoKeys.GTModelTypeGeoKey === 2;
    const xName = geographic ? "lon" : projected ? "x" : "column", yName = geographic ? "lat" : projected ? "y" : "row";
    const coords = () => {
      if (!origin || !res) return [null, null];
      const xs = new Array(width), ys = new Array(height);
      for (let i = 0; i < width; i++) xs[i] = Number((origin[0] + (i + 0.5) * res[0]).toPrecision(12));
      for (let j = 0; j < height; j++) ys[j] = Number((origin[1] + (j + 0.5) * res[1]).toPrecision(12));
      return [ys, xs];
    };
    const items = [];
    for (let b = 0; b < bands; b++) {
      items.push({ kind: "dataset", id: "tif:" + b, name: "band" + (b + 1), label: "Band " + (b + 1), shape: [height, width], dims: [yName, xName], dtype: "", units: "", attrs: { nodata }, read: async () => {
        guardSize(width * height, 8, "Band " + (b + 1));
        const rasters = await image.readRasters({ samples: [b] });
        let values = rasters[0], notes = [];
        if (nodata != null && Number.isFinite(Number(nodata))) {
          const nd = Number(nodata), out = values instanceof Float32Array ? new Float32Array(values.length) : new Float64Array(values.length); let n = 0;
          for (let i = 0; i < values.length; i++) { if (values[i] === nd) { out[i] = NaN; n++; } else out[i] = values[i]; }
          values = out; if (n) notes.push(n.toLocaleString() + " no-data pixels were left empty.");
        }
        if (origin && res) notes.push("Coordinates are pixel centres from the file's geotransform.");
        return { values, shape: [height, width], dims: [yName, xName], coords: coords(), notes };
      } });
    }
    let fileDirectory = {};
    try { const fd = image.fileDirectory || {}; Object.keys(fd).forEach((k) => { const v = fd[k]; if (!(ArrayBuffer.isView(v) && v.length > 64) && !(Array.isArray(v) && v.length > 64)) fileDirectory[k] = v; }); } catch (_) {}
    return { items, format: "GeoTIFF", metadata: { width, height, bands, origin, resolution: res, nodata, geoKeys, tiffTags: fileDirectory, images: await tiff.getImageCount().catch(() => 1) } };
  }

  /* ---------- Parquet and Arrow: every row, not just the preview ---------- */
  function parquetScience(file, metadata, fields) {
    const total = Number(metadata.num_rows || 0);
    return { format: "Apache Parquet", metadata: { rows: total, columns: fields, createdBy: metadata.created_by || null, keyValueMetadata: metadata.key_value_metadata || null }, items: [{ kind: "table", id: "pq", name: baseName(file), label: "All rows", rowCount: total, read: async () => {
      const module = await importModule(MODULES.parquet), buffer = await file.arrayBuffer();
      const asyncBuffer = { byteLength: buffer.byteLength, slice: (s, e) => buffer.slice(s, e) };
      const rowEnd = Math.min(total, window.SpaceConvert.LIMITS.tableRows);
      const rows = await parquetRows(module, { file: asyncBuffer, rowStart: 0, rowEnd });
      const allFields = Array.from(new Set(rows.slice(0, 1000).flatMap((r) => Object.keys(r))));
      return { fields: allFields.length ? allFields : fields, rows, totalRows: total };
    } }] };
  }
  function arrowIsTime(field) { return /^(Timestamp|Date)/i.test(String(field && field.type)); }
  function arrowCell(value, isTime) {
    if ((typeof value === "number" || typeof value === "bigint") && isTime) { const d = new Date(Number(value)); return Number.isNaN(d.getTime()) ? value : d.toISOString(); }
    if (value && typeof value === "object" && typeof value.toJSON === "function" && !(value instanceof Date)) return value.toJSON();
    return value === undefined ? null : value;
  }
  function arrowScience(file, table) {
    const fields = (table.schema.fields || []).map((f) => f.name), total = Number(table.numRows || 0), times = (table.schema.fields || []).map(arrowIsTime);
    return { format: "Apache Arrow / Feather", metadata: { rows: total, schema: (table.schema.fields || []).map((f) => ({ name: f.name, type: String(f.type), nullable: f.nullable })) }, items: [{ kind: "table", id: "arrow", name: baseName(file), label: "All rows", rowCount: total, read: async () => {
      const n = Math.min(total, window.SpaceConvert.LIMITS.tableRows), cols = fields.map((f) => table.getChild(f)), rows = new Array(n);
      for (let i = 0; i < n; i++) { const row = {}; fields.forEach((f, j) => { row[f] = arrowCell(cols[j] ? cols[j].get(i) : null, times[j]); }); rows[i] = row; }
      return { fields, rows, totalRows: total };
    } }] };
  }

  /* ---------- Zarr: every array in the store ---------- */
  async function zarrScience(zarr, store, arrays) {
    const items = [], opened = new Map();
    const open = async (path) => { if (!opened.has(path)) opened.set(path, await zarr.open(zarr.root(store).resolve(path ? "/" + path : "/"), { kind: "array" })); return opened.get(path); };
    const names = new Map(arrays.map((a) => [a.path.split("/").pop(), a]));
    for (const a of arrays) {
      let arr; try { arr = await open(a.path); } catch (_) { continue; }
      const shape = Array.from(arr.shape || [], Number), attrs = arr.attrs || a.metadata.attributes || {};
      const dims = Array.isArray(attrs._ARRAY_DIMENSIONS) && attrs._ARRAY_DIMENSIONS.length === shape.length ? attrs._ARRAY_DIMENSIONS.map(String) : (Array.isArray(a.metadata.dimension_names) && a.metadata.dimension_names.length === shape.length ? a.metadata.dimension_names.map((d, i) => d || "dim_" + i) : shape.map((_, i) => "dim_" + i));
      const leaf = a.path.split("/").pop() || "array";
      items.push({ kind: "dataset", id: "zarr:" + a.path, name: leaf, label: a.path || "/", shape, dims, dtype: String(arr.dtype || ""), units: attrs.units ? scalarText(attrs.units) : "", attrs, isCoordinate: shape.length === 1 && dims[0] === leaf, numeric: !/string|str|unicode|U\d|S\d|object/i.test(String(arr.dtype || "")), read: async () => {
        guardSize(shape.reduce((x, y) => x * y, 1), 8, a.path);
        const chunk = await zarr.get(arr, shape.map(() => null));
        let values = chunk.data; if (values && typeof values[0] === "bigint") values = Float64Array.from(values, Number);
        const unpacked = unpackCF(values, attrs, String(arr.dtype));
        const coords = await Promise.all(dims.map(async (d) => { const c = names.get(d); if (!c || c === a || d === leaf) return null; try { const ca = await open(c.path); if ((ca.shape || []).length !== 1) return null; const cv = await zarr.get(ca, [null]); return coordinateValues(cv.data, ca.attrs || {}); } catch (_) { return null; } }));
        return { values: unpacked.values, shape: Array.from(chunk.shape || shape), dims, coords, notes: unpacked.notes };
      } });
    }
    return { items, format: "Zarr", metadata: { arrays: arrays.map((a) => ({ path: a.path, metadata: a.metadata })) } };
  }

  /* ---------- PDS3 (embedded label), VICAR and ISIS cube rasters ---------- */
  const PDS_TYPES = {
    MSB_INTEGER: { signed: true, le: false }, SUN_INTEGER: { signed: true, le: false }, MAC_INTEGER: { signed: true, le: false }, INTEGER: { signed: true, le: false },
    LSB_INTEGER: { signed: true, le: true }, PC_INTEGER: { signed: true, le: true }, VAX_INTEGER: { signed: true, le: true },
    UNSIGNED_INTEGER: { signed: false, le: false }, MSB_UNSIGNED_INTEGER: { signed: false, le: false }, SUN_UNSIGNED_INTEGER: { signed: false, le: false }, MAC_UNSIGNED_INTEGER: { signed: false, le: false },
    LSB_UNSIGNED_INTEGER: { signed: false, le: true }, PC_UNSIGNED_INTEGER: { signed: false, le: true }, VAX_UNSIGNED_INTEGER: { signed: false, le: true },
    IEEE_REAL: { float: true, le: false }, FLOAT: { float: true, le: false }, REAL: { float: true, le: false }, SUN_REAL: { float: true, le: false }, MAC_REAL: { float: true, le: false }, PC_REAL: { float: true, le: true }
  };
  function readRaster(bytes, opts) {
    const { lines, samples, bands, bits, signed, le, float, prefix = 0, suffix = 0, org = "BSQ" } = opts, size = bits / 8, count = lines * samples * bands;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const out = float ? (bits === 64 ? new Float64Array(count) : new Float32Array(count)) : bits === 8 ? (signed ? new Int8Array(count) : new Uint8Array(count)) : bits === 16 ? (signed ? new Int16Array(count) : new Uint16Array(count)) : (signed ? new Int32Array(count) : new Uint32Array(count));
    const read = (o) => float ? (bits === 64 ? view.getFloat64(o, le) : view.getFloat32(o, le)) : bits === 8 ? (signed ? view.getInt8(o) : view.getUint8(o)) : bits === 16 ? (signed ? view.getInt16(o, le) : view.getUint16(o, le)) : (signed ? view.getInt32(o, le) : view.getUint32(o, le));
    const recordBytes = prefix + samples * size * (org === "BIP" ? bands : 1) + suffix;
    let o = 0;
    for (let b = 0; b < (org === "BSQ" ? bands : 1); b++) for (let l = 0; l < lines; l++) {
      if (org === "BIL") { for (let bb = 0; bb < bands; bb++) { o += prefix; for (let s = 0; s < samples; s++, o += size) out[(bb * lines + l) * samples + s] = read(o); o += suffix; } continue; }
      o += prefix;
      if (org === "BIP") { for (let s = 0; s < samples; s++) for (let bb = 0; bb < bands; bb++, o += size) out[(bb * lines + l) * samples + s] = read(o); }
      else for (let s = 0; s < samples; s++, o += size) out[(b * lines + l) * samples + s] = read(o);
      o += suffix;
      if (o > bytes.length + recordBytes) throw new Error("Raster data is shorter than its label says.");
    }
    return out;
  }
  function parsePvl(text) {
    const root = { _objects: [] }, stack = [root];
    const lines = text.replace(/\r/g, "").split("\n");
    for (let i = 0; i < lines.length; i++) {
      let line = lines[i].replace(/\/\*.*?\*\//g, "").trim();
      if (!line) continue;
      if (/^END$/i.test(line)) break;
      let m = /^(OBJECT|GROUP)\s*=\s*(\S+)/i.exec(line);
      if (m) { const node = { _type: m[1].toUpperCase(), _name: m[2].replace(/"/g, ""), _objects: [] }; stack[stack.length - 1]._objects.push(node); stack.push(node); continue; }
      if (/^END_(OBJECT|GROUP)/i.test(line)) { if (stack.length > 1) stack.pop(); continue; }
      m = /^\^?([A-Z0-9_:]+)\s*=\s*(.*)$/i.exec(line);
      if (!m) continue;
      let key = m[1].toUpperCase(), value = m[2].trim();
      if (lines[i].trim().startsWith("^")) key = "^" + key;
      const open = (s) => (s.match(/[({]/g) || []).length - (s.match(/[)}]/g) || []).length;
      while ((open(value) > 0 || ((value.match(/"/g) || []).length % 2 === 1)) && i + 1 < lines.length) value += " " + lines[++i].trim();
      stack[stack.length - 1][key] = value.replace(/^"|"$/g, "").trim();
    }
    return root;
  }
  const pvlNum = (v) => { const m = /-?\d+(\.\d+)?([eE][-+]?\d+)?/.exec(String(v || "")); return m ? Number(m[0]) : NaN; };
  const findObject = (node, name) => { for (const o of node._objects || []) { if (o._name.toUpperCase() === name || o._name.toUpperCase().endsWith("_" + name)) return o; const deep = findObject(o, name); if (deep) return deep; } return null; };
  function scaleRaster(values, scale, offset, nulls) {
    if ((scale === 1 || !Number.isFinite(scale)) && (!offset || !Number.isFinite(offset)) && !nulls.length) return { values, notes: [] };
    const out = new Float64Array(values.length);
    for (let i = 0; i < values.length; i++) out[i] = nulls.includes(values[i]) ? NaN : values[i] * (Number.isFinite(scale) ? scale : 1) + (Number.isFinite(offset) ? offset : 0);
    return { values: out, notes: scale !== 1 || offset ? ["Applied the label's scaling factor " + scale + " and offset " + (offset || 0) + "."] : [] };
  }
  function rasterItem(file, id, label, layout, attrs, notes) {
    const { lines, samples, bands, start, bits } = layout;
    const shape = bands > 1 ? [bands, lines, samples] : [lines, samples], dims = bands > 1 ? ["band", "line", "sample"] : ["line", "sample"];
    return { kind: "dataset", id, name: label.toLowerCase().replace(/\W+/g, "_"), label, shape, dims, dtype: (layout.float ? "float" : (layout.signed ? "int" : "uint")) + bits, units: layout.units || "", attrs, read: async () => {
      guardSize(lines * samples * bands, bits / 8, label);
      const length = (layout.prefix + layout.suffix) * lines * (layout.org === "BIL" ? bands : layout.org === "BSQ" ? bands : 1) + lines * samples * bands * bits / 8;
      const bytes = new Uint8Array(await file.slice(start, start + length).arrayBuffer());
      if (bytes.length < lines * samples * bands * bits / 8) throw new Error("The image data is shorter than its label says; the file may be cut off or the label may point to another file.");
      const raw = readRaster(bytes, layout);
      const scaled = scaleRaster(raw, layout.scale ?? 1, layout.offset ?? 0, layout.nulls || []);
      return { values: scaled.values, shape, dims, notes: (notes || []).concat(scaled.notes) };
    } };
  }
  async function pds3Science(file) {
    const head = new TextDecoder("latin1").decode(await readHead(file, Math.min(file.size, 2 * 1024 * 1024)));
    if (!/^\s*(PDS_VERSION_ID|ODL_VERSION_ID|CCSD3ZF|RECORD_TYPE)/m.test(head.slice(0, 4000)) || !/\bEND\s*(\r?\n|$)/.test(head)) return null;
    const labelText = head.slice(0, head.search(/\bEND\s*(\r?\n|$)/) + 3), label = parsePvl(labelText);
    const recordBytes = pvlNum(label.RECORD_BYTES) || 1, items = [], notes = [];
    for (const key of Object.keys(label).filter((k) => /^\^.*IMAGE$/.test(k))) {
      const pointer = label[key], objName = key.slice(1), obj = findObject(label, objName) || findObject(label, "IMAGE");
      if (!obj) continue;
      if (/["(]/.test(pointer) && /\.[A-Z]{2,4}"/i.test(pointer)) { notes.push(objName + " is stored in a separate file (" + pointer.replace(/[()"]/g, "") + "). Open that data file with this label next to it in a ZIP is not supported yet; open the data file itself if it has an attached label."); continue; }
      const startRaw = pvlNum(pointer), start = /<BYTES>/i.test(pointer) ? startRaw - 1 : (startRaw - 1) * recordBytes;
      const type = PDS_TYPES[String(obj.SAMPLE_TYPE || "").replace(/"/g, "").trim().toUpperCase()] || null, bits = pvlNum(obj.SAMPLE_BITS);
      if (!type || ![8, 16, 32, 64].includes(bits)) { notes.push(objName + " uses SAMPLE_TYPE " + obj.SAMPLE_TYPE + " / " + obj.SAMPLE_BITS + " bits, which this reader does not decode."); continue; }
      const org = /LINE_INTERLEAVED/i.test(obj.BAND_STORAGE_TYPE || "") ? "BIL" : /SAMPLE_INTERLEAVED/i.test(obj.BAND_STORAGE_TYPE || "") ? "BIP" : "BSQ";
      const nulls = ["NULL", "MISSING_CONSTANT", "INVALID_CONSTANT"].map((k) => obj[k]).filter((v) => v != null && /^-?\d/.test(String(v).trim())).map(Number);
      const layout = { lines: pvlNum(obj.LINES), samples: pvlNum(obj.LINE_SAMPLES), bands: pvlNum(obj.BANDS) || 1, bits, ...type, signed: !!type.signed, start, prefix: pvlNum(obj.LINE_PREFIX_BYTES) || 0, suffix: pvlNum(obj.LINE_SUFFIX_BYTES) || 0, org, scale: Number.isFinite(pvlNum(obj.SCALING_FACTOR)) ? pvlNum(obj.SCALING_FACTOR) : 1, offset: Number.isFinite(pvlNum(obj.OFFSET)) ? pvlNum(obj.OFFSET) : 0, nulls, units: obj.UNIT ? String(obj.UNIT).replace(/"/g, "") : "" };
      if (!(layout.lines > 0 && layout.samples > 0)) continue;
      items.push(rasterItem(file, "pds:" + objName, objName.replace(/_/g, " "), layout, Object.fromEntries(Object.entries(obj).filter(([k]) => !k.startsWith("_"))), []));
    }
    const plainLabel = JSON.parse(JSON.stringify(label));
    return { items, format: "PDS3", metadata: { label: plainLabel, notes }, headerText: labelText, notes };
  }
  async function vicarScience(file) {
    const head = new TextDecoder("latin1").decode(await readHead(file, Math.min(file.size, 65536)));
    const m = /^LBLSIZE\s*=\s*(\d+)/.exec(head);
    if (!m) return null;
    const lblsize = Number(m[1]), text = new TextDecoder("latin1").decode(await readHead(file, Math.min(file.size, lblsize))), get = (k) => { const r = new RegExp("(?:^|\\s)" + k + "\\s*=\\s*('[^']*'|\\S+)").exec(text); return r ? r[1].replace(/'/g, "") : null; };
    const format = (get("FORMAT") || "BYTE").toUpperCase(), org = (get("ORG") || "BSQ").toUpperCase();
    const nl = Number(get("NL")), ns = Number(get("NS")), nb = Number(get("NB") || 1), nbb = Number(get("NBB") || 0), nlb = Number(get("NLB") || 0), recsize = Number(get("RECSIZE") || 0);
    const intLE = /LOW/.test(get("INTFMT") || "HIGH"), realLE = /RIEEE/.test(get("REALFMT") || "IEEE");
    const types = { BYTE: { bits: 8, signed: false }, HALF: { bits: 16, signed: true }, WORD: { bits: 16, signed: true }, FULL: { bits: 32, signed: true }, LONG: { bits: 32, signed: true }, REAL: { bits: 32, float: true }, DOUB: { bits: 64, float: true } };
    const t = types[format];
    const items = [];
    if (t && nl > 0 && ns > 0) {
      const layout = { lines: nl, samples: ns, bands: nb, bits: t.bits, signed: !!t.signed, float: !!t.float, le: t.float ? realLE : intLE, start: lblsize + nlb * (recsize || 0), prefix: nbb, suffix: 0, org };
      items.push(rasterItem(file, "vicar:image", "Image", layout, { FORMAT: format, ORG: org, NL: nl, NS: ns, NB: nb }, []));
    }
    const pairs = {}; text.replace(/([A-Z][A-Z0-9_]*)\s*=\s*('[^']*'|\([^)]*\)|\S+)/g, (_, k, v) => { if (!(k in pairs)) pairs[k] = v.replace(/^'|'$/g, ""); return ""; });
    return { items, format: "VICAR", metadata: { label: pairs }, headerText: text.replace(/\0+$/, "").replace(/ {2,}(?=[A-Z])/g, "\n") };
  }
  async function isisScience(file) {
    const head = new TextDecoder("latin1").decode(await readHead(file, Math.min(file.size, 1024 * 1024)));
    if (!/Object\s*=\s*IsisCube/i.test(head)) return null;
    const end = head.search(/\nEnd\s*(\r?\n|$)/), labelText = end > 0 ? head.slice(0, end + 4) : head, label = parsePvl(labelText.replace(/^End\s*$/gm, "END"));
    const cube = findObject(label, "ISISCUBE") || label, core = findObject(cube, "CORE"), dims = core && findObject(core, "DIMENSIONS"), pixels = core && findObject(core, "PIXELS");
    if (!core || !dims || !pixels) return { items: [], format: "ISIS cube", metadata: { label: JSON.parse(JSON.stringify(label)) }, headerText: labelText };
    const type = String(pixels.TYPE || "").toUpperCase(), bits = type === "UNSIGNEDBYTE" ? 8 : type === "SIGNEDWORD" || type === "UNSIGNEDWORD" ? 16 : type === "REAL" || type === "SIGNEDINTEGER" ? 32 : 0;
    const layout = { lines: pvlNum(dims.LINES), samples: pvlNum(dims.SAMPLES), bands: pvlNum(dims.BANDS) || 1, bits, signed: type.startsWith("SIGNED"), float: type === "REAL", le: !/MSB/i.test(pixels.BYTEORDER || "Lsb"), start: pvlNum(core.STARTBYTE) - 1, prefix: 0, suffix: 0, org: "BSQ", scale: pvlNum(pixels.MULTIPLIER) || 1, offset: pvlNum(pixels.BASE) || 0, nulls: [] };
    const items = [];
    if (/BANDSEQUENTIAL/i.test(core.FORMAT || "") && bits) {
      const notes = [];
      if (layout.float) notes.push("ISIS special pixel values (NULL, LIS, HIS and others) are kept as stored.");
      items.push(rasterItem(file, "isis:core", "Core", layout, Object.fromEntries(Object.entries(pixels).filter(([k]) => !k.startsWith("_"))), notes));
    }
    return { items, format: "ISIS cube" + (/TILE/i.test(core.FORMAT || "") ? " (tiled storage: open a band-sequential export for pixel values)" : ""), metadata: { label: JSON.parse(JSON.stringify(label)) }, headerText: labelText };
  }

  /* ---------- Text science products: ICARTT, VOTable, SPICE text kernels ---------- */
  function icarttScience(text, file) {
    const lines = text.replace(/\r/g, "").split("\n"), first = /^\s*(\d+)\s*,\s*(\d+)/.exec(lines[0] || "");
    if (!first) return null;
    const headerLines = Number(first[1]);
    if (!(headerLines > 5 && headerLines < lines.length)) return null;
    const columns = lines[headerLines - 1].split(",").map((s) => s.trim());
    const missing = (lines[11] || "").split(",").map((s) => Number(s.trim())).filter(Number.isFinite);
    const rows = [];
    for (let i = headerLines; i < lines.length; i++) {
      if (!lines[i].trim()) continue;
      const parts = lines[i].split(","), row = {};
      columns.forEach((c, j) => { const v = Number(String(parts[j] ?? "").trim()); row[c] = Number.isFinite(v) ? (j > 0 && missing.includes(v) ? null : v) : String(parts[j] ?? "").trim(); });
      rows.push(row);
    }
    return { format: "ICARTT", headerText: lines.slice(0, headerLines).join("\n"), metadata: { header: lines.slice(0, headerLines), missingValues: missing }, items: [{ kind: "table", id: "ict", name: baseName(file), label: "Measurements", rowCount: rows.length, read: async () => ({ fields: columns, rows, totalRows: rows.length }) }] };
  }
  function votableScience(doc, file) {
    const tables = Array.from(doc.getElementsByTagNameNS("*", "TABLE"));
    if (!tables.length) return null;
    const items = tables.map((table, t) => {
      const fieldsEl = Array.from(table.getElementsByTagNameNS("*", "FIELD"));
      const fields = fieldsEl.map((f, i) => f.getAttribute("name") || f.getAttribute("ID") || "col" + (i + 1));
      const types = fieldsEl.map((f) => (f.getAttribute("datatype") || "char").toLowerCase());
      const trs = Array.from(table.getElementsByTagNameNS("*", "TR"));
      return { kind: "table", id: "vot:" + t, name: table.getAttribute("name") || "table" + (t + 1), label: table.getAttribute("name") || "Table " + (t + 1), rowCount: trs.length, read: async () => {
        if (!trs.length && table.getElementsByTagNameNS("*", "BINARY").length + table.getElementsByTagNameNS("*", "BINARY2").length + table.getElementsByTagNameNS("*", "FITS").length) throw new Error("This VOTable stores its rows in BINARY or FITS encoding. Use TOPCAT or astropy to convert it.");
        const rows = trs.map((tr) => { const tds = Array.from(tr.getElementsByTagNameNS("*", "TD")), row = {}; fields.forEach((f, i) => { const raw = tds[i] ? tds[i].textContent.trim() : ""; row[f] = raw === "" ? null : /^(double|float|int|short|long|unsignedbyte)$/.test(types[i]) && Number.isFinite(Number(raw)) ? Number(raw) : raw; }); return row; });
        return { fields, rows, totalRows: rows.length, columns: fieldsEl.map((f, i) => ({ name: fields[i], datatype: types[i], unit: f.getAttribute("unit"), ucd: f.getAttribute("ucd") })) };
      } };
    });
    return { format: "VOTable", items, metadata: { tables: items.map((i) => i.label) } };
  }
  function spiceTextScience(text, file) {
    if (!/\\begindata/i.test(text)) return null;
    const vars = {}, blocks = text.split(/\\begindata/i).slice(1).map((b) => b.split(/\\begintext/i)[0]);
    const data = blocks.join("\n").replace(/\r/g, "");
    const re = /([A-Za-z0-9_\-+.]+)\s*(\+?=)\s*(\([\s\S]*?\)|'(?:[^']|'')*'|@?[^\s(]+)/g;
    let m;
    while ((m = re.exec(data))) {
      const name = m[1], append = m[2] === "+=";
      let raw = m[3].trim(), values;
      if (raw.startsWith("(")) values = (raw.slice(1, -1).match(/'(?:[^']|'')*'|@[^\s,]+|[^\s,]+/g) || []);
      else values = [raw];
      values = values.map((v) => v.startsWith("'") ? v.slice(1, -1).replace(/''/g, "'") : v.startsWith("@") ? v : (Number.isFinite(Number(v.replace(/[dD]/, "E"))) ? Number(v.replace(/[dD]/, "E")) : v));
      vars[name] = append && vars[name] ? [].concat(vars[name], values) : (values.length === 1 ? values[0] : values);
    }
    const names = Object.keys(vars);
    if (!names.length) return null;
    const rows = names.map((n) => ({ variable: n, count: Array.isArray(vars[n]) ? vars[n].length : 1, values: Array.isArray(vars[n]) ? vars[n].join(" ") : vars[n] }));
    return { format: "SPICE text kernel", metadata: { variables: vars }, items: [{ kind: "table", id: "spice", name: baseName(file), label: "Kernel variables", rowCount: rows.length, read: async () => ({ fields: ["variable", "count", "values"], rows, totalRows: rows.length }) }] };
  }

  /* ---------- CCSDS space packets ---------- */
  /* ---------- MATLAB Level-5 MAT-files (v5 to v7; v7.3 is HDF5) ---------- */
  const MAT_READ = { 1: ["getInt8", Int8Array, 1], 2: ["getUint8", Uint8Array, 1], 3: ["getInt16", Int16Array, 2], 4: ["getUint16", Uint16Array, 2], 5: ["getInt32", Int32Array, 4], 6: ["getUint32", Uint32Array, 4], 7: ["getFloat32", Float32Array, 4], 9: ["getFloat64", Float64Array, 8], 12: ["getBigInt64", BigInt64Array, 8], 13: ["getBigUint64", BigUint64Array, 8], 16: ["getUint8", Uint8Array, 1], 17: ["getUint16", Uint16Array, 2], 18: ["getUint32", Uint32Array, 4] };
  const MAT_CLASS = { 1: "cell", 2: "struct", 3: "object", 4: "char", 5: "sparse", 6: "double", 7: "single", 8: "int8", 9: "uint8", 10: "int16", 11: "uint16", 12: "int32", 13: "uint32", 14: "int64", 15: "uint64" };
  const MAT_ARRAY = { 6: Float64Array, 7: Float32Array, 8: Int8Array, 9: Uint8Array, 10: Int16Array, 11: Uint16Array, 12: Int32Array, 13: Uint32Array };
  function matElements(bytes, little, start, end) {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), out = [];
    let p = start;
    while (p + 8 <= end) {
      let type = dv.getUint32(p, little);
      const small = type >>> 16;
      if (small) { type &= 0xffff; out.push({ type, data: bytes.subarray(p + 4, p + 4 + small) }); p += 8; continue; }
      const size = dv.getUint32(p + 4, little);
      out.push({ type, data: bytes.subarray(p + 8, Math.min(end, p + 8 + size)) });
      p += 8 + size;
      if (type !== 15) p = start + ((p - start + 7) & ~7);
    }
    return out;
  }
  function matNumbers(el, little) {
    const spec = MAT_READ[el && el.type];
    if (!spec) throw new Error("Unsupported MAT-file data type " + (el && el.type) + ".");
    const [getter, Ctor, size] = spec, n = Math.floor(el.data.length / size);
    if (little) return new Ctor(el.data.slice(0, n * size).buffer);
    const dv = new DataView(el.data.buffer, el.data.byteOffset, el.data.byteLength), out = new Ctor(n);
    for (let i = 0; i < n; i++) out[i] = dv[getter](i * size, false);
    return out;
  }
  function matToClass(values, cls, notes) {
    if (cls === 14 || cls === 15) {
      const out = new Float64Array(values.length); let lossy = false;
      for (let i = 0; i < values.length; i++) { const v = Number(values[i]); if (!Number.isSafeInteger(v)) lossy = true; out[i] = v; }
      if (lossy) notes.push("Some 64-bit integers are larger than 2^53 and were rounded.");
      return out;
    }
    const Ctor = MAT_ARRAY[cls];
    if (!Ctor || values instanceof Ctor) return values;
    const out = new Ctor(values.length);
    for (let i = 0; i < values.length; i++) out[i] = Number(values[i]);
    return out;
  }
  function matRowMajor(values, dims) {
    // MATLAB stores column-major (rows change fastest). Output shape is [extra dims (last first)..., rows, columns].
    const n = values.length, nd = dims.length;
    if (nd < 2) return values;
    const out = new values.constructor(n), idx = new Array(nd).fill(0), rows = dims[0], cols = dims[1];
    const outer = dims.slice(2).reverse();
    for (let s = 0; s < n; s++) {
      let page = 0;
      for (let k = 0; k < outer.length; k++) page = page * outer[k] + idx[nd - 1 - k];
      out[page * rows * cols + idx[0] * cols + idx[1]] = values[s];
      for (let d = 0; d < nd; d++) { if (++idx[d] < dims[d]) break; idx[d] = 0; }
    }
    return out;
  }
  function matMatrix(el, little, items, skipped, forcedName, decoder) {
    const subs = matElements(el.data, little, 0, el.data.length);
    if (subs.length < 3) return;
    const flags = matNumbers(subs[0], little), cls = Number(flags[0]) & 0xff, complex = !!(Number(flags[0]) & 0x800), logical = !!(Number(flags[0]) & 0x200);
    const dims = Array.from(matNumbers(subs[1], little), Number);
    const name = forcedName || decoder.decode(subs[2].data).replace(/\0+$/, "") || "unnamed";
    const count = dims.reduce((a, b) => a * b, 1);
    if (cls === 2) {
      const width = Number(matNumbers(subs[3], little)[0]), raw = subs[4] ? subs[4].data : new Uint8Array(), fields = [];
      for (let i = 0; i * width < raw.length; i++) fields.push(decoder.decode(raw.subarray(i * width, (i + 1) * width)).replace(/\0.*$/s, ""));
      let k = 5;
      for (let e = 0; e < count; e++) for (const f of fields) { const sub = subs[k++]; if (sub && sub.type === 14) matMatrix(sub, little, items, skipped, name + (count > 1 ? "(" + (e + 1) + ")" : "") + "." + f, decoder); }
      return;
    }
    if (cls === 1) {
      for (let e = 0; e < count; e++) { const sub = subs[3 + e]; if (sub && sub.type === 14) matMatrix(sub, little, items, skipped, name + "{" + (e + 1) + "}", decoder); }
      return;
    }
    if (!MAT_CLASS[cls] || cls === 3 || cls === 5) { skipped.push(name + " (" + (MAT_CLASS[cls] || "class " + cls) + ")"); return; }
    const label = name;
    if (!subs[3]) return;
    if (cls === 4) {
      const codes = matNumbers(subs[3], little), rows = dims[0] || 0, cols = rows ? Math.floor(codes.length / rows) : 0, lines = [];
      for (let r = 0; r < rows; r++) { let s = ""; for (let c = 0; c < cols; c++) s += String.fromCodePoint(Number(codes[r + c * rows]) || 32); lines.push(s.replace(/\s+$/, "")); }
      items.push({ kind: "table", id: "mat:" + label, name: label, label: label + " · text", rowCount: lines.length, read: async () => ({ fields: ["text"], rows: lines.map((text) => ({ text })), totalRows: lines.length }) });
      return;
    }
    const notes = [];
    const parts = [[matToClass(matNumbers(subs[3], little), cls, notes), complex ? " (real part)" : ""]];
    if (complex && subs[4]) parts.push([matToClass(matNumbers(subs[4], little), cls, notes), " (imaginary part)"]);
    parts.forEach(([raw, suffix], partIndex) => {
      if (raw.length < count) { skipped.push(label + suffix + " (data shorter than its size)"); return; }
      let shape = dims.slice(), names;
      if (shape.length === 2 && (shape[0] === 1 || shape[1] === 1)) { shape = [count]; names = ["index"]; }
      else { names = dims.slice(2).map((_, i) => "dim" + (dims.length - i)).concat(["row", "column"]); shape = dims.slice(2).reverse().concat([dims[0], dims[1]]); }
      const id = "mat:" + label + (partIndex ? ":imag" : "");
      items.push({ kind: "dataset", id, name: label.replace(/[^\w.-]+/g, "_") + (partIndex ? "_imag" : complex ? "_real" : ""), label: label + suffix, shape, dims: names, dtype: MAT_CLASS[cls] + (logical ? " (logical)" : ""), units: "", attrs: { matlabClass: MAT_CLASS[cls], matlabSize: dims.join("×"), complex, logical }, read: async () => {
        const values = shape.length > 1 ? matRowMajor(raw, dims) : raw;
        return { values, shape, dims: names, coords: shape.map((len) => Array.from({ length: len }, (_, i) => i + 1)), notes: notes.concat(["Row and column numbers start at 1, as in MATLAB."]) };
      } });
    });
  }
  async function matScience(file) {
    if (file.size > MAX_SCIENCE_BYTES) throw new Error("MAT-files over 400 MB are too large for this browser tab. Use MATLAB, Octave or scipy.io.loadmat.");
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (bytes.length < 136) return null;
    const mark = String.fromCharCode(bytes[126], bytes[127]);
    if (mark !== "IM" && mark !== "MI") return null;
    const little = mark === "IM", decoder = new TextDecoder("utf-8"), items = [], skipped = [];
    let top;
    try { top = matElements(bytes, little, 128, bytes.length); } catch (_) { return null; }
    for (const el of top) {
      try {
        if (el.type === 15) {
          await loadScript(LIB.fflate, () => !!window.fflate);
          const inner = window.fflate.unzlibSync(el.data);
          for (const sub of matElements(inner, little, 0, inner.length)) if (sub.type === 14) matMatrix(sub, little, items, skipped, null, decoder);
        } else if (el.type === 14) matMatrix(el, little, items, skipped, null, decoder);
      } catch (err) { skipped.push("one variable could not be read (" + ((err && err.message) || err) + ")"); }
    }
    const header = decoder.decode(bytes.subarray(0, 116)).replace(/\0+$/, "").trim();
    return { format: "MATLAB MAT-file", headerText: header, metadata: { header, variables: items.map((i) => ({ name: i.label, class: i.attrs ? i.attrs.matlabClass : "char", size: i.attrs ? i.attrs.matlabSize : null })), skipped }, items, skipped };
  }

  async function ccsdsScience(file) {
    if (file.size < 7 || file.size > MAX_SCIENCE_BYTES) return null;
    const bytes = new Uint8Array(await file.arrayBuffer()), packets = [];
    let o = 0;
    while (o + 6 <= bytes.length && packets.length < 2_000_000) {
      const w0 = (bytes[o] << 8) | bytes[o + 1], w1 = (bytes[o + 2] << 8) | bytes[o + 3], len = ((bytes[o + 4] << 8) | bytes[o + 5]) + 1;
      if ((w0 >> 13) !== 0 || o + 6 + len > bytes.length) break;
      packets.push({ offset: o, version: w0 >> 13, type: (w0 >> 12) & 1 ? "TC" : "TM", secondaryHeader: !!((w0 >> 11) & 1), apid: w0 & 0x7ff, sequenceFlags: ["continuation", "first", "last", "standalone"][(w1 >> 14) & 3], sequenceCount: w1 & 0x3fff, dataLength: len });
      o += 6 + len;
    }
    if (packets.length < 2 || o < bytes.length * 0.9) return null;
    const apids = {}; packets.forEach((p) => { apids[p.apid] = (apids[p.apid] || 0) + 1; });
    return { format: "CCSDS Space Packets", metadata: { packets: packets.length, bytesParsed: o, trailingBytes: bytes.length - o, packetsPerApid: apids }, items: [{ kind: "table", id: "ccsds", name: baseName(file), label: "Packet headers", rowCount: packets.length, read: async () => ({ fields: ["offset", "version", "type", "secondaryHeader", "apid", "sequenceFlags", "sequenceCount", "dataLength", "dataHex"], rows: packets.map((p) => Object.assign({}, p, { dataHex: Array.from(bytes.subarray(p.offset + 6, p.offset + 6 + Math.min(p.dataLength, 64)), (b) => b.toString(16).padStart(2, "0")).join("") + (p.dataLength > 64 ? "…" : "") })), totalRows: packets.length }) }] };
  }

  /* Show what was found in the viewer, so people see what they can convert. */
  function renderScienceSummary(sci, heading) {
    if (!sci) return;
    const items = sci.items || [];
    if (heading) { if (typeof heading === "string") addHeading(heading, ""); else addHeading(heading.title, heading.note); }
    if (items.length) {
      addTable(items.map((it) => [it.label, it.kind === "table" ? "Table" : "Array", it.kind === "table" ? (it.rowCount != null ? Number(it.rowCount).toLocaleString() + " rows" : "") : (it.shape || []).join(" × "), it.kind === "table" ? "" : (it.dims || []).join(", "), it.units || ""]), ["Name", "Kind", "Size", "Dimensions", "Units"], "Pick one under “Data to convert” on the left, then choose a file type.");
    } else addNotice("No convertible arrays or tables were found in this file. Its headers can still be exported as JSON.", "warn");
    (sci.notes || []).forEach((n) => addNotice(n, "warn"));
  }

  /* A quick colour preview of the selected 2-D dataset, drawn from the full array. */
  async function renderSciencePreview(item, host) {
    if (!item || item.kind === "table" || item.numeric === false || !item.shape || item.shape.length < 2) return;
    const w = item.shape[item.shape.length - 1], h = item.shape[item.shape.length - 2];
    if (w * h > 25_000_000) return;
    const data = await readScienceItem(item);
    const SC = window.SpaceConvert, range = SC.displayRange(data.values, 0, w * h);
    if (range.empty) return;
    const scale = Math.min(1, 1200 / w, 1200 / h), cw = Math.max(1, Math.round(w * scale)), ch = Math.max(1, Math.round(h * scale));
    const canvas = document.createElement("canvas"); canvas.width = cw; canvas.height = ch; canvas.className = "viewer-science-canvas";
    const ctx = canvas.getContext && canvas.getContext("2d");
    if (!ctx || !ctx.createImageData) return;
    const full = SC.planeToRgba(data.values, w, h, 0, range, { colormap: "viridis", flipY: !!item.flipY }), img = ctx.createImageData(cw, ch);
    for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) { const sx = Math.min(w - 1, Math.floor(x / scale)), sy = Math.min(h - 1, Math.floor(y / scale)), s = (sy * w + sx) * 4, d = (y * cw + x) * 4; img.data[d] = full[s]; img.data[d + 1] = full[s + 1]; img.data[d + 2] = full[s + 2]; img.data[d + 3] = full[s + 3]; }
    ctx.putImageData(img, 0, 0);
    const frame = document.createElement("figure"); frame.className = "viewer-image-frame viewer-science-preview";
    const cap = document.createElement("figcaption"); cap.textContent = item.label + " · " + w + " × " + h + (item.shape.length > 2 ? " · first plane" : "") + " · range " + niceNumber(range.low) + " to " + niceNumber(range.high) + (item.units ? " " + item.units : "");
    frame.append(canvas, cap);
    (host || stage()).append(frame);
    return canvas;
  }

  async function convertFile(target) {
    const file=activeFile;
    if(!file || !target) return;
    $("#viewerConvert").disabled=true; status("Preparing "+target+" locally…");
    try {
      let blob,name;
      if(target.startsWith("sci-")) {
        const result=await scienceExport(target);
        downloadBlob(result.blob,result.name);
        status("Created "+result.name+" ("+formatBytes(result.blob.size)+(result.note?", "+result.note:"")+"). The original file was not changed.","success");
        return;
      }
      if(target==="zip") {
        if(file.size>MAX_CONVERT_BYTES) throw new Error("ZIP packaging is limited to 100 MB in the browser.");
        await loadScript(LIB.fflate,()=>!!window.fflate);
        const bytes=new Uint8Array(await file.arrayBuffer());
        const cleanName=file.name.replace(/^[/\\]+/,"").replace(/\.\./g,"_")||"data.bin";
        const packed=window.fflate.zipSync({[cleanName]:bytes},{level:1});
        blob=new Blob([packed],{type:"application/zip"});name=file.name+".zip";
      } else if(target==="decompress") {
        if(!activeDecompressedBytes) throw new Error("Decompression payload is not available. Reload the compressed file first.");
        blob=new Blob([activeDecompressedBytes]);name=file.name.replace(/\.(gz|bz2)$/i,"")||"decompressed.bin";
      } else if(target==="report-json") {
        const signature=await readHead(file,64);
        const report={
          generatedAt:new Date().toISOString(),
          source:{name:file.name,extension:extOf(file)||null,mimeType:file.type||null,sizeBytes:file.size,lastModified:file.lastModified?new Date(file.lastModified).toISOString():null},
          viewer:{mode:currentPreview.type||"unknown",previewText:currentPreview.text?safeText(currentPreview.text).slice(0,12000):null,tableColumns:currentPreview.headers||null,previewRows:currentPreview.rows?currentPreview.rows.slice(0,100):null,archiveEntryPaths:currentPreview.entries?Object.keys(currentPreview.entries).slice(0,1000):null},
          formatRegistry:activeFormatRecord?{name:activeFormatRecord.name,group:activeFormatRecord.group,uses:activeFormatRecord.uses,validation:activeFormatRecord.validation,docs:activeFormatRecord.docs,tool:activeFormatRecord.tool}:null,
          signature:{firstBytesHex:Array.from(signature).map((v)=>v.toString(16).padStart(2,"0")).join(" "),firstBytesAscii:Array.from(signature).map((v)=>v>=32&&v<127?String.fromCharCode(v):".").join("")},
          note:"Identification report only. A matching extension or signature is not proof of standards compliance, data integrity, scientific calibration or provenance."
        };
        blob=new Blob([JSON.stringify(report,null,2)],{type:"application/json;charset=utf-8"});
        name=file.name+".space-report.json";
      } else if(target==="pdf-text") {
        if(!currentPreview.pdf) throw new Error("Open the PDF in the viewer before extracting text.");
        const pdf=currentPreview.pdf;
        const pageLimit=Math.min(pdf.numPages,250);
        const chunks=[];
        for(let p=1;p<=pageLimit;p++){
          const page=await pdf.getPage(p);
          const content=await page.getTextContent();
          chunks.push("----- PAGE "+p+" -----\n"+content.items.map((item)=>item.str||"").join(" "));
        }
        if(pdf.numPages>pageLimit)chunks.push("\n[TRUNCATED: only the first "+pageLimit+" pages were extracted by the browser safety limit]");
        blob=new Blob([chunks.join("\n\n")],{type:"text/plain;charset=utf-8"});
        name=file.name.replace(/\.pdf$/i,"")+".txt";
      } else if (target === "mesh-stl" || target === "mesh-obj") {
        if(currentPreview.type!=="mesh3d" || !currentPreview.object) throw new Error("Load an STL, OBJ or PLY mesh before exporting another mesh format.");
        const exporterUrl=target==="mesh-stl"?MODULES.stlExporter:MODULES.objExporter;
        const exporterModule=await importModule(exporterUrl);
        const exporter=target==="mesh-stl"?new exporterModule.STLExporter():new exporterModule.OBJExporter();
        const exported=target==="mesh-stl"?exporter.parse(currentPreview.object,{binary:true}):exporter.parse(currentPreview.object);
        blob=new Blob([exported],{type:target==="mesh-stl"?"model/stl":"text/plain;charset=utf-8"});
        name=file.name.replace(/\.[^.]+$/,"")+(target==="mesh-stl"?".stl":".obj");
      } else if(["fits-table-csv","fits-table-json","fits-table-xlsx"].includes(target)) {
        const rows=currentPreview.type==="fits"&&currentPreview.fitsRows?currentPreview.fitsRows:[];
        const fields=currentPreview.type==="fits"&&currentPreview.fitsFields?currentPreview.fitsFields:[];
        if(!rows.length||!fields.length)throw new Error("No parsed FITS table sample is available to export.");
        const base=file.name.replace(/\.[^.]+$/,"");
        if(target==="fits-table-json") {
          blob=new Blob([JSON.stringify({hdu:currentPreview.fitsTableHdu,totalRowsSampled:rows.length,fields:fields,rows:rows},null,2)],{type:"application/json;charset=utf-8"});
          name=base+".hdu-table.sample.json";
        } else if(target==="fits-table-xlsx") {
          await loadScript(LIB.sheet,()=>!!window.XLSX);
          const workbook=window.XLSX.utils.book_new(),sheet=window.XLSX.utils.json_to_sheet(rows,{header:fields});
          window.XLSX.utils.book_append_sheet(workbook,sheet,"FITS table sample");
          blob=new Blob([window.XLSX.write(workbook,{bookType:"xlsx",type:"array"})],{type:"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"});
          name=base+".hdu-table.sample.xlsx";
        } else {
          await loadScript(LIB.papa,()=>!!window.Papa);
          const csv=window.Papa.unparse({fields:fields,data:rows.map((row)=>fields.map((field)=>row[field]))},{newline:"\r\n"});
          blob=new Blob([csv],{type:"text/csv;charset=utf-8"});
          name=base+".hdu-table.sample.csv";
        }
      } else if(["points-csv","points-json","points-ply"].includes(target)) {
        const points=currentPreview.type==="pointcloud"?currentPreview.points:[];
        if(!points.length)throw new Error("No point-cloud sample is available to export.");
        if(target==="points-json") {
          blob=new Blob([JSON.stringify({format:extOf(file).replace(/^\./,""),sampleOnly:true,totalPoints:currentPreview.totalPoints,exportedPoints:points.length,bounds:currentPreview.bounds,points:points},null,2)],{type:"application/json;charset=utf-8"});
          name=file.name.replace(/\.[^.]+$/,"")+".sample.json";
        } else if(target==="points-ply") {
          const lines=["ply","format ascii 1.0","comment SPACE point-cloud sample; not full source export","element vertex "+points.length,"property double x","property double y","property double z","property double intensity","property uchar classification","end_header"];
          points.forEach((p)=>lines.push([p.x,p.y,p.z,p.intensity==null?0:p.intensity,p.classification==null?0:p.classification].join(" ")));
          blob=new Blob([lines.join("\n")+"\n"],{type:"application/octet-stream"});
          name=file.name.replace(/\.[^.]+$/,"")+".sample.ply";
        } else {
          await loadScript(LIB.papa,()=>!!window.Papa);
          const fields=["x","y","z","intensity","classification"];
          const content=window.Papa.unparse({fields,data:points.map((p)=>fields.map((field)=>p[field]==null?"":p[field]))},{newline:"\r\n"});
          blob=new Blob([content],{type:"text/csv;charset=utf-8"});
          name=file.name.replace(/\.[^.]+$/,"")+".sample.csv";
        }
      } else if(["zarr-csv","zarr-json","zarr-xlsx"].includes(target)) {
        const rows=currentPreview.type==="zarr"?currentPreview.rows:[],fields=currentPreview.type==="zarr"?currentPreview.headers:[];
        if(!rows.length||!fields.length)throw new Error("No Zarr sample values are available to export.");
        if(target==="zarr-json") {
          blob=new Blob([JSON.stringify({shape:currentPreview.shape,dtype:currentPreview.dtype,attributes:currentPreview.attributes,columns:fields,rows:rows},null,2)],{type:"application/json;charset=utf-8"});
          name=file.name.replace(/\.zip$/i,"")+".sample.json";
        } else if(target==="zarr-xlsx") {
          await loadScript(LIB.sheet,()=>!!window.XLSX);
          const workbook=window.XLSX.utils.book_new(),sheet=window.XLSX.utils.json_to_sheet(rows,{header:fields});
          window.XLSX.utils.book_append_sheet(workbook,sheet,"Zarr sample");
          blob=new Blob([window.XLSX.write(workbook,{bookType:"xlsx",type:"array"})],{type:"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"});
          name=file.name.replace(/\.zip$/i,"")+".sample.xlsx";
        } else {
          await loadScript(LIB.papa,()=>!!window.Papa);
          const content=window.Papa.unparse({fields:fields,data:rows.map((row)=>fields.map((field)=>row[field]))},{newline:"\r\n"});
          blob=new Blob([content],{type:"text/csv;charset=utf-8"});
          name=file.name.replace(/\.zip$/i,"")+".sample.csv";
        }
      } else if(["sql-csv","sql-tsv","sql-json","sql-xlsx"].includes(target)) {
        const rows=currentPreview.type==="sqlite"?currentPreview.rows:[],fields=currentPreview.type==="sqlite"?currentPreview.headers:[];
        if(!rows.length||!fields.length)throw new Error("Run a SELECT query that returns rows before exporting the SQLite query result.");
        if(target==="sql-json") {
          blob=new Blob([JSON.stringify(rows,null,2)],{type:"application/json;charset=utf-8"});
          name=file.name.replace(/\.[^.]+$/,"")+"-query.json";
        } else if(target==="sql-xlsx") {
          await loadScript(LIB.sheet,()=>!!window.XLSX);
          const wb=window.XLSX.utils.book_new(),sheet=window.XLSX.utils.json_to_sheet(rows,{header:fields});
          window.XLSX.utils.book_append_sheet(wb,sheet,"Query");
          blob=new Blob([window.XLSX.write(wb,{bookType:"xlsx",type:"array"})],{type:"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"});
          name=file.name.replace(/\.[^.]+$/,"")+"-query.xlsx";
        } else {
          await loadScript(LIB.papa,()=>!!window.Papa);
          const delimiter=target==="sql-tsv"?"\t":",";
          const text=window.Papa.unparse({fields:fields,data:rows.map((row)=>fields.map((field)=>row[field]))},{delimiter:delimiter,newline:"\r\n"});
          blob=new Blob([text],{type:target==="sql-tsv"?"text/tab-separated-values;charset=utf-8":"text/csv;charset=utf-8"});
          name=file.name.replace(/\.[^.]+$/,"")+(target==="sql-tsv"?"-query.tsv":"-query.csv");
        }
      } else if(target==="shape-geojson") {
        const data=currentPreview.value;
        if(!data || !["FeatureCollection","Feature"].includes(data.type))throw new Error("Load a GeoJSON file or a ZIP containing a shapefile first.");
        blob=new Blob([JSON.stringify(data,null,2)],{type:"application/geo+json;charset=utf-8"});
        name=file.name.replace(/\.zip$/i,"").replace(/\.[^.]+$/,"")+".geojson";
      } else if(target==="geojson-csv") {
        const parsed=currentPreview.type==="geojson" && currentPreview.value ? currentPreview.value : JSON.parse(await file.text());
        const features=parsed.type==="FeatureCollection"?(parsed.features||[]):parsed.type==="Feature"?[parsed]:[];
        const rows=features.map((feature)=>Object.assign({geometry:JSON.stringify(feature.geometry||null)},feature.properties||{}));
        if(!rows.length)throw new Error("No GeoJSON features were available to export.");
        await loadScript(LIB.papa,()=>!!window.Papa);
        const fields=Array.from(new Set(rows.flatMap((row)=>Object.keys(row))));
        blob=new Blob([window.Papa.unparse({fields:fields,data:rows.map((row)=>fields.map((key)=>row[key]))})],{type:"text/csv;charset=utf-8"});
        name=file.name.replace(/\.[^.]+$/,"")+".csv";
      } else if(["png","jpeg","webp","pdf-png","pdf-jpeg"].includes(target)) {
        let canvas=currentPreview.canvas;
        if(!canvas && currentPreview.image) canvas=await imageToCanvas(file);
        if(!canvas && (currentPreview.type==="image" || /\.(png|jpe?g|webp|gif|bmp|avif|svg)$/i.test(file.name))) canvas=await imageToCanvas(file);
        if(!canvas) throw new Error("A pixel canvas is not available for this input. Re-render the image / PDF / science raster first.");
        const mime=(target==="jpeg"||target==="pdf-jpeg")?"image/jpeg":target==="webp"?"image/webp":"image/png";
        const result=await new Promise((resolve)=>canvas.toBlob(resolve,mime,mime==="image/jpeg"?0.92:0.94));
        if(!result) throw new Error("This browser could not encode the selected image format.");
        blob=result;name=file.name.replace(/\.[^.]+$/,"")+(mime==="image/jpeg"?".jpg":mime==="image/webp"?".webp":".png");
        if(currentPreview.type==="pdf") name=file.name.replace(/\.pdf$/i,"")+"-page-"+currentPreview.page+(mime==="image/jpeg"?".jpg":".png");
        if(canvas.width>=8192||canvas.height>=8192) status("Image was encoded with an 8,192 px browser-memory limit. The original is unchanged.");
      } else if(["csv","tsv","json","xlsx","yaml","xml","json-pretty","json-min","text"].includes(target)) {
        let output="",mime="text/plain;charset=utf-8",ext=target;
        const sourceExt=extOf(file);
        if(target==="text") { output=await file.text();ext="txt"; }
        else if(target==="json-pretty" || target==="json-min") {
          const val=JSON.parse(await file.text());output=JSON.stringify(val,null,target==="json-pretty"?2:0);mime="application/json;charset=utf-8";ext="json";
        } else if(target==="json" || target==="yaml" || target==="xml") {
          let value;
          if(sourceExt===".csv"||sourceExt===".tsv"||sourceExt===".tab") {
            const parsed=await parseTableFile(file);
            value=parsed.rows;
          } else if(sourceExt===".xlsx"||sourceExt===".xls"||sourceExt===".xlsm"||sourceExt===".xlsb"||sourceExt===".ods") {
            value=await parseFileValue(file);
          } else if(sourceExt===".xml"||sourceExt===".gml"||sourceExt===".kml"||sourceExt===".gpx"||sourceExt===".pvl") {
            const doc=new DOMParser().parseFromString(await file.text(),"application/xml");
            if(doc.querySelector("parsererror")) throw new Error("Input XML is malformed and cannot be converted.");
            value=xmlToObject(doc.documentElement);
          } else value=await parseFileValue(file);
          if(value && !Array.isArray(value) && Array.isArray(value.rows) && Array.isArray(value.fields)) value=value.rows;
          if(target==="json") {output=JSON.stringify(value,null,2);mime="application/json;charset=utf-8";ext="json";}
          else if(target==="yaml") {await loadScript(LIB.yaml,()=>!!window.jsyaml);output=window.jsyaml.dump(value,{noRefs:true,lineWidth:110});mime="text/yaml;charset=utf-8";ext="yaml";}
          else {output='<?xml version="1.0" encoding="UTF-8"?>\n'+objectToXml(value,"root");mime="application/xml;charset=utf-8";ext="xml";}
        } else {
          const parsed=await parseFileValue(file);
          let rows,fields;
          if(parsed && parsed.rows && parsed.fields) {rows=parsed.rows;fields=parsed.fields;}
          else {rows=asRecords(parsed);fields=Array.from(new Set(rows.flatMap((r)=>Object.keys(r))));}
          if(target==="xlsx") {
            await loadScript(LIB.sheet,()=>!!window.XLSX);
            const workbook=window.XLSX.utils.book_new();
            const sheet=window.XLSX.utils.json_to_sheet(rows,{header:fields});
            window.XLSX.utils.book_append_sheet(workbook,sheet,"Export");
            const data=window.XLSX.write(workbook,{bookType:"xlsx",type:"array"});
            blob=new Blob([data],{type:"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"});
            name=file.name.replace(/\.[^.]+$/,"")+".xlsx";
          } else {
            await loadScript(LIB.papa,()=>!!window.Papa);
            output=window.Papa.unparse({fields:fields,data:rows.map((row)=>fields.map((f)=>row[f]) )},{delimiter:target==="tsv"?"\t":",",newline:"\r\n"});
            mime=target==="tsv"?"text/tab-separated-values;charset=utf-8":"text/csv;charset=utf-8";ext=target;
          }
        }
        if(target!=="xlsx") { blob=new Blob([output],{type:mime});name=file.name.replace(/\.[^.]+$/,"")+"."+ext; }
      } else {
        throw new Error("This conversion is not implemented for this input type. The viewer keeps the original untouched.");
      }
      downloadBlob(blob,name);
      status("Created "+name+" ("+formatBytes(blob.size)+"). Original file was not changed.","success");
    } catch(err) {
      status((err && err.message) || String(err),"error");
    } finally {
      $("#viewerConvert").disabled=false;
    }
  }
  function downloadBlob(blob,name) {
    const url=URL.createObjectURL(blob),a=document.createElement("a");
    a.href=url;a.download=name||"space-output";a.rel="noopener";document.body.append(a);a.click();a.remove();
    setTimeout(()=>URL.revokeObjectURL(url),1500);
  }
  async function copyPreview() {
    const value=currentPreview.text || (currentPreview.rows ? window.SpaceConvert.toJSON(currentPreview.rows) : "");
    if(!value){status("This viewer does not expose text to copy.","warn");return;}
    try { await navigator.clipboard.writeText(value); status("Preview text copied to clipboard.","success"); }
    catch (_) { status("Clipboard access is blocked by this browser. Select and copy the visible text instead.","warn"); }
  }
  async function loadZarrFolder(fileList) {
    const files=Array.from(fileList||[]);
    if(!files.length)return;
    if(files.length>MAX_ARCHIVE_ENTRIES)throw new Error("Zarr directory contains more than "+MAX_ARCHIVE_ENTRIES+" files; create a Zarr ZIP archive and retry.");
    const total=files.reduce((sum,file)=>sum+file.size,0);
    if(total>MAX_CONVERT_BYTES)throw new Error("Zarr directory is larger than the 100 MB browser limit. Use a ZIP of a smaller sample or the provider's native Zarr reader.");
    const firstPath=files[0].webkitRelativePath||files[0].name;
    const root=firstPath.split("/").filter(Boolean)[0]||"local.zarr";
    const entries={};
    let readTotal=0;
    for(const file of files) {
      const path=(file.webkitRelativePath||file.name).replace(/^\/+/,"").replace(/(^|\/)\.\.(?=\/|$)/g,"");
      if(!path)continue;
      const bytes=new Uint8Array(await file.arrayBuffer());
      entries[path]=bytes;readTotal+=bytes.byteLength;
      if(readTotal>MAX_CONVERT_BYTES)throw new Error("Loaded Zarr directory passed the 100 MB safety limit.");
    }
    if(!Object.keys(entries).some((path)=>/(^|\/)(\.zarray|zarr\.json)$/.test(path)))throw new Error("The selected folder does not contain Zarr v2 (.zarray) or Zarr v3 (zarr.json) array metadata.");
    await loadScript(LIB.fflate,()=>!!window.fflate);
    const packed=window.fflate.zipSync(entries,{level:0});
    if(packed.byteLength>MAX_CONVERT_BYTES)throw new Error("The ZIP container for this Zarr directory exceeds 100 MB. Zip the store externally and retry with a smaller dataset.");
    const storeName=/\.zarr$/i.test(root)?root:root+".zarr";
    const zipped=new File([packed],storeName+".zip",{type:"application/zip",lastModified:Date.now()});
    $("#viewerFolder").value="";
    await renderFile(zipped);
  }
  function resetViewer() {
    clearStage();activeFile=null;$("#viewerFile").value="";$("#viewerFolder").value="";$("#viewerFileName").textContent="No file selected";
    $("#viewerFileMeta").textContent="Files stay in this browser tab";$("#viewerDetected").textContent="Ready for a file";
    $("#viewerTarget").replaceChildren(new Option("Choose a conversion…",""));$("#viewerConvert").disabled=true;
    $("#viewerOriginal").disabled=true;$("#viewerOriginal").textContent="Download original";$("#viewerCopy").disabled=true;if($("#viewerInspect"))$("#viewerInspect").disabled=true;$("#viewerSheet").classList.add("hidden");hideScienceSelect();
    stage().innerHTML='<div class="viewer-empty"><span>✳</span><h3>Ready for your data</h3><p>Choose a file above. SPACE will select an appropriate viewer and list only conversions that make sense for the detected format.</p></div>';
    status("Ready. Select or drop a local file.");
  }
  function wireViewer() {
    $("#viewerFile").addEventListener("change",(e)=>{const files=Array.from(e.target.files||[]);const file=primaryOf(files);if(file)renderFile(file).catch((err)=>status(err.message,"error"));});
    $("#viewerOpenFolder").addEventListener("click",()=>$("#viewerFolder").click());
    $("#viewerFolder").addEventListener("change",(e)=>loadZarrFolder(e.target.files).catch((err)=>status(err.message,"error")));
    const drop=$("#viewerDrop");
    drop.addEventListener("dragover",(e)=>{e.preventDefault();drop.classList.add("drag-over");});
    drop.addEventListener("dragleave",()=>drop.classList.remove("drag-over"));
    drop.addEventListener("drop",(e)=>{e.preventDefault();drop.classList.remove("drag-over");const file=primaryOf(Array.from(e.dataTransfer.files||[]));if(file)renderFile(file).catch((err)=>status(err.message,"error"));});
    $("#viewerConvert").addEventListener("click",()=>convertFile($("#viewerTarget").value));
    const variable=$("#viewerVariable");
    if(variable)variable.addEventListener("change",async()=>{
      if(!activeScience)return;
      activeScience.selected=variable.value;setTargets(scienceTargets());
      const old=stage().querySelector(".viewer-science-preview");
      if(old||!currentPreview.canvas){
        try{const holder=document.createElement("div");const canvas=await renderSciencePreview(selectedScienceItem(),holder);if(old)old.replaceWith(...holder.childNodes);else if(canvas)stage().prepend(...holder.childNodes);}
        catch(err){status("Preview image could not be drawn: "+err.message,"warn");}
      }
    });
    $("#viewerReset").addEventListener("click",resetViewer);
    $("#viewerCopy").addEventListener("click",copyPreview);
    $("#viewerOriginal").addEventListener("click",()=>{if(activeFile && activeFile.isRangeSource){window.open(activeFile.url,"_blank","noopener,noreferrer");return;}if(activeFile)downloadBlob(activeFile,activeFile.name);});
    $("#openRemoteFits").addEventListener("click",openRemoteFits);
    const inspectButton=$("#viewerInspect");
    if(inspectButton)inspectButton.addEventListener("click",()=>{if(activeFile&&!activeFile.isRangeSource&&window.SpaceInspector)window.SpaceInspector.inspect(activeFile,true);});
    $("#remoteFitsUrl").addEventListener("keydown",(e)=>{if(e.key==="Enter"){e.preventDefault();openRemoteFits();}});
  }
  function downloadFromRegistry(format) {
    $("#viewerExtensionHint").textContent=format ? "Suggested type: "+format+" — choose a matching local file to open it." : "Choose a local file to open.";
    $("#viewer").scrollIntoView({behavior:"smooth",block:"start"});
    $("#viewerFile").click();
  }
  function init() {
    wireViewer();
    resetViewer();
    window.SpaceViewer={open:downloadFromRegistry,loadFile:(file)=>{companionFiles=[];return renderFile(file);},loadFiles:(files)=>{const file=primaryOf(Array.from(files||[]));return file?renderFile(file):Promise.resolve();},openRemoteFits:openRemoteFits};
  }
  if(document.readyState==="loading") document.addEventListener("DOMContentLoaded",init); else init();
})();