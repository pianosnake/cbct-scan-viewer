// Reads and prepares scans away from the page so the interface stays responsive.
import { listZip, readZipEntry } from './lib/zip.js';
import { isMorita, parseMorita } from './lib/morita.js';
import { isDicom, parseDicomFile, groupSeries, buildDicomVolume } from './lib/dicom.js';
import { prepare } from './lib/volume.js';
import { dateFromName } from './lib/names.js';

const opened = new Map(); // id -> () => parsed volume
let nextId = 1;

const progress = (text, value) => postMessage({ type: 'progress', text, value });

async function open(files) {
  progress('Loading...', null);
  const sources = []; // { name, read }
  for (const f of files) {
    const magic = new DataView(await f.slice(0, 4).arrayBuffer());
    if (magic.byteLength === 4 && magic.getUint32(0, true) === 0x04034b50) {
      for (const e of await listZip(f)) {
        if (/\.(exe|dll|pdf|bmp|jpe?g|png|xml|txt|csv|ini|pak|manifest|cjstyles|html?)$/i.test(e.name)) continue;
        sources.push({ name: e.name, read: () => readZipEntry(f, e) });
      }
    } else sources.push({ name: f.webkitRelativePath || f.name, read: () => f.arrayBuffer() });
  }

  const scans = [], dicoms = [];
  let problem = null;
  for (const [i, s] of sources.entries()) {
    progress('Loading...', i / sources.length);
    if (/\.vol$/i.test(s.name)) {
      const id = `file-${nextId++}`;
      opened.set(id, async () => {
        const buf = await s.read();
        if (!isMorita(buf)) throw new Error('This .vol file is not from a J. Morita scanner, so it cannot be read.');
        return parseMorita(buf);
      });
      scans.push({ id, date: dateFromName(s.name), name: s.name.split('/').at(-1) });
      continue;
    }
    try {
      const buf = await s.read();
      const d = isDicom(buf) ? parseDicomFile(buf) : null;
      if (d) dicoms.push(d);
    } catch (e) { problem ??= e; }
  }
  for (const g of groupSeries(dicoms)) {
    const id = `file-${nextId++}`;
    opened.set(id, async () => buildDicomVolume(g));
    scans.push({ id, date: /^\d{8}$/.test(g[0].date) ? g[0].date : null, name: g[0].description || 'DICOM series', count: g.reduce((n, f) => n + f.frames, 0) });
  }
  if (!scans.length) throw problem ?? new Error('No scan found. Open a J. Morita .vol file, a DICOM folder, or a zip of either.');
  scans.sort((a, b) => (b.count ?? 0) - (a.count ?? 0) || (b.date ?? '').localeCompare(a.date ?? ''));
  return scans;
}

onmessage = async ({ data: m }) => {
  try {
    if (m.type === 'open') postMessage({ type: 'opened', scans: await open(m.files) });
    if (m.type === 'load') {
      const parsed = await opened.get(m.id)();
      progress('Loading...', null);
      const v = prepare(parsed);
      postMessage({ type: 'loaded', request: m.request, volume: v }, [v.data.buffer, v.full.buffer, v.small.data.buffer, v.blocks.data.buffer]);
    }
  } catch (e) {
    postMessage({ type: 'error', request: m.request, message: e.message });
  }
};
