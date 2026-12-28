# CBCT viewer

A web viewer for dental CBCT scans. Static files only: no build step and nothing to install.

**Open it: https://pianosnake.github.io/cbct-scan-viewer/**

![An open scan: three slices through a molar and a 3D view of the jaw](images/preview.jpg)

To run it on your own computer instead:

    python3 -m http.server --bind 127.0.0.1

Run that in this folder and open http://localhost:8000.

No scan is loaded at the start. Use **Open…** or drag and drop: a J. Morita `.vol`, uncompressed
DICOM (separate slices or multi-frame), or a zip of either. Files are read inside the browser and
are not uploaded or copied anywhere.
