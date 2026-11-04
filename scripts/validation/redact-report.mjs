// The Playwright HTML report embeds its test log as a base64 zip, with a step title for everything
// typed: passwords, PINs and one-time codes included. A secret scanner cannot see inside the zip.
// redactReport blanks the typed text in those titles and throws if a given secret is still anywhere
// in the report, so an unredacted report is never written (N-81).
import { crc32, deflateRawSync, inflateRawSync } from 'node:zlib';

const ZIP = /(data:application\/zip;base64,)([A-Za-z0-9+/=]+)/;

function readZip(buf) {
  let end = buf.length - 22;
  while (end >= 0 && buf.readUInt32LE(end) !== 0x06054b50) end--;
  if (end < 0) throw new Error('report: the embedded zip has no end record');
  const files = [];
  let p = buf.readUInt32LE(end + 16);
  for (let i = buf.readUInt16LE(end + 10); i > 0; i--) {
    const nameLen = buf.readUInt16LE(p + 28);
    const local = buf.readUInt32LE(p + 42);
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const raw = buf.subarray(start, start + buf.readUInt32LE(p + 20));
    files.push({ name: buf.toString('utf8', p + 46, p + 46 + nameLen), data: buf.readUInt16LE(p + 10) === 0 ? raw : inflateRawSync(raw) });
    p += 46 + nameLen + buf.readUInt16LE(p + 30) + buf.readUInt16LE(p + 32);
  }
  return files;
}

function writeZip(files) {
  const parts = [];
  const central = [];
  let offset = 0;
  for (const { name, data } of files) {
    const n = Buffer.from(name);
    const body = deflateRawSync(data);
    const common = Buffer.alloc(26);
    common.writeUInt16LE(20, 0); // version needed
    common.writeUInt16LE(0x0800, 2); // UTF-8 names
    common.writeUInt16LE(8, 4); // deflate
    common.writeUInt16LE(0x21, 8); // 1980-01-01: the date carries nothing
    common.writeUInt32LE(crc32(data), 10);
    common.writeUInt32LE(body.length, 14);
    common.writeUInt32LE(data.length, 18);
    common.writeUInt16LE(n.length, 22);
    const sig = Buffer.alloc(4);
    sig.writeUInt32LE(0x04034b50);
    parts.push(sig, common, n, body);
    const head = Buffer.alloc(46);
    head.writeUInt32LE(0x02014b50, 0);
    head.writeUInt16LE(20, 4); // version made by
    common.copy(head, 6);
    head.writeUInt32LE(offset, 42);
    central.push(head, n);
    offset += 30 + n.length + body.length;
  }
  const dir = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(dir.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, dir, end]);
}

const blank = (o) => {
  if (Array.isArray(o)) return o.map(blank);
  if (o && typeof o === 'object') {
    return Object.fromEntries(
      Object.entries(o).map(([k, v]) => [k, k === 'title' && typeof v === 'string' ? v.replace(/^(Fill|Type) ".*"/s, '$1 "[typed text]"') : blank(v)]),
    );
  }
  return o;
};

/** @param {string} html the report @param {string[]} secrets values that must not survive @returns {string} */
export function redactReport(html, secrets) {
  const match = html.match(ZIP);
  if (!match) throw new Error('report: no embedded zip found');
  const files = readZip(Buffer.from(match[2], 'base64')).map(({ name, data }) => ({
    name,
    data: name.endsWith('.json') ? Buffer.from(JSON.stringify(blank(JSON.parse(data.toString('utf8'))))) : data,
  }));
  const texts = [html.replace(ZIP, ''), ...files.map((f) => f.data.toString('utf8'))];
  for (const s of secrets.filter(Boolean)) {
    if (texts.some((t) => t.includes(s))) throw new Error('report: a secret is still in the report after redaction; not writing it');
  }
  return html.replace(ZIP, (_, prefix) => prefix + writeZip(files).toString('base64'));
}
