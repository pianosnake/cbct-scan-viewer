// Small DICOM reader for uncompressed CT / CBCT: one file per slice, or multi-frame.
const TS_IMPLICIT = '1.2.840.10008.1.2';
const TS_EXPLICIT = '1.2.840.10008.1.2.1';
const LONG_VR = new Set(['OB', 'OW', 'OF', 'OD', 'OL', 'OV', 'SQ', 'UC', 'UN', 'UR', 'UT', 'SV', 'UV']);
// Sequences to recognise when the file does not state value types (implicit VR)
const SEQUENCES = new Set([0x52009229, 0x52009230, 0x00289110, 0x00209113, 0x00209116, 0x00289145]);
const UNDEFINED = 0xffffffff;
const latin = new TextDecoder('latin1');

export function isDicom(buffer) {
  return buffer.byteLength > 132 && latin.decode(new Uint8Array(buffer, 128, 4)) === 'DICM';
}

function parseElements(dv, start, end, explicit, stopAtDelimiter = false) {
  const tags = new Map();
  let p = start;
  while (p + 8 <= end) {
    const tag = ((dv.getUint16(p, true) << 16) | dv.getUint16(p + 2, true)) >>> 0;
    p += 4;
    if (tag === 0xfffee00d || tag === 0xfffee0dd) {
      p += 4;
      if (stopAtDelimiter) return { tags, p };
      continue;
    }
    let vr = '', len;
    if (explicit) {
      vr = String.fromCharCode(dv.getUint8(p), dv.getUint8(p + 1));
      if (LONG_VR.has(vr)) { len = dv.getUint32(p + 4, true); p += 8; }
      else { len = dv.getUint16(p + 2, true); p += 4; }
    } else { len = dv.getUint32(p, true); p += 4; }

    if (tag === 0x7fe00010) {
      if (len === UNDEFINED) throw new Error('This DICOM file is compressed. Export it as uncompressed DICOM.');
      tags.set(tag, { p, len });
      p += len;
    } else if (vr === 'SQ' || len === UNDEFINED || (!explicit && SEQUENCES.has(tag))) {
      const items = [];
      const stop = len === UNDEFINED ? end : p + len;
      const nested = vr === 'UN' ? false : explicit;
      while (p + 8 <= stop) {
        const itemTag = ((dv.getUint16(p, true) << 16) | dv.getUint16(p + 2, true)) >>> 0;
        const itemLen = dv.getUint32(p + 4, true);
        p += 8;
        if (itemTag !== 0xfffee000) break;
        const r = parseElements(dv, p, itemLen === UNDEFINED ? stop : p + itemLen, nested, itemLen === UNDEFINED);
        items.push(r.tags);
        p = itemLen === UNDEFINED ? r.p : p + itemLen;
      }
      if (len !== UNDEFINED) p = stop;
      tags.set(tag, { items });
    } else {
      if (p + len > end) throw new Error('This DICOM file is incomplete.');
      tags.set(tag, { p, len });
      p += len;
    }
  }
  return { tags, p };
}

export function parseDicomFile(buffer) {
  if (!isDicom(buffer)) throw new Error('This is not a DICOM file.');
  const dv = new DataView(buffer);
  // The file meta group (0002) is always explicit; its end is where the group number changes
  let metaEnd = 132;
  while (metaEnd + 8 <= buffer.byteLength && dv.getUint16(metaEnd, true) === 2) {
    const vr = String.fromCharCode(dv.getUint8(metaEnd + 4), dv.getUint8(metaEnd + 5));
    metaEnd += LONG_VR.has(vr) ? 12 + dv.getUint32(metaEnd + 8, true) : 8 + dv.getUint16(metaEnd + 6, true);
  }
  const str = (tags, tag) => {
    const e = tags?.get(tag);
    return e && e.p !== undefined ? latin.decode(new Uint8Array(buffer, e.p, e.len)).replace(/[\0 ]+$/, '').trim() : undefined;
  };
  const meta = parseElements(dv, 132, metaEnd, true).tags;
  const ts = str(meta, 0x00020010) ?? TS_IMPLICIT;
  if (ts !== TS_IMPLICIT && ts !== TS_EXPLICIT) throw new Error('This DICOM file is compressed or big-endian. Export it as uncompressed DICOM.');
  const { tags } = parseElements(dv, metaEnd, buffer.byteLength, ts === TS_EXPLICIT);

  const nums = (t, tag) => {
    const v = str(t, tag)?.split('\\').map(Number);
    return v && v.every(Number.isFinite) ? v : undefined;
  };
  const us = (tag, d) => { const e = tags.get(tag); return e?.len >= 2 ? dv.getUint16(e.p, true) : d; };
  const sub = (t, tag) => t?.get(tag)?.items?.[0];
  const shared = sub(tags, 0x52009229);
  const perFrame = tags.get(0x52009230)?.items ?? [];
  const fg = (i, seq, tag) => nums(sub(perFrame[i], seq), tag) ?? nums(sub(shared, seq), tag);

  const pixel = tags.get(0x7fe00010);
  if (!pixel) return null; // for example a DICOMDIR or a report
  const frames = nums(tags, 0x00280008)?.[0] ?? 1;
  return {
    buffer,
    pixelOffset: pixel.p,
    pixelLength: pixel.len,
    series: str(tags, 0x0020000e) ?? '',
    description: str(tags, 0x0008103e) ?? '',
    date: str(tags, 0x00080020) ?? '',
    instance: nums(tags, 0x00200013)?.[0] ?? 0,
    rows: us(0x00280010), cols: us(0x00280011), frames,
    samples: us(0x00280002, 1),
    bits: us(0x00280100, 16), stored: us(0x00280101, 16), signed: us(0x00280103, 0) === 1,
    inverted: str(tags, 0x00280004) === 'MONOCHROME1',
    spacing: nums(tags, 0x00280030) ?? fg(0, 0x00289110, 0x00280030),
    thickness: (nums(tags, 0x00180088) ?? nums(tags, 0x00180050) ?? fg(0, 0x00289110, 0x00180050))?.[0],
    orientation: nums(tags, 0x00200037) ?? fg(0, 0x00209116, 0x00200037),
    positions: Array.from({ length: frames }, (_, i) => (frames === 1 ? nums(tags, 0x00200032) : undefined) ?? fg(i, 0x00209113, 0x00200032)),
    slope: (nums(tags, 0x00281053) ?? fg(0, 0x00289145, 0x00281053))?.[0] ?? 1,
    intercept: (nums(tags, 0x00281052) ?? fg(0, 0x00289145, 0x00281052))?.[0] ?? 0,
    window: { center: nums(tags, 0x00281050)?.[0], width: nums(tags, 0x00281051)?.[0] },
  };
}

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

export function groupSeries(files) {
  const groups = new Map();
  for (const f of files) {
    // A series can also hold a scout of another size: keep those apart
    const key = `${f.series}|${f.rows}x${f.cols}|${f.frames > 1 ? f.instance : ''}|${f.orientation?.map((v) => v.toFixed(3)) ?? ''}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(f);
  }
  return [...groups.values()].filter((g) => g.reduce((n, f) => n + f.frames, 0) >= 8);
}

export function buildDicomVolume(files) {
  const f0 = files[0];
  if (f0.samples !== 1 || f0.inverted || (f0.bits !== 16 && f0.bits !== 8)) throw new Error('Only greyscale 8 or 16-bit DICOM is supported.');
  const o = f0.orientation ?? [1, 0, 0, 0, 1, 0];
  const row = o.slice(0, 3), col = o.slice(3, 6), normal = cross(row, col);

  const slices = files.flatMap((f) => Array.from({ length: f.frames }, (_, i) => ({
    f, i, at: f.positions[i] ? dot(f.positions[i], normal) : undefined,
  })));
  const located = slices.every((s) => s.at !== undefined);
  slices.sort(located ? (a, b) => a.at - b.at : (a, b) => a.f.instance - b.f.instance || a.i - b.i);
  let dz = f0.thickness;
  if (located) {
    const gaps = slices.slice(1).map((s, i) => s.at - slices[i].at);
    if (gaps.some((g) => g < 1e-4)) throw new Error('This series has several images at the same position, so it is not a single volume.');
    dz = (slices.at(-1).at - slices[0].at) / (slices.length - 1);
    if (gaps.some((g) => Math.abs(g - dz) > dz * 0.25)) throw new Error('Slices are missing or unevenly spaced in this series.');
  }
  if (!dz || !f0.spacing) throw new Error('This DICOM series does not state its voxel size.');

  const nx = f0.cols, ny = f0.rows, nz = slices.length, n = nx * ny;
  const bytes = f0.bits / 8;
  const data = new Int16Array(n * nz);
  // Bring every slice to one signed 16-bit scale. Unsigned 16-bit data is shifted to fit.
  const shift = !f0.signed && f0.stored === 16 ? 32768 : 0;
  slices.forEach(({ f, i }, z) => {
    const at = f.pixelOffset + i * n * bytes;
    if ((i + 1) * n * bytes > f.pixelLength) throw new Error('This DICOM file is incomplete.');
    const Type = bytes === 1 ? Uint8Array : f.signed ? Int16Array : Uint16Array;
    const px = new Type(f.buffer.slice(at, at + n * bytes));
    const k = f.slope / f0.slope, b = (f.intercept - f0.intercept) / f0.slope;
    const same = k === 1 && b === 0;
    for (let j = 0, d = z * n; j < n; j++, d++) {
      const v = (same ? px[j] : Math.round(px[j] * k + b)) - shift;
      data[d] = v < -32768 ? -32768 : v > 32767 ? 32767 : v;
    }
  });
  const w = f0.window;
  return {
    kind: 'DICOM',
    dims: [nx, ny, nz],
    spacing: [f0.spacing[1], f0.spacing[0], dz],
    data,
    slope: f0.slope,
    intercept: f0.intercept + shift * f0.slope,
    padding: null,
    axes: [row, col, normal],
    jawRotation: null,
    cylinder: false,
    window: w.width > 0 && w.center !== undefined ? w : { center: 1000, width: 4600 },
  };
}
