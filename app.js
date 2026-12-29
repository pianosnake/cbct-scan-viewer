import { Renderer, camera } from './renderer.js';
import { PLANES, LEVEL, RAD, planeBasis, turnInView, tidyTurn, splitTilt, joinTilt, directionLabel, sampleRaw, dot, add } from './lib/geometry.js';
import { toHU } from './lib/volume.js';
import { formatDate } from './lib/names.js';

const $ = (id) => document.getElementById(id);
const COLORS = Object.fromEntries(PLANES.map((p) => [p, getComputedStyle(document.documentElement).getPropertyValue(`--${p}`).trim()]));
const NAMES = { axial: 'Axial', coronal: 'Coronal', sagittal: 'Sagittal', '3d': '3D' };
const PRESETS = [['Bone & teeth', 1000, 4600], ['Soft tissue', 150, 1500], ['Dense', 3000, 6000], ['Metal', 9000, 20000]];
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

let vol = null, renderer = null, tool = 'navigate', hovered = 'axial', big = null;
let measurements = [], draft = null, request = 0;
const scans = new Map(); // select value -> { id, name, date }
const view = { point: [0, 0, 0], turn: LEVEL, center: 1000, width: 4600, slab: 0, slabMode: 'mean', threshold: 900, mode3d: 'surface', cut: 'none', crosshair: true, camera: { yaw: 0, pitch: 12, mmPerPx: 0.1, shift: [0, 0] } };
const panes = {};

// ---------- panes ----------
for (const el of document.querySelectorAll('.pane')) {
  const name = el.dataset.pane;
  el.innerHTML = `<canvas tabindex="0" role="img" aria-label="${NAMES[name]} view"></canvas><div class="title" style="color:var(--${name})"></div><div class="readout"></div><button class="expand" aria-label="Enlarge ${NAMES[name]} view">Enlarge</button>`;
  panes[name] = { name, plane: name, el, canvas: el.querySelector('canvas'), title: el.querySelector('.title'), readout: el.querySelector('.readout'), button: el.querySelector('.expand'), mmPerPx: 0.1, pan: [0, 0], pointers: new Map() };
}
const slicePanes = PLANES.map((p) => panes[p]);

const rectOf = (pane) => ({ x: pane.el.offsetLeft, y: pane.el.offsetTop, w: pane.el.clientWidth, h: pane.el.clientHeight });
const basis = (pane) => planeBasis(pane.plane, view.turn);
// Patient point under the middle of the pane
const originOf = (pane) => { const b = basis(pane); return add(add([b.n[0] * dot(view.point, b.n), b.n[1] * dot(view.point, b.n), b.n[2] * dot(view.point, b.n)], b.u, pane.pan[0]), b.v, pane.pan[1]); };
function toPatient(pane, x, y) {
  const b = basis(pane), k = pane.mmPerPx;
  return add(add(originOf(pane), b.u, (x - pane.el.clientWidth / 2) * k), b.v, (y - pane.el.clientHeight / 2) * k);
}
function toScreen(pane, p) {
  const b = basis(pane), k = pane.mmPerPx;
  return [(dot(p, b.u) - pane.pan[0]) / k + pane.el.clientWidth / 2, (dot(p, b.v) - pane.pan[1]) / k + pane.el.clientHeight / 2];
}
// Half extent of the scan along any patient direction
const reach = (d) => vol.axes.reduce((s, a, i) => s + Math.abs(dot(a, d)) * vol.size[i] / 2, 0);
function reachIn(d) { // cylindrical scans are round, so turning the slices must not lengthen them
  return vol.cylinder ? Math.hypot(d[0], d[1]) * vol.size[0] / 2 + Math.abs(d[2]) * vol.size[2] / 2 : reach(d);
}
function setPoint(p) {
  for (const plane of PLANES) {
    const { n } = planeBasis(plane, view.turn), r = reachIn(n), d = dot(p, n);
    p = add(p, n, clamp(d, -r, r) - d);
  }
  view.point = p;
}
function fit(pane) {
  const w = pane.el.clientWidth, h = pane.el.clientHeight;
  if (!vol || !w || !h) return;
  if (pane.name === '3d') { view.camera.mmPerPx = Math.max(Math.hypot(...vol.size) / Math.max(1, Math.min(w, h)) * 0.72, 0.001); return; }
  const b = basis(pane);
  pane.mmPerPx = Math.max(2 * reachIn(b.u) / w, 2 * reachIn(b.v) / h) * 1.02;
}

// ---------- drawing ----------
let queued = false, dirty3d = true, fine = null, scale3d = 1;
function draw(changed3d = true) {
  if (changed3d) {
    dirty3d = true;
    scale3d = 0.5; // quick while moving, sharp once still
    clearTimeout(fine);
    fine = setTimeout(() => { dirty3d = true; scale3d = 1; schedule(); }, 140);
  }
  schedule();
}
function schedule() { if (!queued) { queued = true; requestAnimationFrame(render); } }

function render() {
  queued = false;
  if (!vol || !renderer || renderer.gl.isContextLost()) return;
  const c = $('gl'), dpr = window.devicePixelRatio || 1;
  const W = Math.round(c.clientWidth * dpr), H = Math.round(c.clientHeight * dpr);
  if (c.width !== W || c.height !== H) { c.width = W; c.height = H; }
  renderer.begin();
  for (const pane of slicePanes) {
    if (!pane.el.clientWidth) continue;
    renderer.slice(rectOf(pane), view, pane, originOf(pane));
    overlay(pane, dpr);
  }
  const p3 = panes['3d'];
  if (p3.el.clientWidth) { renderer.volume3D(rectOf(p3), view, scale3d, dirty3d); dirty3d = false; overlay3d(p3, dpr); }
}

function context(pane, dpr) {
  const c = pane.canvas, w = pane.el.clientWidth, h = pane.el.clientHeight;
  if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) { c.width = Math.round(w * dpr); c.height = Math.round(h * dpr); }
  const g = c.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, w, h);
  g.font = '600 12px system-ui, sans-serif';
  g.textAlign = 'center'; g.textBaseline = 'middle';
  return { g, w, h };
}
function text(g, s, x, y, color) { g.lineWidth = 3; g.strokeStyle = '#000c'; g.strokeText(s, x, y); g.fillStyle = color; g.fillText(s, x, y); }

// Where the other two planes cross this one: direction on screen, and colour
function crossLines(pane) {
  const b = basis(pane);
  return PLANES.filter((p) => p !== pane.plane).map((p) => {
    const n = planeBasis(p, view.turn).n;
    return { plane: p, dir: [-dot(n, b.v), dot(n, b.u)] };
  });
}
const handleDistance = (pane) => Math.min(pane.el.clientWidth, pane.el.clientHeight) * 0.36;
function handles(pane) {
  if (pane.name === '3d' || !view.crosshair) return [];
  const [x, y] = toScreen(pane, view.point), r = handleDistance(pane);
  return crossLines(pane).flatMap((l) => [1, -1].map((s) => ({ ...l, at: [x + l.dir[0] * r * s, y + l.dir[1] * r * s] })));
}

function overlay(pane, dpr) {
  const { g, w, h } = context(pane, dpr), b = basis(pane);
  if (view.crosshair) {
    const [x, y] = toScreen(pane, view.point), far = w + h;
    for (const { plane, dir } of crossLines(pane)) {
      g.strokeStyle = COLORS[plane]; g.globalAlpha = 0.75; g.lineWidth = 1;
      g.beginPath();
      for (const s of [1, -1]) { g.moveTo(x + dir[0] * 10 * s, y + dir[1] * 10 * s); g.lineTo(x + dir[0] * far * s, y + dir[1] * far * s); }
      g.stroke();
    }
    g.globalAlpha = 1;
    for (const { plane, at } of handles(pane)) {
      g.beginPath(); g.arc(...at, 5, 0, 7); g.fillStyle = '#0f1116'; g.fill(); g.lineWidth = 2; g.strokeStyle = COLORS[plane]; g.stroke();
    }
  }
  const neg = (d) => d.map((v) => -v), ink = '#dfe3ea';
  text(g, directionLabel(neg(b.u)), 14, h / 2, ink);
  text(g, directionLabel(b.u), w - 14, h / 2, ink);
  text(g, directionLabel(neg(b.v)), w / 2, w < 360 ? 56 : 16, ink); // clear of the title
  text(g, directionLabel(b.v), w / 2, h - 14, ink);

  // Scale bar
  const mm = [1, 2, 5, 10, 20, 50].findLast((v) => v / pane.mmPerPx < w * 0.25) ?? 1, len = mm / pane.mmPerPx;
  g.lineWidth = 2; g.strokeStyle = ink; g.beginPath(); g.moveTo(w - 14 - len, h - 34); g.lineTo(w - 14, h - 34); g.stroke();
  text(g, `${mm} mm`, w - 14 - len / 2, h - 46, ink);

  const at = dot(view.point, b.n);
  for (const m of draft ? [...measurements, draft] : measurements) {
    if (m !== draft && [m.a, m.b].some((p) => Math.abs(dot(p, b.n) - at) > Math.max(0.3, view.slab / 2))) continue;
    if (m === draft && m.plane !== pane.plane) continue;
    const p = toScreen(pane, m.a), q = toScreen(pane, m.b);
    g.lineWidth = 2; g.strokeStyle = '#7dff9b'; g.beginPath(); g.moveTo(...p); g.lineTo(...q); g.stroke();
    for (const e of [p, q]) { g.beginPath(); g.arc(...e, 3, 0, 7); g.fillStyle = '#7dff9b'; g.fill(); }
    text(g, `${lengthOf(m).toFixed(1)} mm`, (p[0] + q[0]) / 2, (p[1] + q[1]) / 2 - 12, '#7dff9b');
  }

  const turned = pane.plane === 'axial' ? 0 : Math.round(view.turn.rotation);
  const tilted = Math.round(Math.abs(pane.plane === 'axial' ? Math.acos(Math.min(1, b.n[2])) : Math.asin(clamp(b.n[2], -1, 1))) / RAD);
  showTitle(pane, turned, tilted);
  const hu = pane.cursor && sampleRaw(vol, toPatient(pane, ...pane.cursor));
  pane.readout.textContent = `${at > -0.05 ? '+' : '−'}${Math.abs(at).toFixed(1)} mm${hu != null ? `   ${Math.round(toHU(vol, hu))} HU` : ''}`;
}

// The angles in a slice's title: an icon to look at, the word for the tooltip and for screen readers
const ANGLE_ICONS = {
  turned: '<path d="M19.5 14.5a8 8 0 1 1-1.6-8M18.5 2.5v4.5H14"/>',
  tilted: '<path d="M3 19h18M3 19 18 5M13 19a10 10 0 0 0-2.7-6.8"/>',
};
const HINTS = { axial: 'from below', coronal: 'front', sagittal: 'side' };
function showTitle(pane, turned, tilted) {
  const key = `${turned} ${tilted}`;
  if (pane.titleKey === key) return;
  pane.titleKey = key;
  const parts = Object.entries({ turned, tilted }).filter(([, angle]) => angle).map(([word, angle]) => {
    const el = document.createElement('span');
    el.className = 'angle';
    el.title = `${word[0].toUpperCase()}${word.slice(1)} ${angle}°`;
    el.innerHTML = `<svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true">${ANGLE_ICONS[word]}</svg><span class="unseen">, ${word} </span>${angle}°`;
    return el;
  });
  const hint = document.createElement('span');
  hint.className = 'plain';
  hint.textContent = ` (${HINTS[pane.name]})`;
  pane.title.replaceChildren(NAMES[pane.name], hint, ...parts);
}

function overlay3d(pane, dpr) {
  const { g, h } = context(pane, dpr), cam = camera(view.camera);
  pane.title.textContent = NAMES['3d'];
  // Small compass
  const o = [38, h - 38];
  for (const [d, label] of [[[1, 0, 0], 'L'], [[0, -1, 0], 'A'], [[0, 0, 1], 'S']]) {
    const x = dot(d, cam.right), y = -dot(d, cam.up);
    g.strokeStyle = '#9aa3b2'; g.lineWidth = 1.5; g.beginPath(); g.moveTo(...o); g.lineTo(o[0] + x * 20, o[1] + y * 20); g.stroke();
    text(g, label, o[0] + x * 29, o[1] + y * 29, '#dfe3ea');
  }
}

// ---------- pointer ----------
const lengthOf = (m) => Math.hypot(...m.a.map((v, i) => v - m.b[i]));
const local = (pane, e) => { const r = pane.canvas.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };

function zoomAt(pane, factor, [x, y]) {
  const cx = x - pane.el.clientWidth / 2, cy = y - pane.el.clientHeight / 2;
  if (pane.name === '3d') {
    const c = view.camera, before = c.mmPerPx;
    c.mmPerPx = clamp(before * factor, 0.005, 2);
    const d = c.mmPerPx - before;
    c.shift = [c.shift[0] + cx * d, c.shift[1] - cy * d];
    return draw();
  }
  const before = pane.mmPerPx;
  pane.mmPerPx = clamp(before * factor, 0.005, 2);
  pane.pan = [pane.pan[0] + cx * (before - pane.mmPerPx), pane.pan[1] + cy * (before - pane.mmPerPx)];
  draw(false);
}
function stepSlice(pane, count) {
  if (!vol || pane.name === '3d' || draft) return; // both ends of a line must be on one slice
  const { n } = basis(pane);
  setPoint(add(view.point, n, count * Math.min(...vol.spacing)));
  draw(view.cut !== 'none');
}

for (const pane of Object.values(panes)) {
  const c = pane.canvas;
  let action = null, last = null, pinch = null;

  c.addEventListener('contextmenu', (e) => e.preventDefault());
  c.addEventListener('pointerenter', () => { hovered = pane.name; });
  c.addEventListener('focus', () => { hovered = pane.name; });
  c.addEventListener('pointerdown', (e) => {
    if (!vol) return;
    c.setPointerCapture(e.pointerId);
    pane.pointers.set(e.pointerId, local(pane, e));
    if (pane.pointers.size === 2) { action = 'pinch'; if (!draft?.placed) draft = null; pinch = null; return; }
    if (pane.pointers.size > 2) return;
    const at = last = local(pane, e);
    if (e.button === 1 || e.shiftKey) { e.preventDefault(); action = 'pan'; }
    else if (e.button === 2) action = 'window';
    else if (pane.name === '3d') action = tool === 'pan' ? 'pan' : 'orbit';
    else if (tool === 'navigate') {
      const grab = handles(pane).find((k) => Math.hypot(k.at[0] - at[0], k.at[1] - at[1]) < 14);
      if (grab) {
        const o = toScreen(pane, view.point);
        action = 'rotate';
        pane.grab = { angle: Math.atan2(at[1] - o[1], at[0] - o[0]), turn: view.turn };
      } else if (e.pointerType === 'touch') {
        // A finger hides what is under it: dragging moves the crosshair along from where it is, a tap centers it
        action = 'nudge';
        pane.tap = at;
      } else { action = 'move'; setPoint(toPatient(pane, ...at)); draw(view.cut !== 'none'); }
    } else if (tool === 'measure') {
      // First click places the start, the line then follows the mouse, second click ends it
      action = 'measure';
      const p = toPatient(pane, ...at);
      if (draft?.placed && draft.plane === pane.plane) draft.b = p;
      else draft = { a: p, b: p, plane: pane.plane, turn: view.turn, placed: false, from: at };
      draw(false);
    }
    else action = tool;
  });

  c.addEventListener('pointermove', (e) => {
    if (!vol) return;
    const at = local(pane, e);
    pane.cursor = at;
    if (pane.pointers.has(e.pointerId)) pane.pointers.set(e.pointerId, at);
    if (!action) {
      if (draft?.plane === pane.plane) draft.b = toPatient(pane, ...at);
      if (pane.name !== '3d') c.style.cursor = tool === 'navigate' && handles(pane).some((k) => Math.hypot(k.at[0] - at[0], k.at[1] - at[1]) < 14) ? 'grab' : '';
      return draw(false);
    }
    if (action === 'pinch') {
      if (pane.pointers.size < 2) return;
      const [p, q] = [...pane.pointers.values()], d = Math.hypot(p[0] - q[0], p[1] - q[1]);
      if (pinch && d > 0) zoomAt(pane, pinch / d, [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2]);
      pinch = d;
      return;
    }
    if (action === 'nudge' && pane.tap) {
      if (Math.hypot(at[0] - pane.tap[0], at[1] - pane.tap[1]) < 8) return; // still a tap
      pane.tap = null;
      last = at;
    }
    const dx = at[0] - last[0], dy = at[1] - last[1];
    last = at;
    if (action === 'move') { setPoint(toPatient(pane, ...at)); draw(view.cut !== 'none'); }
    else if (action === 'nudge') {
      const { u, v } = basis(pane);
      setPoint(add(add(view.point, u, dx * pane.mmPerPx), v, dy * pane.mmPerPx));
      pane.cursor = toScreen(pane, view.point); // show the density at the crosshair, not under the finger
      draw(view.cut !== 'none');
    }
    else if (action === 'rotate') {
      const o = toScreen(pane, view.point), a = Math.atan2(at[1] - o[1], at[0] - o[0]);
      setTurn(turnInView(pane.grab.turn, pane.plane, (a - pane.grab.angle) / RAD));
    } else if (action === 'measure') { draft.b = toPatient(pane, ...at); draw(false); }
    else if (action === 'window') {
      const k = Math.max(view.width, 400) / 400;
      setWindow(view.center + dy * k, view.width + dx * k);
    } else if (action === 'pan') {
      if (pane.name === '3d') { const s = view.camera; s.shift = [s.shift[0] + dx * s.mmPerPx, s.shift[1] - dy * s.mmPerPx]; draw(); }
      else { pane.pan = [pane.pan[0] - dx * pane.mmPerPx, pane.pan[1] - dy * pane.mmPerPx]; draw(false); }
    } else if (action === 'orbit') {
      view.camera.yaw += dx * 0.4;
      view.camera.pitch = clamp(view.camera.pitch + dy * 0.4, -89, 89);
      draw();
    }
  });

  const end = (e) => {
    pane.pointers.delete(e.pointerId);
    if (action === 'measure' && draft) {
      const at = local(pane, e), dragged = Math.hypot(at[0] - draft.from[0], at[1] - draft.from[1]) > 5;
      if (e.type !== 'pointerup') draft = null;
      else if ((draft.placed || dragged) && lengthOf(draft) > 0.3) {
        const { a, b, plane, turn } = draft;
        measurements.push({ a, b, plane, turn });
        draft = null;
        listMeasurements();
      } else draft.placed = true;
      draw(false);
    }
    if (action === 'nudge' && pane.tap && e.type === 'pointerup') { setPoint(toPatient(pane, ...pane.tap)); draw(view.cut !== 'none'); }
    if (!pane.pointers.size) action = null;
  };
  c.addEventListener('pointerup', end);
  c.addEventListener('pointercancel', end);
  c.addEventListener('pointerleave', () => { pane.cursor = null; if (vol) draw(false); });
  c.addEventListener('dblclick', () => { if (tool !== 'measure') enlarge(pane); }); // two quick clicks can be a measurement
  pane.button.addEventListener('click', () => enlarge(pane));

  let carry = 0;
  c.addEventListener('wheel', (e) => {
    e.preventDefault();
    if (!vol) return;
    const px = e.deltaY * (e.deltaMode === 1 ? 16 : 1);
    if (e.ctrlKey || e.metaKey || pane.name === '3d') return zoomAt(pane, Math.exp(clamp(px, -60, 60) * (e.ctrlKey ? 0.01 : 0.004)), local(pane, e));
    carry += px / 12; // trackpads send many small steps
    const steps = Math.trunc(carry);
    carry -= steps;
    if (steps) stepSlice(pane, pane.plane === 'axial' ? -steps : steps);
  }, { passive: false });
}

function enlarge(pane) {
  const fitted = new Map(Object.values(panes).map((p) => [p, p.el.clientWidth]));
  big = big === pane.name ? null : pane.name;
  $('views').classList.toggle('single', !!big);
  for (const p of Object.values(panes)) {
    p.el.classList.toggle('big', p.name === big);
    p.button.textContent = p.name === big ? 'Show all' : 'Enlarge';
    p.button.setAttribute('aria-label', p.name === big ? 'Show all views' : `Enlarge ${NAMES[p.name]} view`);
    if (p.el.clientWidth && p.el.clientWidth !== fitted.get(p)) fit(p);
  }
  draw();
}

// ---------- settings ----------
function setWindow(center, width) {
  view.width = clamp(width, 100, 25000);
  view.center = clamp(center, -1000, 12000);
  sync(); draw(view.mode3d === 'max' || view.cut !== 'none');
}
function setTurn(turn) {
  draft = null;
  view.turn = turn;
  setPoint(view.point);
  sync(); draw(view.cut !== 'none');
}
function sync() {
  $('center').value = view.center; $('center-out').textContent = `${Math.round(view.center)} HU`;
  $('width').value = view.width; $('width-out').textContent = `${Math.round(view.width)} HU`;
  const tilt = splitTilt(view.turn), degrees = (v) => `${Math.round(v) || 0}°`;
  $('rotation').value = view.turn.rotation; $('rotation-out').textContent = degrees(view.turn.rotation);
  for (const p of ['sagittal', 'coronal']) { $(`tilt-${p}`).value = tilt[p]; $(`tilt-${p}-out`).textContent = degrees(tilt[p]); }
  $('slab').value = view.slab; $('slab-out').textContent = view.slab ? `${view.slab} mm` : 'Single slice';
  $('threshold').value = view.threshold; $('threshold-out').textContent = `${view.threshold} HU`;
  $('threshold-row').hidden = view.mode3d === 'max';
  $('slab-mode').value = view.slabMode; $('mode3d').value = view.mode3d; $('cut').value = view.cut; $('crosshair').checked = view.crosshair;
  $('align-jaw').disabled = vol?.jawRotation == null;
  [...$('presets').children].forEach((b, i) => b.setAttribute('aria-pressed', String(Math.round(view.center) === PRESETS[i][1] && Math.round(view.width) === PRESETS[i][2])));
}
for (const [name, c, w] of PRESETS) {
  const b = document.createElement('button');
  b.textContent = name;
  b.onclick = () => setWindow(c, w);
  $('presets').append(b);
}
$('center').oninput = (e) => setWindow(+e.target.value, view.width);
$('width').oninput = (e) => setWindow(view.center, +e.target.value);
$('rotation').oninput = (e) => { if (vol) setTurn({ ...view.turn, rotation: +e.target.value }); };
for (const p of ['sagittal', 'coronal']) $(`tilt-${p}`).oninput = (e) => { if (vol) setTurn(joinTilt(view.turn.rotation, { ...splitTilt(view.turn), [p]: +e.target.value })); };
$('align-jaw').onclick = () => setTurn(tidyTurn({ ...LEVEL, rotation: vol.jawRotation }));
$('align-head').onclick = () => { if (vol) setTurn(LEVEL); };
$('slab').oninput = (e) => { view.slab = +e.target.value; sync(); draw(false); };
$('slab-mode').onchange = (e) => { view.slabMode = e.target.value; draw(false); };
$('threshold').oninput = (e) => { view.threshold = +e.target.value; sync(); draw(); };
$('mode3d').onchange = (e) => { view.mode3d = e.target.value; sync(); draw(); };
$('cut').onchange = (e) => { view.cut = e.target.value; draw(); };
$('crosshair').onchange = (e) => { view.crosshair = e.target.checked; draw(false); };
$('reset').onclick = () => { if (vol) resetViews(); };

function setTool(t) {
  tool = t;
  if (draft) { draft = null; draw(false); }
  for (const b of document.querySelectorAll('[data-tool]')) b.setAttribute('aria-pressed', String(b.dataset.tool === t));
}
document.querySelectorAll('[data-tool]').forEach((b) => { b.onclick = () => setTool(b.dataset.tool); });

addEventListener('keydown', (e) => {
  if (e.target.matches('input, select') || e.metaKey || e.ctrlKey || e.altKey) return;
  const t = ['navigate', 'pan', 'measure'][+e.key - 1];
  if (t) setTool(t);
  else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); stepSlice(panes[hovered], (e.key === 'ArrowUp') === (hovered === 'axial') ? 1 : -1); }
  else if (e.key === 'r' || e.key === 'R') { if (vol) resetViews(); }
  else if (e.key === 'Escape' && draft) { draft = null; draw(false); }
  else if (e.key === 'Escape' && big) enlarge(panes[big]);
});

const icon = (paths) => `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
const EYE = icon('<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>');
const TRASH = icon('<path d="M3 6h18M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2M19 6l-1 14a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1L5 6M10 11v6M14 11v6"/>');

// Go to the slice a measurement was made on, and make sure it is on screen
function showMeasurement(m) {
  const pane = panes[m.plane], middle = m.a.map((v, i) => (v + m.b[i]) / 2);
  if (big && big !== m.plane) enlarge(pane);
  setTurn(m.turn);
  setPoint(middle);
  const inside = ([x, y]) => x > 0 && y > 0 && x < pane.el.clientWidth && y < pane.el.clientHeight;
  if (![m.a, m.b].every((p) => inside(toScreen(pane, p)))) { const b = basis(pane); pane.pan = [dot(middle, b.u), dot(middle, b.v)]; }
  draw(view.cut !== 'none');
}

function listMeasurements() {
  $('no-measurements').hidden = measurements.length > 0;
  $('measurements').replaceChildren(...measurements.map((m) => {
    const li = document.createElement('li'), go = document.createElement('button'), eye = document.createElement('button'), del = document.createElement('button');
    go.textContent = `${lengthOf(m).toFixed(1)} mm, ${NAMES[m.plane].toLowerCase()}`;
    go.title = 'Show this measurement';
    go.onclick = eye.onclick = () => showMeasurement(m);
    eye.innerHTML = EYE; eye.title = 'View';
    eye.setAttribute('aria-label', `View ${go.textContent}`);
    del.innerHTML = TRASH; del.title = 'Delete';
    del.setAttribute('aria-label', `Delete ${go.textContent}`);
    del.onclick = () => { measurements = measurements.filter((x) => x !== m); listMeasurements(); draw(false); };
    li.append(go, eye, del);
    return li;
  }));
}

// Start on the jaw: the middle of the bone met when crossing the scan from cheek to tongue
function startPoint(rotation) {
  const across = planeBasis('sagittal', { ...LEVEL, rotation }).n, along = planeBasis('coronal', { ...LEVEL, rotation }).n, r = vol.size[0] / 2 - 2;
  let sum = 0, count = 0;
  for (let a = -r; a <= r; a += 0.25) for (let b = -2; b <= 2; b += 0.5) for (let z = -5; z <= 5; z += 0.5) {
    const raw = sampleRaw(vol, add(add([0, 0, z], across, a), along, b));
    if (raw !== null && toHU(vol, raw) > 1300) { sum += a; count++; }
  }
  return count > 200 ? across.map((v) => v * sum / count) : [0, 0, 0];
}

function resetViews() {
  draft = null;
  Object.assign(view, { point: vol.jawRotation == null ? [0, 0, 0] : startPoint(vol.jawRotation), turn: tidyTurn({ ...LEVEL, rotation: vol.jawRotation ?? 0 }), center: vol.window.center, width: vol.window.width, slab: 0, cut: 'none' });
  // Start 3D from the cheek side when the jaw direction is known, else from the front
  Object.assign(view.camera, { yaw: vol.jawRotation == null ? 25 : (vol.jawRotation < 0 ? -90 : 90) - vol.jawRotation, pitch: 12, shift: [0, 0] });
  for (const p of Object.values(panes)) { p.pan = [0, 0]; fit(p); }
  sync(); draw();
}

// Remember which settings sections are closed
for (const d of document.querySelectorAll('aside details')) {
  const key = `section:${d.querySelector('summary').textContent}`;
  try { const saved = localStorage.getItem(key); if (saved) d.open = saved === 'open'; } catch { /* storage is blocked: use the defaults */ }
  d.addEventListener('toggle', () => { try { localStorage.setItem(key, d.open ? 'open' : 'closed'); } catch { /* not remembered */ } });
}

function showInfo({ name, date }) {
  const mm = vol.spacing.map((s) => String(+s.toFixed(3)));
  const rows = [
    [vol.kind === 'DICOM' ? 'Series' : 'File', name],
    ['Date', formatDate(date)],
    ['Format', vol.kind],
    ['Voxels', vol.dims.join(' × ')],
    ['Voxel size', `${new Set(mm).size === 1 ? mm[0] : mm.join(' × ')} mm`],
    ['Scan size', `${vol.size.map((s) => s.toFixed(1)).join(' × ')} mm`],
    ['Voltage', vol.kv && `${vol.kv} kV`],
    ['Ampere', vol.ma && `${vol.ma} mA`],
    ['Detail', vol.reduced > 1 && `Reduced to 1/${vol.reduced} because the scan is very large`],
  ].filter(([, value]) => value);
  $('no-info').hidden = true;
  $('info').replaceChildren(...rows.map(([label, value]) => {
    const tr = document.createElement('tr'), th = document.createElement('th'), td = document.createElement('td');
    th.scope = 'row'; th.textContent = label; td.textContent = value;
    tr.append(th, td);
    return tr;
  }));
}

// ---------- loading ----------
const worker = new Worker('worker.js', { type: 'module' });
function status(message, value) {
  $('status').hidden = message == null;
  if (message != null) $('status-text').textContent = message;
  $('bar').hidden = value === undefined;
  $('preview').hidden = true;
  if (value == null) $('bar').removeAttribute('value'); else $('bar').value = value;
}
function load(key) {
  $('scan').value = key;
  status('Loading...', null);
  worker.postMessage({ type: 'load', request: ++request, id: scans.get(key).id });
}
function addScan(key, label, source) {
  scans.set(key, source);
  $('scan').add(new Option(label, key));
  $('scan-row').hidden = false;
}
function openFiles(files) {
  if (!files.length) return;
  status('Loading...', null);
  worker.postMessage({ type: 'open', files });
}

let errorTimer;
function showError(message) {
  clearTimeout(errorTimer);
  status(message);
  if (vol) errorTimer = setTimeout(() => status(null), 6000); // the previous scan is still usable
}
worker.onerror = () => showError('The viewer could not start. Reload the page.');
worker.onmessage = ({ data: m }) => {
  if (m.type === 'progress') status(m.text, m.value);
  if (m.type === 'opened') {
    for (const s of m.scans) addScan(s.id, [s.name, formatDate(s.date)].filter(Boolean).join(', '), s);
    load(m.scans[0].id);
  }
  if (m.type === 'error' && (m.request === undefined || m.request === request)) {
    if (loadedKey) $('scan').value = loadedKey;
    showError(m.message);
  }
  if (m.type === 'loaded' && m.request === request) {
    try {
      renderer.setVolume(m.volume);
    } catch (e) { vol = null; return showError(e.message); }
    vol = m.volume;
    loadedKey = $('scan').value;
    measurements = [];
    listMeasurements();
    showInfo(scans.get(loadedKey));
    status(null);
    resetViews();
  }
};
let loadedKey = null;

$('scan').onchange = (e) => load(e.target.value);
$('open').onclick = () => $('files').click();
$('files').onchange = (e) => { openFiles([...e.target.files]); e.target.value = ''; };

async function walk(entry) {
  if (entry.isFile) return [await new Promise((ok, no) => entry.file(ok, no))];
  const reader = entry.createReader(), out = [];
  for (;;) {
    const batch = await new Promise((ok, no) => reader.readEntries(ok, no));
    if (!batch.length) return out;
    for (const e of batch) out.push(...await walk(e));
  }
}
addEventListener('dragover', (e) => { e.preventDefault(); $('drop').hidden = false; });
addEventListener('dragleave', (e) => { if (!e.relatedTarget) $('drop').hidden = true; });
addEventListener('drop', async (e) => {
  e.preventDefault();
  $('drop').hidden = true;
  try {
    const entries = [...e.dataTransfer.items].map((i) => i.webkitGetAsEntry()).filter(Boolean);
    openFiles((await Promise.all(entries.map(walk))).flat());
  } catch { showError('Those files could not be read.'); }
});

function start() {
  try { renderer = new Renderer($('gl')); } catch (e) { return showError(e.message); }
  $('gl').addEventListener('webglcontextlost', (e) => e.preventDefault());
  $('gl').addEventListener('webglcontextrestored', () => { renderer.build(); if (vol) { renderer.setVolume(vol); draw(); } });
  new ResizeObserver(() => {
    for (const p of Object.values(panes)) {
      const size = `${p.el.clientWidth}x${p.el.clientHeight}`;
      if (vol && p.el.clientWidth && p.size !== size) { fit(p); p.size = size; }
    }
    draw();
  }).observe($('views'));
  sync();
  status('Choose Open, or drop a scan here: a .vol file, a DICOM folder, or a zip of either.');
  $('preview').hidden = false; // only on the start screen
}
start();
