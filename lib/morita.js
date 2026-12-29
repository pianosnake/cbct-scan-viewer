// Reader for J. Morita OneVolumeViewer / i-Dixel volumes (CT_0.vol).
//
// Layout, little endian:
//   u32 length + "JmVolumeVersion=1"
//   u32 length + XML header (Shift_JIS)
//   u32 length + "CArray3D"
//   i32 xMin, xMax, yMin, yMax, zMin, zMax   (inclusive voxel bounds)
//   i16 voxels, z varying fastest, then y, then x; -32768 = outside the scanned cylinder
//
// HU = systemSlope * (A * raw + B) + systemIntercept
//
// The volume grid is turned about the vertical axis relative to the patient, and x runs the
// other way round (the grid is left-handed). Both were checked by lining up two scans of a lower
// left jaw with a DICOM scan of the same person: they fit only this way, not mirrored.
//   jaw angle  = tfInitialAngle - 125 deg   (direction of the jaw, from the left-right axis)
//   grid angle = jaw angle - 45 deg         (grid to head axes)

export const PADDING = -32768;
const RAD = Math.PI / 180;

export function isMorita(buffer) {
  return buffer.byteLength > 21 && new TextDecoder().decode(new Uint8Array(buffer, 4, 15)) === 'JmVolumeVersion';
}

export function parseMoritaHeader(buffer) {
  const dv = new DataView(buffer);
  let p = 0;
  const chunk = () => {
    const len = dv.getUint32(p, true);
    if (p + 4 + len > buffer.byteLength) throw new Error('The .vol header is damaged.');
    const s = new TextDecoder('latin1').decode(new Uint8Array(buffer, p + 4, len));
    p += 4 + len;
    return s;
  };
  if (!chunk().startsWith('JmVolumeVersion')) throw new Error('This is not a J. Morita volume.');
  const xml = chunk();
  if (chunk() !== 'CArray3D') throw new Error('Unsupported J. Morita volume layout.');
  const b = Array.from({ length: 6 }, (_, i) => dv.getInt32(p + i * 4, true));
  p += 24;

  const num = (tag, fallback) => {
    const m = xml.match(new RegExp(`<${tag} value="\\s*([^"]*)"`));
    const v = m ? parseFloat(m[1]) : NaN;
    if (Number.isFinite(v)) return v;
    if (fallback === undefined) throw new Error(`The .vol header has no ${tag}.`);
    return fallback;
  };
  const sysSlope = num('tfSystemV2HuSlope', 190);
  const initial = num('tfInitialAngleInRadian', NaN);
  const jaw = Number.isFinite(initial) ? initial / RAD - 125 : null;
  return {
    dims: [b[1] - b[0] + 1, b[3] - b[2] + 1, b[5] - b[4] + 1],
    spacing: [num('tfXGridSize'), num('tfYGridSize'), num('tfZGridSize')],
    slope: sysSlope * num('tfA'),
    intercept: sysSlope * num('tfB') + num('tfSystemV2HuIntercept', -400),
    jawAngle: jaw,
    gridAngle: jaw === null ? 0 : jaw - 45,
    kv: num('tfkvTubeVoltage', null),
    ma: num('tfmaTubeCurrent', null),
    combined: num('CombinedScans', 1), // our own tag: several scans merged into one file
    dataOffset: p,
  };
}

export function parseMorita(buffer) {
  const h = parseMoritaHeader(buffer);
  const [nx, ny, nz] = h.dims;
  const n = nx * ny * nz;
  if (h.dims.some((d) => d < 1 || d > 4096) || buffer.byteLength < h.dataOffset + n * 2) {
    throw new Error('The .vol file is incomplete.');
  }
  const src = new Int16Array(buffer.slice(h.dataOffset, h.dataOffset + n * 2));
  const data = new Int16Array(n); // x fastest
  const nxy = nx * ny;
  const B = 16; // blocked transpose keeps this cache friendly
  for (let z0 = 0; z0 < nz; z0 += B) {
    const z1 = Math.min(nz, z0 + B);
    for (let y = 0; y < ny; y++) {
      for (let x = 0; x < nx; x++) {
        const s = (x * ny + y) * nz;
        const d = y * nx + x;
        for (let z = z0; z < z1; z++) data[d + z * nxy] = src[s + z];
      }
    }
  }
  const c = Math.cos(h.gridAngle * RAD), s = Math.sin(h.gridAngle * RAD);
  return {
    kind: h.combined > 1 ? `J. Morita, ${h.combined} scans combined` : 'J. Morita',
    dims: h.dims,
    spacing: h.spacing,
    data,
    slope: h.slope,
    intercept: h.intercept,
    padding: PADDING,
    // Direction of each grid axis in patient space (+x left, +y back, +z up)
    axes: [[-c, -s, 0], [-s, c, 0], [0, 0, 1]],
    // Rotation of the two vertical planes that lines them up with the jaw
    jawRotation: h.jawAngle === null ? null : h.jawAngle - 90,
    cylinder: h.combined === 1, // a combined scan is not a single round one
    window: { center: 1000, width: 4600 },
    kv: h.kv,
    ma: h.ma,
  };
}
