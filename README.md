# SPACE

A browser tool for space-science data. You can search the public NASA, Copernicus and EUMETSAT catalogues, and open the strange file formats missions use (FITS, NetCDF, HDF5, CDF, GRIB, HDF4, PDS4, Zarr, Parquet, point clouds, CAD meshes and more) right in the page.

Live: https://theraghavraman.github.io/space/

## What's in it

- A file viewer. Drop in a file and it picks the right one:
  - images, PDF, tables, JSON/XML/YAML
  - GeoTIFF
  - FITS headers, images and table samples
  - NetCDF and HDF5 trees
  - CDF, GRIB, HDF4, PDS4 and JPEG 2000 science files
  - Zarr arrays
  - Parquet and Arrow
  - SQLite (read-only queries)
  - GeoJSON, KML and GPX
  - LAS/LAZ point clouds
  - 3D meshes: STL, OBJ, PLY, glTF and others
  - STEP/IGES CAD (triangulated)
  - ZIP and TAR archives

  For anything it can't decode, it shows a hex view and points you to the right official tool.
- A converter that turns space science files into everyday files: CSV, Excel (XLSX), JSON and PNG. It also keeps the simpler conversions between related formats, like image formats, CSV/JSON/YAML, mesh formats, KML or Shapefile to GeoJSON, and SQLite query results to CSV or XLSX.
- Live catalogue search against NASA CMR, the Copernicus Data Space STAC API and EUMETSAT's browse API.
- Notes on about 60 format families used in astronomy, planetary science, Earth observation and telemetry.
- Links to the official archives (NASA, ESA, ISRO, JAXA, CNSA, NOAA and others) and to the official validators and readers.

## Using it

- Drop a file anywhere on the page to open it in the viewer.
- Press `/` to jump to the format search, and Ctrl+Enter (⌘+Enter on a Mac) to run a SQLite query.
- The sun/moon button switches between dark and light themes. Your choice is remembered.
- Search runs only for the three live catalogues. The other archives are listed as official portals with a direct link.
- "Check signature" in the viewer, or the integrity checker, reads a file's first bytes, checks them against the extension and shows its SHA-256.

## What changed in 0.4

- The converter now also reads CDF, GRIB 1 and 2, HDF4, JPEG 2000, tile-compressed FITS (`.fz`) and PDS4, and turns them into CSV, Excel, JSON and PNG.
- PDS4: open the XML label and its data file together. If you open only the label, the viewer names the data file it needs and lets you add it.
- Each new reader was checked value by value against the standard tools (cdflib and the CDF library, ecCodes, pyhdf, astropy, OpenJPEG/Pillow and pds4_tools).

## What changed in 0.3

- The converter now turns NetCDF, HDF5, FITS, GeoTIFF, Parquet, Arrow, Zarr, MATLAB, PDS3, VICAR, ISIS, ICARTT, VOTable, SPICE text kernels and CCSDS packets into CSV, Excel, JSON and PNG, using every row and value instead of a 250-row sample.
- Fixed: NetCDF sizes showed bytes instead of values, JSON export crashed on 64-bit integers, compressed Feather and Parquet files failed to open, and GeoTIFF no-data pixels flattened the preview.

## What changed in 0.2

- Fixed: wrong file names on exports, broken Windows line endings in FITS table CSV exports, a crash when exporting JSON points, a wrong page count note on long PDFs, SQLite results opening outside the query box, and a duplicate check in the signature reader.
- Search: a search can't run twice at once, shows loading cards and timing, offers example queries, and caches Copernicus and EUMETSAT collection lists.
- Formats: live counts, a clear filters button, and "show more" with totals.
- Tools: install commands get copy buttons.
- Archives: filter by country, and jump straight to search for live catalogues.
- Integrity checker: plain verdicts (looks OK, review, problem found), empty file and broken JSON/XML detection, copyable hash.
- Page: light theme, highlighted menu item for the section on screen, back to top button, keyboard support for the drop zones and menu, and better mobile layout.

## Converting space data files

Open a file in the viewer. When it holds several variables, tables or bands, pick one under "Data to convert", then pick a format under "Convert to".

| You open | You can get |
| --- | --- |
| NetCDF 3 and NetCDF-4 (`.nc`, `.nc4`) | Each variable as CSV (one row per value, with time, lat and lon columns), a CSV grid, Excel, JSON, and PNG images. Scale factor, offset, fill values and CF time units are applied, so times come out as dates. |
| HDF5 (`.h5`, `.hdf5`, `.he5`, MATLAB v7.3) | Each dataset as CSV, Excel, JSON or PNG, plus all attributes as JSON. |
| FITS (`.fits`, `.fit`, `.fts`, `.evt`, `.lc`, `.pha` and others) | Images as PNG (flipped the way DS9 shows them), CSV, Excel or JSON. Tables as CSV, Excel, JSON or TSV, every row. All headers as text or JSON. BSCALE, BZERO, BLANK and column scaling are applied. |
| GeoTIFF / COG | Each band as CSV with lat/lon (or x/y) columns, Excel, JSON or PNG. No-data pixels are left empty. |
| Parquet, Arrow, Feather | Every row as CSV, Excel, JSON or TSV. Compressed files (Snappy, gzip, ZSTD, LZ4, Brotli) work. Timestamps come out as dates. |
| Zarr (zipped store) | Each array as CSV, Excel, JSON or PNG, using `_ARRAY_DIMENSIONS` names. |
| MATLAB `.mat` (v5 to v7) | Numeric, logical and text variables, including ones inside structs and cells. Complex arrays give a real and an imaginary part. |
| PDS3, VICAR, ISIS cubes (`.img`, `.lbl`, `.vic`, `.cub`) | The image as PNG, CSV, Excel or JSON, with scaling and missing values applied. |
| ICARTT (`.ict`), VOTable, SPICE text kernels, CCSDS packet files | A table as CSV, Excel, JSON or TSV. |
| CDF (`.cdf`, NASA CDF 2.x and 3.x, compressed or not) | Each variable as CSV, Excel, JSON or PNG. EPOCH, EPOCH16 and TT2000 times come out as dates, and FILLVAL values are left empty. |
| GRIB 1 and GRIB 2 (`.grb`, `.grib`, `.grib2`) | Each message as CSV with lat/lon columns, Excel, JSON or PNG. Simple, complex, PNG and JPEG 2000 packing and bitmaps are handled. |
| HDF4 (`.hdf`, `.h4`, HDF-EOS2) | Each scientific dataset as CSV, Excel, JSON or PNG, with its attributes. Deflate and RLE compression and chunked data work. |
| Tile-compressed FITS (`.fits.fz`, `.fz`) | The image as PNG, CSV, Excel or JSON. RICE, GZIP, PLIO and HCOMPRESS tiles, and quantized float images, are decoded. |
| JPEG 2000 (`.jp2`, `.j2k`) | The image as PNG, CSV, Excel or JSON at full bit depth, with lat/lon when the file has GeoJP2 or GML georeferencing. |
| PDS4 (`.xml` label with its `.dat`, `.img`, `.tab` or `.csv` data) | Arrays as PNG, CSV, Excel or JSON, and tables as CSV, Excel, JSON or TSV. Scaling and special constants (missing, invalid, saturated) are applied. |

A 3-D array (for example time × lat × lon) gives one PNG per time step in a ZIP, and one Excel sheet per time step. "Everything → ZIP" bundles every variable at once. The original file is never changed or uploaded.

## Large FITS files

FITS files over 100 MB are read in pieces instead of being loaded whole. For a remote file, the server has to support HTTP range requests and CORS. In one test, a 900 MB image showed a thumbnail after downloading about 6 MB. The previews are scaled for display. They aren't calibrated, so don't use them for analysis.

## Running locally

It loads JSON files with `fetch()`, so serve it rather than opening the file directly:

```bash
python3 -m http.server 8000
```

On GitHub Pages it deploys from `main`, root folder.

## Limits

- This isn't a validator. Use FITSverify, PDS Validate, the SPICE toolkit and so on for real checks.
- Many previews are capped (200k points for LAS/LAZ files up to 50 MB, 48 MB of pixel data for large FITS images), but conversions use the full data.
- Conversions run in the browser tab, so files up to about 400 MB and 60 million values per variable work. Excel sheets stop at about a million rows; use CSV past that.
- Not converted yet: MATLAB sparse matrices and objects; CDF files with Huffman compression or split across several files; GRIB 1 second-order packing, spectral data and GRIB 2 run-length packing (template 5.200); HDF4 raster images (GR), Huffman, SZIP and N-bit compression, and HDF-EOS lat/lon that has to be computed; JPEG 2000 with 2 bands, 4 or more bands, or more than 16 bits; `.fz` files that store floats unquantized (`ZQUANTIZ = 'NONE'`); PDS4 encoded objects (JPEG or PNG inside the product). Use the official tools listed for each format.
- Very large JPEG 2000 images are decoded at a reduced resolution so the tab doesn't run out of memory.
- Some downloads need an account with the agency (Earthdata Login, EUMETSAT, ISRO Bhoonidhi). The site doesn't ask for or store any credentials.
- Viewer libraries (PDF.js, SheetJS, h5wasm, Three.js, fitsjs and others) are loaded from CDNs when needed. Their licenses are listed in `data/tools.json`.
