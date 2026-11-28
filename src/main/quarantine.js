'use strict';
// Removed files are moved here (not deleted) so a clean-up can be undone. Same drive = instant move.
const fs = require('fs');
const path = require('path');

const driveOf = (p) => { const m = /^([A-Za-z]:)/.exec(String(p)); return m ? m[1].toUpperCase() : ''; };

function quarantineRoot(orig, env) {
  const pd = env.ProgramData || 'C:\\ProgramData';
  const d = driveOf(orig);
  return !d || d === driveOf(pd) ? path.join(pd, 'Clearout', 'Quarantine') : path.join(d + path.sep, '.Clearout-Quarantine');
}

async function moveIn(orig, sessionId, n, env, fsx = fs) {
  const dir = path.join(quarantineRoot(orig, env), sessionId);
  await fsx.promises.mkdir(dir, { recursive: true });
  const dest = path.join(dir, `${n}-${path.basename(orig)}`);
  try {
    await fsx.promises.rename(orig, dest);
  } catch (e) {
    if (e.code !== 'EXDEV') throw e;                                    // different drive: copy, then remove
    await fsx.promises.cp(orig, dest, { recursive: true, errorOnExist: true, force: false, preserveTimestamps: true });
    await fsx.promises.rm(orig, { recursive: true, force: true });
  }
  return dest;
}

async function restore(dest, orig, fsx = fs) {
  await fsx.promises.mkdir(path.dirname(orig), { recursive: true });
  let target = orig;
  const ext = path.extname(orig), base = orig.slice(0, orig.length - ext.length);
  for (let i = 0; ; i++) {
    try { await fsx.promises.access(target); } catch { break; }       // free: use it
    target = `${base} (restored${i ? ' ' + (i + 1) : ''})${ext}`;     // something new is there now: do not overwrite it
  }
  try { await fsx.promises.rename(dest, target); }
  catch (e) {
    if (e.code !== 'EXDEV') throw e;
    await fsx.promises.cp(dest, target, { recursive: true, errorOnExist: true, force: false, preserveTimestamps: true });
    await fsx.promises.rm(dest, { recursive: true, force: true });
  }
  return target;
}

async function sizeOf(p, fsx = fs) {
  let total = 0;
  const walk = async (d) => {
    let st; try { st = await fsx.promises.lstat(d); } catch { return; }
    if (st.isDirectory()) { let kids = []; try { kids = await fsx.promises.readdir(d); } catch { /* skip */ } for (const k of kids) await walk(path.join(d, k)); }
    else total += st.size;
  };
  await walk(p);
  return Math.round(total / 1024);
}

module.exports = { quarantineRoot, moveIn, restore, sizeOf, driveOf };
