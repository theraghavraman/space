# SPACE

A browser tool for space-science data. You can search the public NASA, Copernicus and EUMETSAT catalogues, and open the strange file formats missions use (FITS, NetCDF, HDF5, Zarr, Parquet, point clouds, CAD meshes and more) right in the page. Your files stay on your machine.

Live: https://theraghavraman.github.io/space/

## What's in it

- **File viewer.** Drop in a file and it picks a viewer:
  - images, PDF, tables, JSON/XML/YAML
  - GeoTIFF
  - FITS headers, images and table samples
  - NetCDF and HDF5 trees
  - Zarr arrays
  - Parquet and Arrow
  - SQLite (read-only queries)
  - GeoJSON, KML and GPX
  - LAS/LAZ point clouds
  - 3D meshes: STL, OBJ, PLY, glTF and others
  - STEP/IGES CAD (triangulated)
  - ZIP and TAR archives

  For anything it can't decode, it shows a hex view and points you to the right official tool.
- **Converter.** Simple conversions between related formats: image formats, CSV/JSON/YAML, mesh formats, KML or Shapefile to GeoJSON, SQLite query results to CSV or XLSX, and so on.
- **Mission data finder.** Live search against NASA CMR, the Copernicus Data Space STAC API and EUMETSAT's browse API.
- **Format atlas.** Notes on about 60 format families used in astronomy, planetary science, Earth observation and telemetry.
- **Agency directory and tool locker.** Links to the official archives (NASA, ESA, ISRO, JAXA, CNSA, NOAA and others) and to the official validators and readers.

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
- Many previews are capped: 250 FITS table rows, 200k points for LAS/LAZ (files up to 50 MB), 48 MB of pixel data for large FITS images.
- Some downloads need an account with the agency (Earthdata Login, EUMETSAT, ISRO Bhoonidhi). The site doesn't ask for or store any credentials.
- Viewer libraries (PDF.js, SheetJS, h5wasm, Three.js, fitsjs and others) are loaded from CDNs when needed. Their licenses are listed in `data/tools.json`.
