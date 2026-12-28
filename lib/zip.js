// Minimal zip reader for a Blob. Reads only the entries that are asked for.
export async function listZip(blob) {
  const tailStart = Math.max(0, blob.size - 65557);
  const tail = new DataView(await blob.slice(tailStart).arrayBuffer());
  let eocd = -1;
  for (let i = tail.byteLength - 22; i >= 0; i--) {
    if (tail.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('Not a zip file, or the zip is incomplete.');
  const count = tail.getUint16(eocd + 10, true);
  const size = tail.getUint32(eocd + 12, true);
  const start = tail.getUint32(eocd + 16, true);
  if (count === 0xffff || start === 0xffffffff) throw new Error('Zip64 archives are not supported. Unzip it and open the files instead.');

  const buf = await blob.slice(start, start + size).arrayBuffer();
  const dv = new DataView(buf);
  const text = new TextDecoder();
  const entries = [];
  for (let n = 0, p = 0; n < count; n++) {
    if (dv.getUint32(p, true) !== 0x02014b50) throw new Error('The zip directory is damaged.');
    const nameLen = dv.getUint16(p + 28, true);
    const name = text.decode(new Uint8Array(buf, p + 46, nameLen));
    if (!name.endsWith('/')) {
      entries.push({
        name,
        encrypted: (dv.getUint16(p + 8, true) & 1) === 1,
        method: dv.getUint16(p + 10, true),
        compressedSize: dv.getUint32(p + 20, true),
        size: dv.getUint32(p + 24, true),
        offset: dv.getUint32(p + 42, true),
      });
    }
    p += 46 + nameLen + dv.getUint16(p + 30, true) + dv.getUint16(p + 32, true);
  }
  return entries;
}

export async function readZipEntry(blob, entry) {
  if (entry.encrypted) throw new Error(`${entry.name} is password protected.`);
  const head = new DataView(await blob.slice(entry.offset, entry.offset + 30).arrayBuffer());
  const start = entry.offset + 30 + head.getUint16(26, true) + head.getUint16(28, true);
  const data = blob.slice(start, start + entry.compressedSize);
  if (entry.method === 0) return data.arrayBuffer();
  if (entry.method !== 8) throw new Error(`${entry.name} uses an unsupported zip compression method.`);
  const out = await new Response(data.stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer();
  if (out.byteLength !== entry.size) throw new Error(`${entry.name} is damaged in the zip.`);
  return out;
}
