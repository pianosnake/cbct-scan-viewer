// Patient space, in mm from the centre of the scan: +x patient left, +y back, +z up.
export const RAD = Math.PI / 180;
export const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const add = (a, b, k = 1) => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];

export const PLANES = ['axial', 'coronal', 'sagittal'];

// How the slices are turned, in degrees: rotation about the vertical, then a tilt. The tilt is
// a horizontal axis whose length is the angle, so tilting never adds rotation of its own.
export const LEVEL = { rotation: 0, tilt: [0, 0] };
export const MAX_TILT = 60; // keeps every view well away from the angle where it would flip

const unit = (a) => { const l = Math.hypot(...a); return a.map((v) => v / l); };
const flatten = (a, n) => unit(add(a, n, -dot(a, n))); // the part of a that lies in the plane
function spin(p, axis, deg) { // rotate p about a unit axis
  const c = Math.cos(deg * RAD), s = Math.sin(deg * RAD), x = cross(axis, p), k = dot(axis, p) * (1 - c);
  return p.map((v, i) => v * c + x[i] * s + axis[i] * k);
}
function lean(p, [x, y], sign = 1) {
  const angle = Math.hypot(x, y);
  return angle < 1e-9 ? p : spin(p, [x / angle, y / angle, 0], angle * sign);
}

function normals({ rotation, tilt }) {
  const c = Math.cos(rotation * RAD), s = Math.sin(rotation * RAD);
  return { axial: lean([0, 0, 1], tilt), coronal: lean([-s, c, 0], tilt), sagittal: lean([c, s, 0], tilt) };
}

// u = right on screen, v = down on screen, n = direction the slices advance.
// "Down" depends only on n, so a view does not spin when the other two turn around it.
export function planeBasis(plane, turn) {
  const n = normals(turn)[plane];
  const v = flatten(plane === 'axial' ? [0, 1, 0] : [0, 0, -1], n);
  return { u: plane === 'sagittal' ? cross(n, v) : cross(v, n), v, n };
}

// Keep rotation in -90..90 (the two upright planes swap over there) and the tilt within its limit
export function tidyTurn({ rotation, tilt }) {
  const k = Math.min(1, MAX_TILT / Math.max(Math.hypot(...tilt), 1e-9));
  return { rotation: ((rotation + 90) % 180 + 180) % 180 - 90, tilt: tilt.map((t) => t * k) };
}

// Turn the slices about the line of sight of one view, clockwise on screen
export function turnInView(turn, plane, deg) {
  const { u, v } = planeBasis(plane, turn), axis = cross(u, v), n = normals(turn);
  deg = ((deg + 180) % 360 + 360) % 360 - 180;
  const tiltOf = (d) => Math.acos(Math.min(1, spin(n.axial, axis, d)[2])) / RAD;
  if (tiltOf(deg) > MAX_TILT + 1e-6) { // stop at the limit
    let lo = 0, hi = deg;
    for (let i = 0; i < 30; i++) { const m = (lo + hi) / 2; if (tiltOf(m) > MAX_TILT) hi = m; else lo = m; }
    deg = lo;
  }
  const a = spin(n.axial, axis, deg), side = Math.hypot(a[0], a[1]), angle = Math.atan2(side, a[2]) / RAD;
  const tilt = side < 1e-9 ? [0, 0] : [-a[1] / side * angle, a[0] / side * angle];
  const s = lean(spin(n.sagittal, axis, deg), tilt, -1);
  return tidyTurn({ rotation: Math.atan2(s[1], s[0]) / RAD, tilt });
}

// The tilt as seen on screen in the sagittal and coronal views, clockwise, and back again
export function splitTilt({ rotation, tilt: [x, y] }) {
  const c = Math.cos(rotation * RAD), s = Math.sin(rotation * RAD);
  return { sagittal: -(x * c + y * s), coronal: -x * s + y * c };
}
export function joinTilt(rotation, { sagittal, coronal }) {
  const c = Math.cos(rotation * RAD), s = Math.sin(rotation * RAD);
  return tidyTurn({ rotation, tilt: [-sagittal * c - coronal * s, -sagittal * s + coronal * c] });
}

// "R", "L", "A", "P", "S", "I", or two letters when the direction is well between axes
export function directionLabel(d) {
  const parts = [[d[0], 'L', 'R'], [d[1], 'P', 'A'], [d[2], 'S', 'I']]
    .map(([v, pos, neg]) => ({ size: Math.abs(v), letter: v > 0 ? pos : neg }))
    .sort((a, b) => b.size - a.size);
  return parts[0].letter + (parts[1].size > 0.38 ? parts[1].letter : '');
}

// Patient mm to grid mm: dot products with the direction of each grid axis
export const toGrid = (vol, p) => vol.axes.map((a) => dot(a, p));

export function sampleRaw(vol, p) {
  const g = toGrid(vol, p);
  const i = g.map((v, k) => Math.floor(v / vol.spacing[k] + vol.dims[k] / 2));
  if (i.some((v, k) => v < 0 || v >= vol.dims[k])) return null;
  const raw = vol.data[(i[2] * vol.dims[1] + i[1]) * vol.dims[0] + i[0]];
  return raw === vol.padding ? null : raw;
}
