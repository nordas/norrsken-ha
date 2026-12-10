'use strict';
/**
 * Memory for what only passes through: the film being converted, a download on its way to the Time Capsule, a
 * downloaded film on its way back. Home Assistant's own disk is never used for it: it is a virtual disk that grows
 * with every byte written and never shrinks, and on 2026-12-10 it filled the Mac's disk and froze the whole house.
 *
 * Home Assistant gives an add-on /dev/shm (and, with tmpfs: true, /tmp) as memory, each up to half the machine's
 * memory. That is far more than can be spared, so everything here has its own, much smaller, limit.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const IN_HA = !!process.env.SUPERVISOR_TOKEN;
const MEMORY_FS = new Set([0x01021994, 0x858458f6]); // tmpfs, ramfs

function isMemory(dir) { try { return MEMORY_FS.has(fs.statfsSync(dir).type); } catch (_) { return false; } }
function room(dir) { try { const s = fs.statfsSync(dir); return { free: s.bavail * s.bsize, total: s.blocks * s.bsize }; } catch (_) { return { free: 0, total: 0 }; } }

/** A folder in memory ('' when there is none in Home Assistant; elsewhere – a Mac, tests – the temp folder will do). */
function dir(name) {
  for (const d of ['/dev/shm', os.tmpdir()]) if (isMemory(d)) return path.join(d, name);
  return IN_HA ? '' : path.join(os.tmpdir(), name);
}

/**
 * How much of it one use may take: `full` bytes when there is plenty, less on a small machine (never more than a
 * quarter of the memory disk or a third of the memory that is free right now), never under `least`.
 */
function budget(full, least) {
  const base = ['/dev/shm', os.tmpdir()].find(isMemory);
  let n = Math.min(full, os.freemem() / 3);
  if (base) n = Math.min(n, room(base).total / 4);
  return Math.max(least, Math.floor(n));
}

module.exports = { IN_HA, isMemory, room, dir, budget };
