# CBCT viewer

A web viewer for dental cone beam computed tomography (CBCT) scans.

**Open it: https://pianosnake.github.io/cbct-scan-viewer/**

![An open scan: axial, coronal and sagittal slices with a measurement, and a 3D view of the skull](images/readme.jpg)

To run it on your own computer instead:

    python3 -m http.server --bind 127.0.0.1

Run that in this folder and open http://localhost:8000.

## Files it can open

Use **Open…** or drag and drop. Files are read inside the browser and are not uploaded anywhere.

| File | Details |
|---|---|
| J. Morita `.vol` | The `CT_0.vol` file in a scan exported with the OneVolumeViewer |
| DICOM | One file per slice (select them all, or drop the folder), or a single multi-frame file |
| `.zip` | Containing either of the above. There is no need to unzip it first |

DICOM has to be uncompressed, greyscale and evenly spaced. If a scan does not open, ask for an
"uncompressed DICOM" export.

It cannot open compressed DICOM, `.vol` files from other makers, password-protected zips, zips over
4 GB, 3D models such as STL, or ordinary images such as JPEG.
