'use strict';
/**
 * A downloaded film on the Time Capsule. It can't be mounted (SMB1, see smb.js) and a film is far too big for memory,
 * so it lies there in parts of 8 MB: Norrsken/downloads/<folder>/head.bin, c00000.bin, c00001.bin …, which one after
 * the other are an ordinary MP4 with its index first.
 *
 * Writing: ffmpeg writes its MP4 into memory. Every finished 8 MB is copied out as a part, its place in ffmpeg's file
 * is given back (a hole is punched: the file keeps its length, not its memory) and the part goes to the Time Capsule.
 * When the Time Capsule is slower than the provider, ffmpeg is held (SIGSTOP) until there is room again.
 * Reading: the parts asked for come back into memory, a few ahead of the player, and leave again.
 */
const { execFile } = require('child_process');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const { Readable } = require('stream');
const smb = require('./smb');
const membuf = require('./membuf');
const mp4 = require('./mp4head');

const PART = +process.env.NSK_DL_PART || 8 << 20;
const FALLOCATE = process.env.FALLOCATE_PATH || 'fallocate';
const GRACE_MS = +process.env.NSK_TC_GRACE_MS || 180e3; // the Time Capsule may sleep or be away this long
const PER_LOGIN = 6;
const mb = (name, d) => (+process.env[name] || d) * 1e6;
const writeMax = () => (process.env.NSK_DL_MAX_MB ? mb('NSK_DL_MAX_MB') : membuf.budget(200e6, 64e6));
const readMax = () => (process.env.NSK_DL_PLAY_MB ? mb('NSK_DL_PLAY_MB') : membuf.budget(160e6, 48e6));
const root = () => process.env.NSK_DL_STAGE_DIR || membuf.dir('norrsken-dl');
const partName = (k) => 'c' + String(k).padStart(5, '0') + '.bin';
const remote = (folder) => smb.dir + '/downloads/' + folder;
const sleep = (ms) => new Promise(ok => setTimeout(ok, ms));
const run = (bin, args) => new Promise((ok, no) => execFile(bin, args, { timeout: 20000 }, (e, out) => (e ? no(e) : ok(String(out)))));

/** What an earlier run left in memory. */
function cleanStart() { if (root()) try { fs.rmSync(root(), { recursive: true, force: true }); } catch (_) { /* nothing there */ } }

/** Can memory be given back in the middle of a file? (asked once; without it a film would fill the memory) */
let punch = null;
async function canPunch() {
  if (punch) return true;
  const f = path.join(root(), 'punch-' + process.pid);
  try {
    fs.mkdirSync(root(), { recursive: true });
    fs.writeFileSync(f, Buffer.alloc(1 << 20, 1));
    await run(FALLOCATE, ['-p', '-o', '0', '-l', String(1 << 20), f]);
    const st = fs.statSync(f);
    punch = st.size === 1 << 20 && st.blocks * 512 < 1 << 19;
  } catch (_) { punch = false; } finally { fs.rmSync(f, { force: true }); }
  return punch;
}

/** '' when a download can go to the Time Capsule now, otherwise why not. */
async function problem(bytes) {
  if (!root()) return 'Inget minnesutrymme för nedladdningen (/dev/shm saknas)';
  if (!(await canPunch())) return 'Nedladdning till Time Capsule fungerar inte i den här installationen (fallocate saknas)';
  let st = smb.info().ok ? await smb.check() : { ok: false };
  for (let i = 0; i < 4 && !st.ok; i++) { if (i) await sleep(5000); st = await smb.check(true); } // its disk may be asleep
  if (!st.ok) return 'Time Capsule svarar inte' + (st.err ? ' (' + st.err + ')' : '');
  if (st.free && st.free - (bytes || 0) < 1.5e9) return 'För lite ledigt utrymme på Time Capsule';
  return '';
}

/* ------------------------------------------------------------------ writing */
class Writer {
  constructor(folder) {
    this.folder = folder;
    this.local = path.join(root(), folder);
    this.file = path.join(this.local, 'film.mp4'); // what ffmpeg writes
    this.max = writeMax();
    // ffmpeg writes the index after the last picture: the newest bytes stay, they may turn out to be that
    this.lag = process.env.NSK_DL_LAG ? +process.env.NSK_DL_LAG : Math.min(48e6, this.max * 0.3);
    this.from = 0; // where picture and sound begin in ffmpeg's file
    this.ftyp = null;
    this.parts = 0;
    this.ready = []; // parts cut out, not on the Time Capsule yet
    this.held = false;
    this.err = '';
    this.peak = 0;
    this.stopped = false;
    fs.mkdirSync(this.local, { recursive: true });
  }

  /** Follow this ffmpeg until it ends. onFail is called once when the download can't go on. */
  follow(proc, onFail) {
    this.proc = proc;
    this.onFail = onFail;
    this.watch = setInterval(() => this.balance(), 100); // often: a fast provider writes tens of MB a second
    this.watch.unref();
    this.cutting = this.loop(() => this.cut(false), 200);
    this.sending = this.loop(() => this.send(), 300);
  }
  async loop(fn, ms) {
    while (!this.stopped && !this.ended) {
      try { await fn(); } catch (e) { this.fail(e.message); return; }
      await sleep(ms);
    }
  }
  fail(why) {
    if (this.err || this.stopped) return;
    this.err = why;
    if (this.onFail) this.onFail(why);
  }

  used() {
    let n = 0;
    try { for (const f of fs.readdirSync(this.local)) { const s = fs.statSync(path.join(this.local, f)); n += Math.min(s.size, s.blocks * 512); } } catch (_) { /* going away */ }
    if (n > this.peak) this.peak = n;
    return n;
  }
  /** Hold ffmpeg while the buffer is full, let it go on when there is room. */
  balance() {
    const n = this.used();
    if (!this.proc || this.ended) return;
    if (!this.held && n > this.max * 0.75) { this.held = true; this.drained = false; try { this.proc.kill('SIGSTOP'); } catch (_) { /* gone */ } }
    // also when everything that can leave has left: holding on would be for ever
    else if (this.held && (n < this.max * 0.55 || (!this.ready.length && this.drained))) this.release();
  }
  release() { if (this.held) { this.held = false; try { this.proc.kill('SIGCONT'); } catch (_) { /* gone */ } } }

  async start(fd) {
    const b = Buffer.alloc(256);
    const { bytesRead } = await fd.read(b, 0, 256, 0);
    let at = 0;
    while (at + 8 <= bytesRead) { // ftyp, free, mdat (its size is not filled in until the end)
      const type = b.toString('latin1', at + 4, at + 8);
      if (type === 'mdat') { this.from = at + 8; return true; }
      const size = b.readUInt32BE(at);
      if (size < 8 || (type !== 'ftyp' && type !== 'free')) throw new Error('Oväntad början på MP4-filen');
      if (type === 'ftyp') this.ftyp = Buffer.from(b.subarray(at, at + size));
      at += size;
    }
    return false;
  }

  /** Cut finished parts out of ffmpeg's file. end: where picture and sound end (known when ffmpeg is done). */
  async cut(end) {
    this.balance();
    let fd;
    try { fd = await fsp.open(this.file, 'r'); } catch (_) { return; } // not yet
    try {
      const size = (await fd.stat()).size;
      if (!this.from && (size < 64 || !(await this.start(fd)))) return;
      const upTo = end || size - this.lag;
      for (;;) {
        const a = this.from + this.parts * PART;
        const len = end ? Math.min(PART, end - a) : PART;
        if (len <= 0 || a + len > upTo || this.stopped) break;
        const buf = Buffer.allocUnsafe(len);
        let got = 0;
        while (got < len) { const r = await fd.read(buf, got, len - got, a + got); if (!r.bytesRead) throw new Error('Filen blev kortare än väntat'); got += r.bytesRead; }
        const name = partName(this.parts);
        await fsp.writeFile(path.join(this.local, name), buf);
        await run(FALLOCATE, ['-p', '-o', String(a), '-l', String(len), this.file]).catch(() => { throw new Error('Minnet kunde inte lämnas tillbaka (fallocate)'); });
        this.parts++;
        this.ready.push(name);
        this.balance();
      }
      if (this.held) this.drained = true; // nothing more to cut until ffmpeg goes on
    } finally { await fd.close(); }
  }

  /** Parts to the Time Capsule, several per login. */
  async send() {
    const names = this.ready.slice(0, PER_LOGIN);
    if (!names.length) return;
    let r = this.made ? { ok: true } : await smb.ensure(remote(this.folder));
    if (r.ok) { this.made = true; r = await smb.put(this.local, names, remote(this.folder)); }
    if (this.stopped) return;
    if (!r.ok) {
      if (!this.away) { this.away = Date.now(); console.error('[nedladdning] kunde inte skriva till Time Capsule:', r.err); }
      if (Date.now() - this.away > GRACE_MS) throw new Error('Time Capsule svarar inte (' + r.err + ')');
      await sleep(Math.min(3000, GRACE_MS / 4));
      return;
    }
    if (this.away) { this.away = 0; console.log('[nedladdning] Time Capsule är tillbaka'); }
    this.ready.splice(0, names.length);
    for (const n of names) if (n !== partName(0)) fs.rmSync(path.join(this.local, n), { force: true }); // the first one is needed to read the sound tracks
    this.balance();
  }

  /** ffmpeg is done: the rest, the start of the file, and a check that everything is there. Resolves to what to save. */
  async finish(probe) {
    this.ended = true;
    clearInterval(this.watch);
    await Promise.all([this.cutting, this.sending]);
    if (this.err) throw new Error(this.err);
    const fd = await fsp.open(this.file, 'r');
    let moov;
    let end;
    try {
      const size = (await fd.stat()).size;
      if (!this.from && !(await this.start(fd))) throw new Error('Leverantören skickade ingen film (tom fil)');
      const h = Buffer.alloc(16);
      await fd.read(h, 0, 16, this.from - 16);
      // over 4 GB ffmpeg uses the empty box in front of mdat for a 64-bit size
      end = h.readUInt32BE(0) === 1 && h.toString('latin1', 4, 8) === 'mdat' ? this.from - 16 + Number(h.readBigUInt64BE(8)) : this.from - 8 + h.readUInt32BE(8);
      if (end < this.from + this.parts * PART || end >= size || size - end > 200e6) throw new Error('MP4-filens index hittades inte');
      const tail = Buffer.alloc(size - end);
      await fd.read(tail, 0, tail.length, end);
      const b = mp4.boxes(tail, 0, tail.length).find(x => x.type === 'moov');
      if (!b) throw new Error('MP4-filens index hittades inte');
      moov = Buffer.from(tail.subarray(b.at, b.at + b.size));
    } finally { await fd.close(); }
    const bytes = end - this.from;
    const head = mp4.head(this.ftyp, moov, this.from, bytes);
    await fsp.writeFile(path.join(this.local, 'head.bin'), head);
    await this.cut(end);
    if (this.from + bytes > this.from + this.parts * PART) throw new Error('Filen blev inte hel');
    fs.rmSync(this.file, { force: true });
    this.ready.push('head.bin');
    while (this.ready.length && !this.stopped) await this.send();
    if (this.stopped) throw new Error('avbruten');
    const there = await smb.sizes(remote(this.folder));
    const wrong = !there || there.get('head.bin') !== head.length || Array.from({ length: this.parts }, (_, k) => k).some(k => there.get(partName(k)) !== (k < this.parts - 1 ? PART : bytes - PART * (this.parts - 1)));
    if (wrong) throw new Error('Filen på Time Capsule är inte hel');
    let pr = null;
    if (probe) {
      // the start and the first part, and nothing (no memory either) up to the full length: enough to read the tracks
      const f = path.join(this.local, 'probe.mp4');
      try {
        await fsp.writeFile(f, head);
        await fsp.appendFile(f, await fsp.readFile(path.join(this.local, partName(0))));
        await fsp.truncate(f, head.length + bytes);
        pr = await probe(f);
      } catch (_) { /* played without the list of sound tracks */ }
    }
    this.clean();
    return { folder: this.folder, part: PART, parts: this.parts, head: head.length, size: head.length + bytes, probe: pr ? { audio: pr.audio || [], dur: pr.dur || 0 } : null };
  }

  clean() { fs.rmSync(this.local, { recursive: true, force: true }); }
  /** Given up: nothing is left in memory (what is on the Time Capsule is removed by the list's own tidying). */
  async stop() {
    this.stopped = true;
    clearInterval(this.watch);
    this.release();
    await Promise.all([this.cutting, this.sending]).catch(() => {});
    this.clean();
  }
}

/* ------------------------------------------------------------------ reading */
const cache = new Map(); // folder/name → { f, size, at, refs }
const coming = new Map(); // folder/name → promise
const ahead = new Set(); // folders being read ahead in

function evict(need) {
  let n = need;
  for (const c of cache.values()) n += c.size;
  for (const [k, c] of [...cache].sort((a, b) => a[1].at - b[1].at)) {
    if (n <= readMax()) break;
    if (c.refs) continue;
    cache.delete(k);
    n -= c.size;
    fs.rmSync(c.f, { force: true });
  }
}
function fetchParts(t, names, first) {
  const dir = path.join(root(), 'play', t.folder);
  evict(names.length * t.part);
  const p = (async () => {
    fs.mkdirSync(dir, { recursive: true });
    let r = { ok: false, err: '' };
    for (let i = 0; i < 2 && !r.ok; i++) r = await smb.getMany(dir, remote(t.folder), names, first);
    for (const n of names) { try { const f = path.join(dir, n); cache.set(t.folder + '/' + n, { f, size: fs.statSync(f).size, at: Date.now(), refs: 0 }); } catch (_) { /* did not come */ } }
    if (!r.ok) throw new Error(r.err || 'Time Capsule svarar inte');
  })().finally(() => { for (const n of names) coming.delete(t.folder + '/' + n); });
  p.catch(() => {});
  for (const n of names) coming.set(t.folder + '/' + n, p);
  return p;
}
/** A part in memory, held until done() is called. */
async function take(t, name) {
  const key = t.folder + '/' + name;
  for (let i = 0; i < 3; i++) {
    const c = cache.get(key);
    if (c) { c.refs++; c.at = Date.now(); return { f: c.f, size: c.size, done: () => { c.refs--; c.at = Date.now(); } }; }
    try { await (coming.get(key) || fetchParts(t, [name], true)); } catch (e) { if (i || !coming.has(key)) if (!cache.has(key)) throw e; }
  }
  throw new Error('Time Capsule svarar inte');
}
/** The parts after k, several per login, so the player never waits for the next one. */
function readAhead(t, k) {
  if (ahead.has(t.folder)) return;
  const n = Math.max(1, Math.min(8, Math.floor(readMax() / t.part / 3)));
  const want = [];
  for (let j = k + 1; j <= k + n && j < t.parts && want.length < 4; j++) { const key = t.folder + '/' + partName(j); if (!cache.has(key) && !coming.has(key)) want.push(partName(j)); }
  if (!want.length) return;
  ahead.add(t.folder);
  fetchParts(t, want, false).catch(() => {}).finally(() => ahead.delete(t.folder));
}

async function* bytes(t, a, z) {
  while (a <= z) {
    const k = a < t.head ? -1 : Math.floor((a - t.head) / t.part);
    const from = k < 0 ? 0 : t.head + k * t.part;
    const c = await take(t, k < 0 ? 'head.bin' : partName(k));
    try {
      if (k >= 0 || z >= t.head) readAhead(t, k);
      const end = Math.min(z, from + c.size - 1);
      if (end < a) throw new Error('Filen på Time Capsule är inte hel');
      for await (const b of fs.createReadStream(c.f, { start: a - from, end: end - from, highWaterMark: 256 << 10 })) yield b;
      a = end + 1;
    } finally { c.done(); }
  }
}
/** Bytes a–z of the film. Rejects when the first of them can't be had (nothing has been sent to the player yet). */
async function read(t, a, z) {
  (await take(t, a < t.head ? 'head.bin' : partName(Math.floor((a - t.head) / t.part)))).done();
  return Readable.from(bytes(t, a, z), { objectMode: false, highWaterMark: 512 << 10 });
}
/** Nobody has read for a while: the memory goes back. */
function idle(ms = 60e3) {
  for (const [k, c] of cache) if (!c.refs && Date.now() - c.at > ms) { cache.delete(k); fs.rmSync(c.f, { force: true }); }
}
setInterval(() => idle(), 20e3).unref();

/** Remove a film (or what there is of one) from the Time Capsule. Resolves to true when it is gone. */
async function remove(folder) {
  for (const [k, c] of cache) if (k.startsWith(folder + '/') && !c.refs) { cache.delete(k); fs.rmSync(c.f, { force: true }); }
  const r = await smb.rmdirAll(remote(folder));
  return r.ok;
}

module.exports = { Writer, problem, read, remove, cleanStart, idle, _cache: cache, _part: PART };
