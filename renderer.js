import { planeBasis, cross, RAD } from './lib/geometry.js';
import { BLOCK } from './lib/volume.js';

const VERT = `#version 300 es
void main() { gl_Position = vec4(vec2(gl_VertexID & 1, gl_VertexID >> 1) * 4.0 - 1.0, 0.0, 1.0); }`;

const HEAD = `#version 300 es
precision highp float; precision highp sampler3D;
uniform sampler3D vol;
uniform vec3 size;      // mm
uniform mat3 toGrid;    // patient mm -> grid mm
uniform vec2 corner;    // bottom left of this pane, in device px
uniform vec2 extent;    // pane size, in device px
uniform vec2 window;    // low, 1/width
out vec4 color;
`;

const SLICE = `${HEAD}
uniform vec3 origin, u, v, n;  // origin = patient point at the pane centre
uniform float mmPerPx, slab, rim;   // rim = radius of the scanned cylinder, 0 = none
uniform bool maxMode;
void main() {
  vec2 d = (gl_FragCoord.xy - corner - extent * 0.5) * mmPerPx;
  vec3 p = toGrid * (origin + u * d.x - v * d.y) / size + 0.5;
  if (any(lessThan(p, vec3(0.0))) || any(greaterThan(p, vec3(1.0))) || (rim > 0.0 && length((p.xy - 0.5) * size.xy) > rim)) { color = vec4(0.027, 0.031, 0.039, 1.0); return; }
  vec3 dn = toGrid * n / size;
  int count = slab > 0.0 ? clamp(int(ceil(slab / 0.15)), 2, 96) : 1;
  float sum = 0.0, top = -1e9;
  for (int i = 0; i < count; i++) {
    float at = count == 1 ? 0.0 : (float(i) / float(count - 1) - 0.5) * slab;
    float s = texture(vol, p + dn * at).r;
    sum += s; top = max(top, s);
  }
  float hu = maxMode ? top : sum / float(count);
  color = vec4(vec3(clamp((hu - window.x) * window.y, 0.0, 1.0)), 1.0);
}`;

const VOLUME = `${HEAD}
uniform sampler3D blocks;
uniform vec3 right, up, fwd, cutPoint, cutNormal, dims;  // dims = voxels in the half-size copy
uniform float mmPerPx, threshold, radius;
uniform vec2 shift;
uniform bool maxMode, cut;
const vec3 BG = vec3(0.027, 0.031, 0.039);
float at(vec3 g) { return texture(vol, g / size + 0.5).r; }
void main() {
  vec2 d = (gl_FragCoord.xy - extent * 0.5) * mmPerPx - shift;
  vec3 o = toGrid * (right * d.x + up * d.y - fwd * 1000.0), r = toGrid * fwd;
  r += vec3(lessThan(abs(r), vec3(1e-6))) * 1e-6;
  vec3 a = (-0.499 * size - o) / r, b = (0.499 * size - o) / r;
  vec3 lo = min(a, b), hi = max(a, b);
  float t0 = max(lo.x, max(lo.y, lo.z)), t1 = min(hi.x, min(hi.y, hi.z));
  if (radius > 0.0) {   // stay inside the scanned cylinder: its rim is all artefact
    float A = dot(r.xy, r.xy), B = dot(o.xy, r.xy), C = dot(o.xy, o.xy) - radius * radius, q = B * B - A * C;
    if (q < 0.0) { color = vec4(BG, 1.0); return; }
    q = sqrt(q); t0 = max(t0, (-B - q) / A); t1 = min(t1, (-B + q) / A);
  }
  bool capped = false;
  if (cut) {            // remove the half that is nearer the viewer
    vec3 cn = toGrid * cutNormal; float k = dot(cn, r);
    if (abs(k) > 1e-4) { float tc = dot(cn, toGrid * cutPoint - o) / k; if (tc > t0) { t0 = tc; capped = true; } }
  }
  if (t0 >= t1) { color = vec4(BG, 1.0); return; }

  vec3 voxel = size / dims;
  float stepMm = min(voxel.x, min(voxel.y, voxel.z)) * 0.6;
  float jump = min(voxel.x, min(voxel.y, voxel.z)) * ${BLOCK}.0;
  ivec3 last = textureSize(blocks, 0) - 1;
  float t = t0, top = -1e9; bool hit = false;
  for (int i = 0; i < 3000 && t < t1; i++) {
    vec3 g = o + r * t;
    ivec3 c = clamp(ivec3((g / size + 0.5) * dims / ${BLOCK}.0), ivec3(0), last);
    float best = texelFetch(blocks, c, 0).r;
    if (best < (maxMode ? max(top, window.x) : threshold)) { t += jump; continue; }
    float s = at(g);
    if (maxMode) top = max(top, s);
    else if (s >= threshold) { hit = true; break; }
    t += stepMm;
  }
  if (maxMode) { color = vec4(mix(BG, vec3(1.0), clamp((top - window.x) * window.y, 0.0, 1.0)), 1.0); return; }
  if (!hit) { color = vec4(BG, 1.0); return; }

  if (capped && t <= t0 + stepMm * 0.5) {  // the cut face shows the scan itself
    float s = clamp((at(o + r * t0) - window.x) * window.y, 0.0, 1.0);
    color = vec4(vec3(s) * vec3(1.0, 0.97, 0.9), 1.0); return;
  }
  float a0 = max(t - stepMm, t0), a1 = t;
  for (int i = 0; i < 6; i++) { float m = 0.5 * (a0 + a1); if (at(o + r * m) >= threshold) a1 = m; else a0 = m; }
  vec3 g = o + r * a1; vec2 e = vec2(voxel.x * 1.5, 0.0);
  vec3 grad = vec3(at(g + e.xyy) - at(g - e.xyy), at(g + e.yxy) - at(g - e.yxy), at(g + e.yyx) - at(g - e.yyx));
  vec3 normal = -normalize(grad + 1e-5);
  vec3 eye = -normalize(r), lamp = normalize(eye + toGrid * (up * 0.55 - right * 0.35));
  float diffuse = max(dot(normal, lamp), 0.0), facing = max(dot(normal, eye), 0.0);
  float shine = pow(max(dot(normal, normalize(lamp + eye)), 0.0), 40.0);
  float inside = at(g + r * 0.7);          // enamel and metal are denser than bone
  vec3 base = mix(vec3(0.80, 0.70, 0.56), vec3(0.95, 0.93, 0.88), smoothstep(2600.0, 4200.0, inside));
  base = mix(base, vec3(0.70, 0.76, 0.84), smoothstep(7000.0, 12000.0, inside));
  color = vec4(base * (0.16 + 0.62 * diffuse + 0.26 * facing) + shine * 0.16, 1.0);
}`;

const COPY = `#version 300 es
precision highp float;
uniform sampler2D img; uniform vec2 corner, extent; out vec4 color;
void main() { color = texture(img, (gl_FragCoord.xy - corner) / extent); }`;

export function camera({ yaw, pitch }) {
  const cy = Math.cos(yaw * RAD), sy = Math.sin(yaw * RAD), cp = Math.cos(pitch * RAD), sp = Math.sin(pitch * RAD);
  const fwd = [sy * cp, cy * cp, -sp], right = [cy, -sy, 0];
  return { fwd, right, up: cross(right, fwd) };
}

export class Renderer {
  constructor(canvas) {
    const gl = this.gl = canvas.getContext('webgl2', { antialias: false, alpha: false, powerPreference: 'high-performance' });
    if (!gl) throw new Error('This browser has no WebGL 2, which the viewer needs. Try a current Chrome, Firefox or Safari.');
    this.canvas = canvas;
    this.build();
  }

  build() {
    const gl = this.gl;
    this.programs = { slice: this.program(SLICE), volume: this.program(VOLUME), copy: this.program(COPY) };
    gl.bindVertexArray(gl.createVertexArray());
    this.target = gl.createTexture();
    this.frame = gl.createFramebuffer();
    this.targetSize = [0, 0];
    this.textures = [];
  }

  program(frag) {
    const gl = this.gl, p = gl.createProgram();
    for (const [type, src] of [[gl.VERTEX_SHADER, VERT], [gl.FRAGMENT_SHADER, frag]]) {
      const s = gl.createShader(type);
      gl.shaderSource(s, src); gl.compileShader(s); gl.attachShader(p, s);
    }
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS) && !gl.isContextLost()) {
      throw new Error(`Shader error: ${gl.getAttachedShaders(p).map((s) => gl.getShaderInfoLog(s)).join('\n') || gl.getProgramInfoLog(p)}`);
    }
    const at = {};
    for (let i = 0; i < gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS); i++) {
      const { name } = gl.getActiveUniform(p, i);
      at[name] = gl.getUniformLocation(p, name);
    }
    return { p, at };
  }

  texture3D(dims, data, filter) {
    const gl = this.gl, t = gl.createTexture();
    const max = gl.getParameter(gl.MAX_3D_TEXTURE_SIZE);
    if (dims.some((d) => d > max)) throw new Error(`This scan is too large for the graphics card (limit ${max} voxels per side).`);
    gl.bindTexture(gl.TEXTURE_3D, t);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texStorage3D(gl.TEXTURE_3D, 1, gl.R16F, ...dims);
    const layer = dims[0] * dims[1], chunk = 64; // upload in parts to keep single calls small
    for (let z = 0; z < dims[2]; z += chunk) {
      const n = Math.min(chunk, dims[2] - z);
      gl.texSubImage3D(gl.TEXTURE_3D, 0, 0, 0, z, dims[0], dims[1], n, gl.RED, gl.HALF_FLOAT, data.subarray(z * layer, (z + n) * layer));
    }
    for (const w of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T, gl.TEXTURE_WRAP_R]) gl.texParameteri(gl.TEXTURE_3D, w, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, filter);
    if (gl.getError() === gl.OUT_OF_MEMORY) throw new Error('This scan does not fit in graphics memory.');
    return t;
  }

  setVolume(v) {
    const gl = this.gl;
    this.textures.forEach((t) => gl.deleteTexture(t));
    this.textures = [];
    this.textures.push(this.texture3D(v.dims, v.full, gl.LINEAR));
    this.textures.push(this.texture3D(v.small.dims, v.small.data, gl.LINEAR));
    this.textures.push(this.texture3D(v.blocks.dims, v.blocks.data, gl.NEAREST));
    this.vol = v;
    // Patient to grid: rows are the grid axes. WebGL wants columns.
    this.toGrid = [0, 1, 2].flatMap((c) => v.axes.map((a) => a[c]));
    this.radius = v.cylinder ? Math.min(v.size[0], v.size[1]) * 0.5 * 0.965 : 0;
  }

  use(name, view, corner, extent) {
    const gl = this.gl, { p, at } = this.programs[name];
    gl.useProgram(p);
    gl.uniform2fv(at.corner, corner);
    gl.uniform2fv(at.extent, extent);
    if (name === 'copy') return at;
    gl.uniform3fv(at.size, this.vol.size);
    gl.uniformMatrix3fv(at.toGrid, false, this.toGrid);
    gl.uniform2f(at.window, view.center - view.width / 2, 1 / view.width);
    return at;
  }

  bind(unit, target, texture, location) {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(target, texture);
    gl.uniform1i(location, unit);
  }

  area(rect) { // CSS rect in the canvas -> device px, origin bottom left
    const k = this.canvas.width / this.canvas.clientWidth;
    const x = Math.round(rect.x * k), w = Math.round(rect.w * k), h = Math.round(rect.h * k);
    return { corner: [x, this.canvas.height - Math.round(rect.y * k) - h], extent: [w, h], k };
  }

  begin() {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.disable(gl.SCISSOR_TEST);
    gl.clearColor(0.17, 0.19, 0.23, 1); // shows only in the gaps between panes
    gl.clear(gl.COLOR_BUFFER_BIT);
  }

  slice(rect, view, pane, origin) {
    const gl = this.gl, { corner, extent, k } = this.area(rect);
    const b = planeBasis(pane.plane, view.turn);
    gl.viewport(...corner, ...extent);
    gl.enable(gl.SCISSOR_TEST); gl.scissor(...corner, ...extent);
    const at = this.use('slice', view, corner, extent);
    this.bind(0, gl.TEXTURE_3D, this.textures[0], at.vol);
    gl.uniform3fv(at.origin, origin);
    gl.uniform3fv(at.u, b.u); gl.uniform3fv(at.v, b.v); gl.uniform3fv(at.n, b.n);
    gl.uniform1f(at.mmPerPx, pane.mmPerPx / k);
    gl.uniform1f(at.slab, view.slab);
    gl.uniform1f(at.rim, this.vol.cylinder ? this.vol.size[0] / 2 : 0);
    gl.uniform1i(at.maxMode, view.slabMode === 'max' ? 1 : 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  // Ray-march into a texture only when something 3D changed; copy it otherwise
  volume3D(rect, view, scale, dirty) {
    const gl = this.gl;
    if (dirty) {
      const w = Math.max(1, Math.round(rect.w * scale)), h = Math.max(1, Math.round(rect.h * scale));
      gl.disable(gl.SCISSOR_TEST);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.target);
      if (this.targetSize[0] !== w || this.targetSize[1] !== h) {
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
        for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
        this.targetSize = [w, h];
      }
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.frame);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.target, 0);
      gl.bindTexture(gl.TEXTURE_2D, null);
      gl.viewport(0, 0, w, h);
      const at = this.use('volume', view, [0, 0], [w, h]);
      const cam = camera(view.camera);
      this.bind(0, gl.TEXTURE_3D, this.textures[1], at.vol);
      this.bind(1, gl.TEXTURE_3D, this.textures[2], at.blocks);
      gl.uniform3fv(at.right, cam.right); gl.uniform3fv(at.up, cam.up); gl.uniform3fv(at.fwd, cam.fwd);
      gl.uniform3fv(at.dims, this.vol.small.dims);
      gl.uniform1f(at.mmPerPx, view.camera.mmPerPx / scale);
      gl.uniform2fv(at.shift, view.camera.shift);
      gl.uniform1f(at.threshold, view.threshold);
      gl.uniform1f(at.radius, this.radius);
      gl.uniform1i(at.maxMode, view.mode3d === 'max' ? 1 : 0);
      gl.uniform1i(at.cut, view.cut === 'none' ? 0 : 1);
      gl.uniform3fv(at.cutPoint, view.point);
      gl.uniform3fv(at.cutNormal, view.cut === 'none' ? [0, 0, 1] : planeBasis(view.cut, view.turn).n);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }
    const { corner, extent } = this.area(rect);
    gl.viewport(...corner, ...extent);
    gl.enable(gl.SCISSOR_TEST); gl.scissor(...corner, ...extent);
    const at = this.use('copy', view, corner, extent);
    this.bind(0, gl.TEXTURE_2D, this.target, at.img);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
}
