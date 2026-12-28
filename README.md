# CBCT viewer

A web viewer for dental CBCT scans. Static files only: no build step and nothing to install.

**Open it: https://pianosnake.github.io/cbct-scan-viewer/**

![An open scan: three slices through a molar and a 3D view of the jaw](images/preview.jpg)

To run it on your own computer instead:

    python3 -m http.server --bind 127.0.0.1

Run that in this folder and open http://localhost:8000. Without `--bind 127.0.0.1`, Python shares
the whole folder with everyone on your network.

No scan is loaded at the start. Use **Open…** or drag and drop: a J. Morita `.vol`, uncompressed
DICOM (separate slices or multi-frame), or a zip of either. Files are read inside the browser and
are not uploaded or copied anywhere.

## Notes on the J. Morita format

There is no public specification. The layout, scaling and orientation in `lib/morita.js`
were worked out from a small number of sample scans, and checked against the slices the vendor's
software had saved. The left/right and front/back labels rest on that, so check them
against a known landmark before trusting them on scans of other regions or scanners.

HU values use the scale stored in the file. CBCT density is approximate by nature.
This is a viewer, not a medical device.
