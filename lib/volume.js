// Turns a parsed volume into what the GPU needs: half floats in HU, a half-size copy for
// 3D, and a coarse grid of local maxima that lets the 3D view skip empty space.
const MAX_VOXELS = 260e6;
export const BLOCK = 4;

const f32 = new Float32Array(1), u32 = new Uint32Array(f32.buffer);
export function toHalf(v) {
  f32[0] = Math.max(-65504, Math.min(65504, v));
  const x = u32[0], sign = (x >>> 16) & 0x8000, exp = ((x >>> 23) & 0xff) - 112;
  if (exp <= 0) return sign;
  const r = (exp << 10) + ((x & 0x7fffff) >> 13) + ((x >> 12) & 1);
  return sign | Math.min(r, 0x7bff);
}

// Unscanned space gets a value below air, so it stays black at every contrast setting
export const toHU = (vol, raw) => (raw === vol.padding ? -12000 : raw * vol.slope + vol.intercept);

function halve(src, [nx, ny, nz], read) {
  const d = [nx >> 1, ny >> 1, nz >> 1], out = new Float32Array(d[0] * d[1] * d[2]);
  const Y = nx, Z = nx * ny;
  let o = 0;
  for (let z = 0; z < d[2]; z++) for (let y = 0; y < d[1]; y++) {
    let i = 2 * z * Z + 2 * y * Y;
    for (let x = 0; x < d[0]; x++, i += 2) {
      out[o++] = (read[src[i] + 32768] + read[src[i + 1] + 32768] + read[src[i + Y] + 32768] + read[src[i + Y + 1] + 32768]
        + read[src[i + Z] + 32768] + read[src[i + Z + 1] + 32768] + read[src[i + Z + Y] + 32768] + read[src[i + Z + Y + 1] + 32768]) / 8;
    }
  }
  return { dims: d, data: out };
}

function blockMax(src, [nx, ny, nz]) {
  const d = [nx, ny, nz].map((n) => Math.ceil(n / BLOCK));
  const raw = new Float32Array(d[0] * d[1] * d[2]).fill(-Infinity);
  for (let z = 0, i = 0; z < nz; z++) for (let y = 0; y < ny; y++) {
    const row = ((z >> 2) * d[1] + (y >> 2)) * d[0];
    for (let x = 0; x < nx; x++, i++) { const b = row + (x >> 2); if (src[i] > raw[b]) raw[b] = src[i]; }
  }
  // Grow by one block so a ray can safely jump a whole block at a time
  const out = new Uint16Array(raw.length);
  for (let z = 0, o = 0; z < d[2]; z++) for (let y = 0; y < d[1]; y++) for (let x = 0; x < d[0]; x++, o++) {
    let m = -Infinity;
    for (let c = Math.max(0, z - 1); c <= Math.min(d[2] - 1, z + 1); c++)
      for (let b = Math.max(0, y - 1); b <= Math.min(d[1] - 1, y + 1); b++)
        for (let a = Math.max(0, x - 1); a <= Math.min(d[0] - 1, x + 1); a++) m = Math.max(m, raw[(c * d[1] + b) * d[0] + a]);
    out[o] = toHalf(m);
  }
  return { dims: d, data: out };
}

export function prepare(vol) {
  const table = () => Float32Array.from({ length: 65536 }, (_, i) => toHU(vol, i - 32768));
  let hu = table();
  vol.reduced = 1;
  while (vol.dims[0] * vol.dims[1] * vol.dims[2] > MAX_VOXELS) {
    const h = halve(vol.data, vol.dims, hu);
    vol.data = Int16Array.from(h.data, (v) => Math.max(-32768, Math.min(32767, Math.round((v - vol.intercept) / vol.slope))));
    vol.spacing = vol.spacing.map((s) => s * 2);
    vol.dims = h.dims;
    vol.padding = null;
    vol.reduced *= 2;
    hu = table();
  }
  vol.size = vol.dims.map((n, i) => n * vol.spacing[i]); // mm

  const halfTable = Uint16Array.from(hu, toHalf);
  const full = new Uint16Array(vol.data.length);
  for (let i = 0; i < full.length; i++) full[i] = halfTable[vol.data[i] + 32768];
  const small = halve(vol.data, vol.dims, hu);
  const blocks = blockMax(small.data, small.dims);
  return { ...vol, full, small: { dims: small.dims, data: Uint16Array.from(small.data, toHalf) }, blocks };
}
