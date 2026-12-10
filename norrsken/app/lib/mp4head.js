'use strict';
/**
 * An MP4 as ffmpeg writes it has its index (moov) last. A player that streams it wants the index first, which ffmpeg
 * can do (+faststart) only by reading and writing the whole file once more – and the whole file is never in one place
 * here (it leaves for the Time Capsule in parts while it is written). So the start of the file is made afresh: the
 * same ftyp, the same moov with every chunk address moved, and a new mdat header. The picture and sound are untouched.
 */
const INSIDE = new Set(['moov', 'trak', 'mdia', 'minf', 'stbl']);

/** The boxes between a and z: [{ type, at, size, head }]. Throws when they don't add up. */
function boxes(buf, a, z) {
  const out = [];
  while (a < z) {
    if (z - a < 8) throw new Error('trasig MP4 (kort box)');
    let size = buf.readUInt32BE(a);
    let head = 8;
    if (size === 1) { size = Number(buf.readBigUInt64BE(a + 8)); head = 16; } else if (size === 0) size = z - a;
    if (size < head || a + size > z) throw new Error('trasig MP4 (box utanför)');
    out.push({ type: buf.toString('latin1', a + 4, a + 8), at: a, size, head });
    a += size;
  }
  return out;
}

const box = (type, parts) => {
  const size = 8 + parts.reduce((n, p) => n + p.length, 0);
  const h = Buffer.alloc(8);
  h.writeUInt32BE(size, 0);
  h.write(type, 4, 'latin1');
  return Buffer.concat([h, ...parts], size);
};

/** A chunk address table (32 or 64 bit) as a 64-bit one with every address moved by `delta`. */
function co64(buf, b, delta) {
  const p = b.at + b.head;
  const n = buf.readUInt32BE(p + 4);
  const wide = b.type === 'co64';
  if (p + 8 + n * (wide ? 8 : 4) > b.at + b.size) throw new Error('trasig MP4 (adresstabell)');
  const t = Buffer.alloc(8 + n * 8);
  buf.copy(t, 0, p, p + 8);
  for (let i = 0; i < n; i++) {
    const v = (wide ? Number(buf.readBigUInt64BE(p + 8 + i * 8)) : buf.readUInt32BE(p + 8 + i * 4)) + delta;
    if (v < 0) throw new Error('trasig MP4 (adress)');
    t.writeBigUInt64BE(BigInt(v), 8 + i * 8);
  }
  return box('co64', [t]);
}

function move(buf, b, delta) {
  if (b.type === 'stco' || b.type === 'co64') return co64(buf, b, delta);
  if (!INSIDE.has(b.type)) return buf.subarray(b.at, b.at + b.size);
  return box(b.type, boxes(buf, b.at + b.head, b.at + b.size).map(x => move(buf, x, delta)));
}

/**
 * The new start of the file. ftyp, moov: the boxes as ffmpeg wrote them; from: where the picture and sound began in
 * ffmpeg's file; bytes: how many there are.
 */
function head(ftyp, moov, from, bytes) {
  const m = boxes(moov, 0, moov.length)[0];
  if (!m || m.type !== 'moov' || m.size !== moov.length) throw new Error('trasig MP4 (index)');
  const len = ftyp.length + move(moov, m, 0).length + 16; // the size does not depend on the addresses
  const mdat = Buffer.alloc(16);
  mdat.writeUInt32BE(1, 0);
  mdat.write('mdat', 4, 'latin1');
  mdat.writeBigUInt64BE(BigInt(bytes + 16), 8);
  const out = Buffer.concat([ftyp, move(moov, m, len - from), mdat]);
  if (out.length !== len) throw new Error('trasig MP4 (längd)');
  return out;
}

module.exports = { boxes, head };
