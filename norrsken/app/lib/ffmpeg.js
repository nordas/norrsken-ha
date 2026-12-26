'use strict';
const crypto = require('crypto');
const { spawn, spawnSync } = require('child_process');
const membuf = require('./membuf');
const { DEFAULT_UA, LRU } = require('./util');

/**
 * Optional ffmpeg helpers. With ffmpeg installed on the server the app can:
 *  - remux MKV/AVI to fragmented MP4 on the fly (no re-encoding of video)
 *  - switch audio language
 *  - pull embedded text subtitles out as WebVTT
 */
const FF = process.env.FFMPEG_PATH || 'ffmpeg';
const FP = process.env.FFPROBE_PATH || 'ffprobe';
let available = false;
const probes = new LRU(300, 3600e3);
/*
 * What films and episodes contain, kept on disk for two weeks: reading a file again takes about four seconds of every
 * start after a restart or an hour's pause (log 25 Dec). The key is a hash, because the address holds the account.
 */
const PROBE_KEEP = 14 * 86400e3, PROBE_MAX = 600;
let probeFile = '', kept = {}, keepT = null;
const vod = (url) => /\/(movie|series)\//.test(url);
const hashOf = (url) => crypto.createHash('sha256').update(url).digest('hex').slice(0, 32);
function keepProbes(file) {
  probeFile = file;
  try { kept = JSON.parse(fs.readFileSync(file, 'utf8')) || {}; } catch (_) { kept = {}; }
}
function saveProbes() {
  if (!probeFile || keepT) return;
  keepT = setTimeout(() => {
    keepT = null;
    const all = Object.entries(kept).filter(([, e]) => e && Date.now() - e.t < PROBE_KEEP).sort((a, b) => b[1].t - a[1].t).slice(0, PROBE_MAX);
    kept = Object.fromEntries(all);
    try { fs.writeFileSync(probeFile + '.tmp', JSON.stringify(kept)); fs.renameSync(probeFile + '.tmp', probeFile); } catch (_) { /* only slower next time */ }
  }, 3000);
  keepT.unref();
}
/** What is known about this file without asking the provider. */
function known(url) {
  const c = probes.get(url);
  if (c || !vod(url)) return c;
  const e = kept[hashOf(url)];
  if (!e || !e.v || Date.now() - e.t > PROBE_KEEP) return undefined;
  probes.set(url, e.v);
  return e.v;
}
/** The file did not play as described (the provider may have replaced it): read it again next time. */
function forgetProbe(url) {
  probes.m.delete(url);
  if (vod(url) && kept[hashOf(url)]) { delete kept[hashOf(url)]; saveProbes(); }
}
const BROWSER_AUDIO = new Set(['aac', 'mp3', 'ac3', 'eac3']);
const TEXT_SUBS = new Set(['subrip', 'srt', 'ass', 'ssa', 'webvtt', 'mov_text', 'text', 'microdvd', 'subviewer', 'subviewer1', 'sami', 'realtext', 'jacosub', 'mpl2', 'pjs', 'stl', 'vplayer']);

/**
 * Are ffmpeg and ffprobe installed? Looks for the programs, never runs them: on a server that is busy starting, running
 * them took more than five seconds, that was taken for "not installed" until the next restart, and every film failed.
 */
function installed(cmd) {
  const dirs = cmd.includes('/') ? [''] : String(process.env.PATH || '/usr/local/bin:/usr/bin:/bin').split(path.delimiter).filter(Boolean);
  return dirs.some((d) => { try { const f = d ? path.join(d, cmd) : cmd; fs.accessSync(f, fs.constants.X_OK); return fs.statSync(f).isFile(); } catch (_) { return false; } });
}
let missAt = 0;
function has() {
  if (available) return true;
  if (missAt && Date.now() - missAt < 5000) return false; // a "no" is never kept: looked up again
  available = installed(FF) && installed(FP);
  missAt = available ? 0 : Date.now();
  return available;
}

const LANGS = {
  swe: 'Svenska', sv: 'Svenska', eng: 'Engelska', en: 'Engelska', nor: 'Norska', nob: 'Norska', no: 'Norska', dan: 'Danska', da: 'Danska',
  fin: 'Finska', fi: 'Finska', ger: 'Tyska', deu: 'Tyska', de: 'Tyska', fre: 'Franska', fra: 'Franska', fr: 'Franska', spa: 'Spanska',
  es: 'Spanska', ita: 'Italienska', it: 'Italienska', jpn: 'Japanska', ja: 'Japanska', kor: 'Koreanska', ara: 'Arabiska', tur: 'Turkiska',
  pol: 'Polska', rus: 'Ryska', dut: 'Nederländska', nld: 'Nederländska', por: 'Portugisiska', ice: 'Isländska', isl: 'Isländska',
  chi: 'Kinesiska', zho: 'Kinesiska', hin: 'Hindi', und: '',
};
function langName(code) { return LANGS[String(code || '').toLowerCase()] ?? String(code || '').toUpperCase(); }

const probing = new Map();
/** Read a file's streams. Concurrent calls for the same file share one ffprobe (providers often allow one connection). */
function probe(url, ua, { warm = false } = {}) {
  const c = known(url);
  if (c) return Promise.resolve(c);
  const on = probing.get(url);
  if (on) { if (!warm) on.warm = false; return on.pr; }
  const e = { warm, kill: null, pr: null };
  e.pr = probeOnce(url, ua, (kill) => { e.kill = kill; }).finally(() => { if (probing.get(url) === e) probing.delete(url); });
  probing.set(url, e);
  return e.pr;
}
/** End the reading of a file nobody waits for (only made ready): something else needs the provider's connection. */
function stopWarmProbe(keepUrl) {
  for (const [u, e] of [...probing]) if (e.warm && u !== keepUrl) { probing.delete(u); if (e.kill) e.kill(); }
}
/** End the reading of this file, whoever waits: the file itself is about to play on the same connection. */
function stopProbe(url) {
  const e = probing.get(url);
  if (e) { probing.delete(url); if (e.kill) e.kill(); }
}
function probed(url) { return !!known(url); }
function warmProbing() { for (const e of probing.values()) if (e.warm) return true; return false; }

/** HDR kind of a video stream from ffprobe: 'Dolby Vision', 'HDR10', 'HLG' or ''. */
function hdrOf(vs) {
  const sd = (vs.side_data_list || []).map(x => String(x.side_data_type || '')).join(' ');
  if (/dovi|dolby vision/i.test(sd) || /^dv(h1|he|a1|av)$/i.test(vs.codec_tag_string || '')) return 'Dolby Vision';
  const tr = String(vs.color_transfer || '');
  if (tr === 'smpte2084') return /hdr10\+|dynamic hdr/i.test(sd) ? 'HDR10+' : 'HDR10';
  if (tr === 'arib-std-b67') return 'HLG';
  return '';
}

/** Bitstream filters this ffmpeg has (to write the picture's shape into the video itself). */
let bsfs = null;
function hasBsf(name) {
  if (bsfs === null) {
    let out = '';
    try { out = String(spawnSync(FF, ['-hide_banner', '-bsfs'], { timeout: 5000 }).stdout || ''); } catch (_) { /* below */ }
    if (!out) return false; // too slow just now: asked again for the next film
    bsfs = new Set(out.split(/\s+/));
  }
  return bsfs.has(name);
}
/**
 * Non-square pixels (anamorphic TV/DVD pictures, MKVs that only state the shape in the container): written into the
 * copied video itself too, or a TV or AirPlay receiver shows the picture squeezed with black sides.
 */
function aspectArgs(info, p) {
  const sar = info && info.sar;
  if (!sar || sar === '1:1' || sar === '0:1') return [];
  const out = [];
  const bsf = /hevc|h265/.test(p.vcodec) ? 'hevc_metadata' : p.vcodec === 'h264' ? 'h264_metadata' : '';
  if (bsf && hasBsf(bsf)) out.push('-bsf:v', bsf + '=sample_aspect_ratio=' + sar.replace(':', '/'));
  if (info.dar) out.push('-aspect', info.dar);
  return out;
}

function probeOnce(url, ua, onKill) {
  return new Promise((resolve, reject) => {
    // only the start of the file: enough for codecs and tracks, and seconds faster on big MKVs over the internet
    const args = ['-v', 'error', '-probesize', '8M', '-analyzeduration', '4M', '-print_format', 'json', '-show_streams', '-show_format', '-user_agent', ua || DEFAULT_UA, '-rw_timeout', '15000000', url];
    const p = spawn(FP, args);
    if (onKill) onKill(() => p.kill('SIGKILL'));
    let out = '';
    p.stdout.on('data', d => { out += d; });
    p.stderr.on('data', () => {});
    const t = setTimeout(() => p.kill('SIGKILL'), 25000);
    p.on('error', e => { clearTimeout(t); reject(e); });
    p.on('close', () => {
      clearTimeout(t);
      try {
        const j = JSON.parse(out);
        const streams = j.streams || [];
        let ai = 0;
        let si = 0;
        const vs = streams.find(s => s.codec_type === 'video' && !(s.disposition && s.disposition.attached_pic)) || {};
        const res = {
          dur: parseFloat(j.format && j.format.duration) || 0,
          br: parseInt(j.format && j.format.bit_rate, 10) || 0,
          video: vs.codec_name || '',
          height: vs.height || 0,
          width: vs.width || 0,
          pix: vs.pix_fmt || '',
          sar: /^\d+:\d+$/.test(vs.sample_aspect_ratio || '') ? vs.sample_aspect_ratio : '',
          dar: /^\d+:\d+$/.test(vs.display_aspect_ratio || '') ? vs.display_aspect_ratio : '',
          hdr: hdrOf(vs),
          audio: [],
          subs: [],
        };
        for (const s of streams) {
          const tags = s.tags || {};
          if (s.codec_type === 'audio') {
            res.audio.push({ i: ai++, codec: s.codec_name, lang: tags.language || '', label: langName(tags.language) || 'Ljud ' + ai, title: tags.title || '', ch: s.channels || 0, def: !!(s.disposition && s.disposition.default) });
          } else if (s.codec_type === 'subtitle') {
            const text = TEXT_SUBS.has(s.codec_name);
            res.subs.push({ i: si++, codec: s.codec_name, lang: tags.language || '', label: langName(tags.language) || 'Undertext ' + si, title: tags.title || '', text, forced: !!(s.disposition && s.disposition.forced) });
          }
        }
        if (!res.video && !res.audio.length) return reject(new Error('Kunde inte läsa filen'));
        probes.set(url, res);
        if (vod(url) && res.dur > 0) { kept[hashOf(url)] = { t: Date.now(), v: res }; saveProbes(); }
        resolve(res);
      } catch (e) { reject(new Error('Kunde inte läsa filen')); }
    });
  });
}

/**
 * Decide what has to be converted for this screen.
 * caps: what the viewing device decodes, e.g. { ac3: true, eac3: true, hevc: true, hevc10: true }.
 * opts.audioMode:
 *   auto  – keep the original sound when the screen can play it; DTS / TrueHD / FLAC / PCM become
 *           Dolby Digital Plus 5.1 (or Dolby Digital 5.1, or AAC) depending on what the screen supports
 *   eac3  – always Dolby Digital Plus 5.1      ac3 – always Dolby Digital 5.1
 *   aac   – always AAC stereo                  copy – never touch the sound
 * opts.maxRes: 'orig' keeps 4K when the picture has to be converted, '1080' scales down (lighter on the server).
 */
function plan(info, caps = {}, { a = 0, audioMode = 'auto', maxRes = 'orig' } = {}) {
  const audio = info && info.audio[a];
  const ac = audio ? audio.codec : '';
  const ch = audio ? audio.ch || 2 : 2;
  const plays = (c) => c === 'aac' || c === 'mp3' || (c === 'ac3' && caps.ac3) || (c === 'eac3' && caps.eac3) || (c === 'opus' && caps.opus) || (c === 'flac' && caps.flac);
  // lossless multichannel: FLAC keeps every channel (up to 7.1) and every bit of TrueHD / DTS-HD MA / PCM
  const lossless = { codec: 'flac', ch: Math.min(ch, 8), br: '' };
  const hiRes = /truehd|mlp|dts|pcm|flac|alac/.test(ac);
  let aout;
  if (!audio || audioMode === 'copy') aout = { copy: true };
  else if (audioMode === 'lossless') aout = plays(ac) && !hiRes ? { copy: true } : (ac === 'flac' && caps.flac ? { copy: true } : lossless);
  else if (audioMode === 'auto' && hiRes && caps.flac && !plays(ac)) aout = lossless;
  else if (audioMode === 'aac') aout = ac === 'aac' && ch <= 2 ? { copy: true } : { codec: 'aac', ch: 2, br: '192k' };
  else if (audioMode === 'eac3') aout = ac === 'eac3' ? { copy: true } : { codec: 'eac3', ch: Math.min(ch, 6), br: ch > 2 ? '768k' : '256k' };
  else if (audioMode === 'ac3') aout = ac === 'ac3' ? { copy: true } : { codec: 'ac3', ch: Math.min(ch, 6), br: ch > 2 ? '640k' : '256k' };
  else if (plays(ac)) aout = { copy: true };
  else if (caps.eac3) aout = { codec: 'eac3', ch: Math.min(ch, 6), br: ch > 2 ? '768k' : '256k' };
  else if (caps.ac3) aout = { codec: 'ac3', ch: Math.min(ch, 6), br: ch > 2 ? '640k' : '256k' };
  else aout = { codec: 'aac', ch: 2, br: '192k' };

  const vc = info ? info.video : '';
  const tenBit = info && /10/.test(info.pix || '');
  const hevcOk = caps.hevc && (!tenBit || caps.hevc10);
  // H.264 in 10 bits or with full colour (4:2:2/4:4:4) plays on almost nothing (not on Apple devices, not over AirPlay
  // to a TV: green picture): that one is converted to ordinary 8-bit H.264
  const h264Odd = vc === 'h264' && info && /10|12|422|444/.test(info.pix || '');
  const vcopy = !info || (vc === 'h264' && !h264Odd) || ((vc === 'hevc' || vc === 'h265') && hevcOk) || (vc === 'vp9' && caps.vp9) || (vc === 'av1' && caps.av1);
  const big = info && info.height > 1100;
  return { audio: aout, videoCopy: vcopy, scale: !vcopy && big && maxRes === '1080', big, vcodec: vc };
}

/** True when the file can be played as it is (no conversion at all). */
function playsAsIs(info, caps, opts) {
  const p = plan(info, caps, opts);
  return p.videoCopy && p.audio.copy;
}


/* ------------------------------------------------------------------ HLS conversion
   Works everywhere, including Safari and iPhone (which can't play a streamed MP4 without byte ranges).
   One session per film; seeking far away restarts it at the new position. */
const fs = require('fs');
const os = require('os');
const path = require('path');
/** ffmpeg names its input link in its errors, and the link carries the account: never pass it on (log or answer). */
// to the end of the link, also when the password has a space or ": " in it: through the last "@" of the line, then
// up to ": Reason" or the end of the line
const hideLinks = (t) => String(t || '').split('\n').map((line) => {
  const m = /[a-z][a-z0-9+.-]*:\/\//i.exec(line);
  if (!m) return line;
  const at = line.lastIndexOf('@');
  const from = at > m.index ? at : m.index + m[0].length;
  const rest = line.slice(from);
  const cut = /: [A-Za-z]/.exec(rest);
  const tail = cut ? rest.slice(cut.index) : (/\.$/.test(rest.trimEnd()) ? '.' : '');
  return line.slice(0, m.index) + '<länk>' + tail;
}).join('\n');
/*
 * The converted film only passes through memory (membuf.js), never Home Assistant's disk: a few minutes ahead of the
 * viewer and a little behind. ffmpeg is far faster than the film, so it is held (SIGSTOP) when it is far enough ahead
 * and goes on when the viewer has caught up; what the viewer has passed is removed. A jump back to something removed
 * is answered with 410, and the player starts the conversion again from there.
 */
const HLS_ROOT = process.env.NSK_HLS_DIR || membuf.dir('norrsken-hls');
const sessions = new Map(); // key -> session
const starting = new Map(); // key -> promise of the session being set up (two requests at once get one ffmpeg)
const rxMax = () => (process.env.NSK_RX_MAX_MB ? +process.env.NSK_RX_MAX_MB * 1e6 : membuf.budget(300e6, 64e6));
const LOW_ROOM = 30e6; // the memory disk itself is nearly full (something else uses it): wait, whatever our own share
const MIN_AHEAD = 3; // pieces always made ahead of the viewer, however big they are (4K: 30 MB each)
const KEEP_PASSED = 2; // and this many behind (a piece may be asked for twice)
/** Whatever an earlier run left behind (called when the server starts, not when the module is loaded). */
function cleanStart() { if (HLS_ROOT) try { fs.rmSync(HLS_ROOT, { recursive: true, force: true }); } catch (_) { /* nothing */ } }
function freeBytes(dir) {
  try { const st = fs.statfsSync(dir); return st.bavail * st.bsize; } catch (_) { return Infinity; }
}

function argsFor(info, p, url, ss, a, ua, dir) {
  const args = ['-hide_banner', '-loglevel', 'error', '-nostats', '-progress', 'pipe:1', '-user_agent', ua || DEFAULT_UA,
    '-reconnect', '1', '-reconnect_streamed', '1', '-reconnect_delay_max', '5'];
  args.push('-probesize', '8M', '-analyzeduration', '3M', '-fflags', '+genpts+discardcorrupt');
  if (ss > 0) args.push('-ss', String(ss));
  args.push('-i', url, '-map', '0:v:0', '-map', '0:a:' + (a | 0) + '?');
  if (p.videoCopy) {
    args.push('-c:v', 'copy');
    if (/hevc|h265/.test(p.vcodec)) args.push('-tag:v', 'hvc1');
    args.push(...aspectArgs(info, p));
  } else {
    const vf = p.scale ? "scale='min(1920,iw)':-2" : "scale='min(3840,iw)':-2";
    args.push('-c:v', 'libx264', '-preset', p.big ? 'ultrafast' : 'veryfast', '-tune', 'zerolatency', '-crf', p.big ? '23' : '21',
      '-g', '96', '-keyint_min', '48', '-sc_threshold', '0', '-maxrate', p.scale ? '10M' : '30M', '-bufsize', p.scale ? '20M' : '60M',
      '-pix_fmt', 'yuv420p', '-threads', '0', '-vf', vf);
  }
  if (p.audio.copy) args.push('-c:a', 'copy');
  else if (p.audio.codec === 'flac') args.push('-c:a', 'flac', '-compression_level', '2', '-ac', String(p.audio.ch), '-strict', '-2');
  else args.push('-c:a', p.audio.codec, '-b:a', p.audio.br, '-ac', String(p.audio.ch));
  args.push('-sn', '-dn', '-avoid_negative_ts', 'make_zero', '-max_muxing_queue_size', '2048',
    '-f', 'hls', '-hls_init_time', '1', '-hls_time', '4', '-hls_list_size', '0', '-hls_playlist_type', 'event', '-hls_segment_type', 'fmp4',
    '-hls_fmp4_init_filename', 'init.mp4', '-hls_flags', 'independent_segments+temp_file',
    '-hls_segment_filename', path.join(dir, 's%05d.m4s'), path.join(dir, 'index.m3u8'));
  // the film's text subtitles from the same read of the file (no second connection to the provider): sub<i>.vtt
  for (const sb of textSubs(info)) {
    args.push('-map', '0:s:' + sb.i, '-c:s', 'webvtt', '-flush_packets', '1', '-max_muxing_queue_size', '2048', '-f', 'webvtt', path.join(dir, 'sub' + sb.i + '.vtt'));
  }
  return args;
}
/** Filters this ffmpeg has (HDR to ordinary colours needs zscale). */
let filters = null;
function hasFilter(name) {
  if (filters === null) {
    let out = '';
    try { out = String(spawnSync(FF, ['-hide_banner', '-filters'], { timeout: 5000 }).stdout || ''); } catch (_) { /* below */ }
    if (!out) return false;
    filters = new Set(out.split(/\s+/));
  }
  return filters.has(name);
}
/**
 * For a cast screen (Nest Hub: H.264 up to 720p at 60 pictures a second, stereo): always MPEG-TS pieces, which Google's
 * player expects. hub: { live, height, local }. local: read from this server (a match being recorded, a download).
 */
function hubArgs(info, hub, url, ss, a, ua, dir) {
  const H = hub.height, W = Math.round(H * 16 / 9);
  const args = ['-hide_banner', '-loglevel', 'error', '-nostats', '-progress', 'pipe:1'];
  if (!hub.local) args.push('-user_agent', ua || DEFAULT_UA);
  if (!hub.local && !/\.m3u8?(\?|$)/i.test(url)) args.push('-reconnect', '1', '-reconnect_streamed', '1', '-reconnect_delay_max', '5');
  args.push('-probesize', hub.live ? '30M' : '8M', '-analyzeduration', hub.live ? '2M' : '3M', '-fflags', '+genpts+discardcorrupt');
  if (ss > 0 && !hub.live) args.push('-ss', String(ss));
  args.push('-i', url, '-map', '0:v:0', '-map', '0:a:' + (a | 0) + '?');
  const seg = hub.live ? 2 : 4;
  // (H.264 up to 720p plays on every cast screen as it is: copied, no work at all)
  const fits = !hub.live && info && info.video === 'h264' && info.pix === 'yuv420p' && info.height > 0 && info.height <= Math.max(H, 720) && info.width <= Math.max(W, 1280) && (!info.sar || info.sar === '1:1');
  if (fits) args.push('-c:v', 'copy');
  else {
    const vf = ['yadif=deint=interlaced', "scale='trunc(iw*sar/2)*2':ih", 'setsar=1', "scale='min(" + W + ",iw)':'min(" + H + ",ih)':force_original_aspect_ratio=decrease:force_divisible_by=2"];
    // HDR shown as it is looks grey on an ordinary screen (after scaling down: far fewer pixels to work on)
    if (info && info.hdr && hasFilter('zscale') && hasFilter('tonemap')) vf.push('zscale=t=linear:npl=100', 'format=gbrpf32le', 'zscale=p=bt709', 'tonemap=hable:desat=0', 'zscale=t=bt709:m=bt709:r=tv');
    vf.push('format=yuv420p');
    args.push('-vf', vf.join(','), '-c:v', 'libx264', '-preset', hub.live || (info && info.height > 1100) ? 'superfast' : 'veryfast', '-profile:v', 'high', '-level', H > 720 ? '4.2' : '4.1',
      '-crf', '22', '-maxrate', H > 720 ? '8M' : '3M', '-bufsize', H > 720 ? '12M' : '5M', '-sc_threshold', '0', '-force_key_frames', 'expr:gte(t,n_forced*' + seg + ')');
  }
  args.push('-c:a', 'aac', '-b:a', '160k', '-ac', '2', '-ar', '48000', '-sn', '-dn', '-max_muxing_queue_size', '2048', '-f', 'hls', '-hls_time', String(seg), '-hls_segment_type', 'mpegts');
  // live: a sliding list of the newest pieces; a film: every piece, so the screen's own bar can jump in what is made
  if (hub.live) args.push('-hls_list_size', '8', '-hls_delete_threshold', '4', '-hls_flags', 'independent_segments+temp_file+delete_segments');
  else args.push('-hls_list_size', '0', '-hls_playlist_type', 'event', '-hls_flags', 'independent_segments+temp_file');
  args.push('-hls_segment_filename', path.join(dir, 's%05d.ts'), path.join(dir, 'index.m3u8'));
  return args;
}
const BITMAP_SUBS = /^(hdmv_pgs_subtitle|pgssub|dvd_subtitle|dvdsub|dvb_subtitle|dvbsub|xsub)$/;
function textSubs(info) { return ((info && info.subs) || []).filter(sb => sb.text && !BITMAP_SUBS.test(sb.codec || '')); }

/** The conversion of this film (its token) and the subtitle file it writes, if any. */
function subSession(group, i, ss) {
  for (const s of sessions.values()) {
    if (s.group !== group || s.dead) continue;
    if (ss !== undefined && Math.floor(s.ss) !== ss) continue; // the one before a jump, about to end
    const f = path.join(s.dir, 'sub' + (i | 0) + '.vtt');
    return { s, file: f, has: s.subs && s.subs.includes(i | 0) };
  }
  return null;
}

function stopSession(s) {
  if (!s || s.dead) return;
  s.dead = true;
  sessions.delete(s.key);
  try { s.proc.kill('SIGKILL'); } catch (_) { /* gone */ }
  setTimeout(() => fs.rm(s.dir, { recursive: true, force: true }, () => {}), 2000);
}

setInterval(() => {
  const now = Date.now();
  for (const s of sessions.values()) if (now - s.last > (s.warm ? 60e3 : 90e3)) stopSession(s);
}, 15e3).unref();

const segFile = (s, n) => path.join(s.dir, 's' + String(n).padStart(5, '0') + (s.hub ? '.ts' : '.m4s'));
/** Has this conversion given anything yet? (the start file, or for a cast screen the first piece) */
const begun = (s) => fs.existsSync(s.hub ? path.join(s.dir, 'index.m3u8') : path.join(s.dir, 'init.mp4'));
function hold(s) {
  if (s.held || s.done || s.dead || !s.proc) return;
  s.held = Date.now();
  try { s.proc.kill('SIGSTOP'); } catch (_) { /* gone */ }
}
function release(s) {
  if (!s.held) return;
  s.heldMs = (s.heldMs || 0) + Date.now() - s.held; // not counted when the speed is measured
  s.held = 0;
  try { s.proc.kill('SIGCONT'); } catch (_) { /* gone */ }
}
/** Keep one conversion inside its share of memory: remove what the viewer has passed, hold ffmpeg when far ahead. */
function balance(s, { max = rxMax(), free = freeBytes(HLS_ROOT) } = {}) {
  let segs;
  try { segs = fs.readdirSync(s.dir).map(f => /^s(\d{5})\.(?:m4s|ts)$/.exec(f)).filter(Boolean).map(m => +m[1]).sort((x, y) => x - y); } catch (_) { return; }
  const at = s.at === undefined ? -1 : s.at; // the piece the viewer asked for last
  s.size = s.size || new Map();
  const size = (n) => { let z = s.size.get(n); if (z === undefined) { try { z = fs.statSync(segFile(s, n)).size; } catch (_) { z = 0; } s.size.set(n, z); } return z; };
  let total = 0, ahead = 0, count = 0;
  for (const n of segs) { total += size(n); if (n > at) { ahead += size(n); count++; } }
  for (const n of segs) {
    if ((total <= max && free > LOW_ROOM) || n >= at - KEEP_PASSED) break;
    try { fs.unlinkSync(segFile(s, n)); } catch (_) { /* gone */ }
    total -= size(n); free += size(n);
    s.freed = n + 1;
  }
  s.peak = Math.max(s.peak || 0, total);
  if (count >= MIN_AHEAD && (ahead > max * 0.6 || free < LOW_ROOM)) hold(s);
  else if (s.held && (count < MIN_AHEAD || (ahead < max * 0.45 && free > LOW_ROOM * 1.5))) release(s);
}
setInterval(() => { for (const s of sessions.values()) if (!s.dead) balance(s); }, 250).unref();
/** Seconds into the conversion where the oldest piece still there begins. */
function keptFrom(s) {
  if (!s.freed) return 0;
  let t = 0, n = 0;
  try { for (const m of fs.readFileSync(path.join(s.dir, 'index.m3u8'), 'utf8').matchAll(/#EXTINF:([\d.]+)/g)) { if (n++ >= s.freed) break; t += +m[1]; } } catch (_) { /* not yet */ }
  return t;
}
/** Was this piece there, but removed behind the viewer? */
function wasFreed(id, name) {
  const n = /^s(\d{5})\.(?:m4s|ts)$/.exec(name);
  if (n) for (const s of sessions.values()) if (s.id === id) return +n[1] < (s.freed || 0);
  return false;
}

/**
 * Get (or start) a conversion session. opts: { group, ss, a, ua, audioMode, maxRes, caps, safe }
 * group identifies the film: starting a new position stops the old one, so the provider only sees one connection.
 */
function hlsSession(url, opts) {
  const { group, ss = 0, a = 0, safe = false, caps = {}, hub = null } = opts;
  const key = (hub ? 'hub' + hub.height + '|' : '') + group + '|' + Math.floor(ss) + '|' + a + '|' + (safe ? 's' : Object.keys(caps).sort().join(','));
  const s = sessions.get(key);
  if (s && !s.dead && s.warm && s.done && !fs.existsSync(path.join(s.dir, 'init.mp4'))) stopSession(s); // made ready in vain (the provider said no then): a new try
  if (s && !s.dead) { s.last = Date.now(); if (!opts.warm) s.warm = false; return Promise.resolve(s); }
  // a second request for the same thing while the first is still being set up (hls.js retries, double taps)
  const on = starting.get(key);
  if (on && !on.dead) { if (!opts.warm) on.warm = false; return on.pr; }
  const st = { group, warm: !!opts.warm, dead: false, pr: null };
  st.pr = startSession(url, key, opts, st).finally(() => { if (starting.get(key) === st) starting.delete(key); });
  starting.set(key, st);
  return st.pr;
}

async function startSession(url, key, opts, st) {
  const { group, ss = 0, a = 0, ua, audioMode = 'auto', maxRes = 'orig', caps = {}, safe = false, hub = null } = opts;
  let s;
  // the memory first: a film that can't start doesn't stop the one that plays (whose memory it takes over)
  if (!HLS_ROOT) throw new Error('Inget minnesutrymme för att konvertera filmen (/dev/shm saknas)');
  fs.mkdirSync(HLS_ROOT, { recursive: true });
  if (!sessions.size && freeBytes(HLS_ROOT) < LOW_ROOM * 2) throw new Error('För lite ledigt minne för att konvertera filmen');
  // the provider gives one connection: a new conversion ends every other one (another film, another device)
  for (const o of sessions.values()) stopSession(o);
  for (const x of starting.values()) if (x !== st) x.dead = true;
  if (safe) forgetProbe(url); // the first try did not play here
  let info = null;
  // (a live channel for a cast screen is always converted: reading it first would be a second connection)
  if (!(hub && hub.live)) try { info = await probe(url, ua, { warm: st.warm }); } catch (_) { /* go blind */ }
  if (st.dead) throw new Error('Något annat började spela'); // it took the connection while the file was read
  const p = plan(info, safe ? {} : caps, { a, audioMode, maxRes: safe ? '1080' : maxRes });
  if (safe && !p.videoCopy) p.scale = true;
  for (const o of sessions.values()) stopSession(o); // started meanwhile (the probe takes a moment)
  const id = Math.random().toString(36).slice(2, 10);
  const dir = path.join(HLS_ROOT, id);
  fs.mkdirSync(dir, { recursive: true });
  if (hub) console.log('[hubb]', info ? info.video + ' ' + info.height + 'p' : hub.live ? 'kanal' : 'okänd fil', '→ H.264', 'högst', hub.height + 'p · AAC stereo · från', Math.floor(ss) + 's');
  else console.log('[remux]', info ? info.video + ' ' + (info.width ? info.width + 'x' : '') + info.height + 'p ' + (info.pix || '') + (info.sar && info.sar !== '1:1' ? ' sar ' + info.sar : '') + (info.hdr ? ' ' + info.hdr : '') + ' ' + (info.audio[a] || {}).codec : 'okänd fil', '→ bild', p.videoCopy ? 'orörd' : 'H.264' + (p.scale ? ' 1080p' : ''), '· ljud', p.audio.copy ? 'orört' : p.audio.codec + ' ' + p.audio.ch + 'ch', '· från', Math.floor(ss) + 's', '(HLS)');
  s = { key, group, id, dir, proc: null, last: Date.now(), dead: false, err: '', done: false, warm: st.warm, tries: 0, ss: Math.max(0, +ss || 0), hub, subs: hub ? [] : textSubs(info).map(sb => sb.i) };
  const start = () => {
    const proc = s.proc = spawn(FF, hub ? hubArgs(info, hub, url, ss, a, ua, dir) : argsFor(info, p, url, ss, a, ua, dir));
    proc.stderr.on('data', d => { if (s.err.length < 3000) s.err += d; });
    // speed log: how fast the film arrives from the provider compared with playing it (under 1.0× = it will buffer)
    const t0 = Date.now();
    let lastLog = 0, firstSeen = false, buf = '';
    proc.stdout.on('data', (d) => {
      buf += d;
      const lines = buf.split('\n'); buf = lines.pop();
      const kv = {};
      for (const l of lines) { const i = l.indexOf('='); if (i > 0) kv[l.slice(0, i)] = l.slice(i + 1).trim(); }
      const outS = (+kv.out_time_us || +kv.out_time_ms || 0) / 1e6;
      if (!firstSeen && fs.existsSync(segFile(s, 0))) {
        firstSeen = true;
        console.log('[remux] första bilden klar efter', ((Date.now() - t0) / 1000).toFixed(1), 's');
      }
      const now = Date.now();
      const ran = now - t0 - (s.heldMs || 0) - (s.held ? now - s.held : 0); // only while it was let run
      if (outS > 0) { s.speed = outS / Math.max(0.5, ran / 1000); s.out = outS; }
      if (outS > 0 && now - lastLog > 20000) {
        lastLog = now;
        const el = Math.max(0.5, ran / 1000);
        const x = outS / el;
        console.log('[remux] hastighet', x.toFixed(2) + '×', '·', Math.round(outS) + ' s film på', Math.round(el) + ' s', '·', kv.bitrate || '', '· i minnet högst', Math.round((s.peak || 0) / 1e6) + ' MB', x < 1.05 ? '· FÖR LÅNGSAMT: leverantören/nätet hinner inte' : '');
      }
    });
    proc.on('close', (code) => {
      if (s.dead) return;
      // the provider answered with an error page (often: the previous stream's connection hadn't closed yet): a few more times,
      // a little longer apart each time
      const nothing = !begun(s);
      if (code && code !== 255 && nothing && s.tries < 4) {
        s.tries++;
        forgetProbe(url);
        console.log('[remux] leverantören svarade inte med video – försöker igen');
        s.err = '';
        setTimeout(() => { if (!s.dead) start(); }, [700, 1500, 3000, 5000][s.tries - 1]);
        return;
      }
      s.done = true;
      if (code && code !== 255) console.error('[remux] ffmpeg fel', code, hideLinks(s.err.split('\n').slice(-4).join(' ')));
    });
  };
  start();
  sessions.set(key, s);
  return s;
}

/** Playlist for a session, waiting for the first segment. Segment URIs point at prefix/<id>/. */
async function hlsPlaylist(s, prefix) {
  const f = path.join(s.dir, 'index.m3u8');
  const t0 = Date.now();
  for (;;) {
    let text = '';
    try { text = fs.readFileSync(f, 'utf8'); } catch (_) { /* not yet */ }
    if (/#EXTINF/.test(text) && (!s.hub || s.done || (text.match(/#EXTINF/g) || []).length > 1)) {
      // the playlist grows while converting: tell players to start at the beginning, not at the "live" end
      // (Safari/iPhone otherwise jump forward and keep buffering)
      if (!(s.hub && s.hub.live) && text.indexOf('#EXT-X-START') < 0) text = text.replace('#EXTM3U', '#EXTM3U\n#EXT-X-START:TIME-OFFSET=0,PRECISE=YES');
      return text.split('\n').map((l) => {
        if (l.startsWith('#EXT-X-MAP:URI="')) return l.replace(/URI="([^"]+)"/, (m, u) => 'URI="' + prefix + '/' + s.id + '/' + path.basename(u) + '"');
        if (l && l[0] !== '#') return prefix + '/' + s.id + '/' + path.basename(l.trim());
        return l;
      }).join('\n');
    }
    if (s.done || s.dead) throw new Error(hideLinks(s.err.split('\n').filter(Boolean).slice(-1)[0]) || 'Konverteringen avbröts');
    if (Date.now() - t0 > 45000) throw new Error('Konverteringen kom inte igång');
    await new Promise(ok => setTimeout(ok, 80));
  }
}

function hlsFile(id, name) {
  for (const s of sessions.values()) {
    if (s.id === id) {
      s.last = Date.now();
      if (!/^(init\.mp4|s\d{5}\.(m4s|ts))$/.test(name)) return null;
      const n = /^s(\d{5})/.exec(name);
      if (n) s.at = +n[1]; // where the viewer is (also after a jump back)
      return path.join(s.dir, name);
    }
  }
  return null;
}

function activeSessions() { return sessions.size + starting.size; }
/** End every conversion, also those still being set up (they would open a connection later). keep: a title only made ready goes
 *  on (it is about to be played) – never one that somebody watches, on whichever device. */
function stopAll(keep) {
  for (const o of sessions.values()) if (!(keep && o.warm && o.group === keep)) stopSession(o);
  for (const x of starting.values()) if (!(keep && x.warm && x.group === keep)) x.dead = true;
}
/** Is this title made ready (or being made so) and not played yet? */
function isWarm(group) { for (const m of [sessions, starting]) for (const o of m.values()) if (o.warm && !o.dead && !(o.done && !fs.existsSync(path.join(o.dir, 'init.mp4'))) && o.group === group) return true; return false; }
/** End what was only made ready (nobody has asked for it yet). */
function stopWarm(keep) {
  for (const o of sessions.values()) if (o.warm && (!keep || o.group !== keep)) stopSession(o);
  for (const x of starting.values()) if (x.warm && (!keep || x.group !== keep)) x.dead = true;
}
/** The player was closed: free the provider connection at once instead of after 90 s. */
function stopGroup(group) {
  for (const o of sessions.values()) if (o.group === group) stopSession(o);
  for (const x of starting.values()) if (x.group === group) x.dead = true;
}

/** How a conversion keeps up: { speed: film seconds per second, out: seconds made, from: where what is kept begins } (newest session of the film). */
function sessionStat(group) {
  let best = null;
  for (const s of sessions.values()) if (s.group === group && !s.dead && (!best || s.last > best.last)) best = s;
  return best ? { speed: best.speed || 0, out: best.out || 0, done: !!best.done, from: keptFrom(best) } : null;
}

module.exports = { keepProbes, _forgetProbe: forgetProbe, _hubArgs: hubArgs, stopSession, _installed: installed, _hideLinks: hideLinks, subSession, textSubs, wasFreed, _balance: balance, _sessions: sessions, cleanStart, stopGroup, stopAll, stopWarm, isWarm, stopWarmProbe, stopProbe, probed, warmProbing, activeSessions, has, probe, langName, plan, playsAsIs, hlsSession, hlsPlaylist, hlsFile, sessionStat, aspectArgs };
