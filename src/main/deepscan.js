'use strict';
// Decides what a removed program may have left behind. Pure logic: Windows data comes in as `facts`.
const path = require('path').win32;
const crypto = require('crypto');
const L = require('./leftovers');
const S = require('./safety');

const LEVEL = { safe: 1, moderate: 2, advanced: 3 };
const CONF = { high: 1, medium: 2, low: 3 };
const TYPE_ORDER = { file: 1, registry: 2, regvalue: 3, service: 4, task: 5 };
const CORP = /\b(inc|llc|ltd|corp|corporation|co|gmbh|ag|limited|company|software|technologies|technology|foundation|team|group|project|systems|labs)\b\.?/gi;

const eq = (a, b) => !!a && !!b && String(a).toLowerCase() === String(b).toLowerCase();
const lastSeg = (k) => String(k).split('\\').pop();
const cleanPublisher = (s) => String(s || '').replace(CORP, ' ').replace(/[.,]/g, ' ').replace(/\s+/g, ' ').trim();

function exeOf(cmd) {
  const s = String(cmd || '').trim();
  const m = /^"([^"]+)"/.exec(s) || /^([A-Za-z]:\\[^"]*?\.(?:exe|dll|sys|bat|cmd|com))/i.exec(s) || /^(\S+)/.exec(s);
  return m ? m[1].replace(/^\\\?\?\\/, '') : null;
}

function nameInfo(p) {
  const exact = L.usable(p.name) ? String(p.name).trim() : null;
  const stripped = L.usable(L.cleanName(p.name)) ? L.cleanName(p.name) : null;
  const pub = L.usable(p.publisher) ? String(p.publisher).trim() : null;
  const pubShort = L.usable(cleanPublisher(p.publisher)) ? cleanPublisher(p.publisher) : null;
  return { exact, stripped, pub, pubShort };
}

/** Folders that belong to this program (from the registry data Windows kept about it). */
function installDirs(p, env) {
  const dirs = new Set();
  const add = (d) => { if (d && L.isSafeToTrash(d, env)) dirs.add(path.normalize(d).replace(/[\\/]+$/, '')); };
  add(p.installLocation);
  if (p.iconPath) add(path.dirname(p.iconPath));
  for (const cmd of [p.uninstallString, p.quietUninstallString]) { const e = exeOf(cmd); if (e && /\.exe$/i.test(e)) add(path.dirname(e)); }
  return [...dirs];
}

const inDirs = (p, dirs) => {
  if (!p || !dirs.length) return false;
  const n = L.norm(p);
  return dirs.some((d) => { const dn = L.norm(d); return n === dn || n.startsWith(dn + '\\'); });
};
const inWindows = (p, env) => { const w = L.norm(env.SystemRoot || env.windir || 'C:\\Windows'); const n = L.norm(p); return n === w || n.startsWith(w + '\\'); };

function finding(type, target, name, label, confidence, reason, extra = {}) {
  const id = crypto.createHash('sha1').update(`${type}|${String(target).toLowerCase()}|${String(name || '').toLowerCase()}`).digest('hex').slice(0, 12);
  return { id, type, target, name: name || null, label, confidence, reason, defaultChecked: confidence === 'high', ...extra };
}

// ----------------------------------------------------------------------- files
async function fileFindings(p, ctx, dirs) {
  const { env, fsx, facts } = ctx;
  const out = [];
  const seen = new Set();
  const consider = async (pth, kind, high, reason) => {
    const k = L.norm(pth);
    if (seen.has(k) || !L.isSafeToTrash(pth, env) || !(await fsx.exists(pth))) return;
    seen.add(k);
    const label = kind === 'shortcut' ? 'Shortcut' : kind === 'install' ? 'Program folder' : 'Settings and data';
    out.push(finding('file', path.normalize(pth), null, label, high ? 'high' : 'medium', reason, { kind }));
  };
  for (const c of L.candidatePaths(p, env)) {
    await consider(c.path, c.kind, c.defaultChecked, c.kind === 'data' ? 'A folder with the same name; may hold your settings or saved data' : c.defaultChecked ? 'Its own install folder or shortcut' : 'A folder with a similar name');
  }
  for (const d of dirs) await consider(d, 'install', true, 'Its own install folder');
  for (const sc of (facts.shortcuts || [])) if (inDirs(exeOf(sc.target) || sc.target, dirs)) await consider(sc.path, 'shortcut', true, 'A shortcut that opens a file in the install folder');
  if (ctx.level === 'advanced') {                         // vendor folders that would be left empty
    const N = nameInfo(p), R = L.roots(env);
    const taken = new Set(out.map((f) => L.norm(f.target)));
    for (const base of [R.pf, R.pf86, R.local, R.roam, R.pd, R.localLow]) {
      for (const v of [N.pub, N.pubShort].filter(Boolean)) {
        if (!base) continue;
        const dir = path.join(base, v);
        if (taken.has(L.norm(dir)) || !L.isSafeToTrash(dir, env) || !(await fsx.exists(dir))) continue;
        const kids = await fsx.listDir(dir);
        if (kids.every((k) => taken.has(L.norm(path.join(dir, k))))) { taken.add(L.norm(dir)); out.push(finding('file', path.normalize(dir), null, 'Empty vendor folder', 'low', 'Only holds this program, so it would be left empty', { kind: 'data' })); }
      }
    }
  }
  return out;
}

// -------------------------------------------------------------------- registry etc.
function registryFindings(p, ctx, dirs) {
  const { facts, env, level } = ctx;
  const N = nameInfo(p);
  const out = [];
  const add = (...a) => out.push(finding(...a));
  const mine = (cmd) => { const e = exeOf(cmd); return !!e && inDirs(e, dirs); };

  if (p.regKey) add('registry', p.regKey, null, 'Entry in the list of installed programs', 'high', 'The program is still listed by Windows');
  for (const a of (facts.appPaths || [])) if (mine(a.target) || inDirs(a.target, dirs)) add('registry', a.key, null, 'App Paths entry', 'high', 'Lets Windows find a file in the install folder');
  for (const r of (facts.run || [])) {
    if (mine(r.data)) add('regvalue', r.key, r.name, `Starts with Windows: ${r.name}`, 'high', 'Runs a file from the install folder at sign-in');
    else if (N.stripped && eq(r.name, N.stripped)) add('regvalue', r.key, r.name, `Starts with Windows: ${r.name}`, 'medium', 'Has the same name as the program');
  }
  for (const s of (facts.services || [])) {
    const e = exeOf(s.path);
    if (e && inWindows(e, env)) continue;
    const label = `Service: ${s.display || s.name}`;
    if (e && inDirs(e, dirs)) add('service', s.name, null, label, 'high', 'Runs a file from the install folder');
    else if (N.stripped && N.stripped.length >= 4 && (eq(s.name, N.stripped) || String(s.display || '').toLowerCase().includes(N.stripped.toLowerCase()))) add('service', s.name, null, label, 'medium', 'Has a similar name to the program');
  }
  for (const t of (facts.tasks || [])) {
    if (!S.isSafeTaskPath(t.path)) continue;
    const full = (t.path.endsWith('\\') ? t.path : t.path + '\\') + t.name;
    const e = exeOf(t.exec);
    if (e && inWindows(e, env)) continue;
    if (e && inDirs(e, dirs)) add('task', full, null, `Scheduled task: ${t.name}`, 'high', 'Runs a file from the install folder');
    else if (N.stripped && N.stripped.length >= 4 && (eq(t.name, N.stripped) || t.path.toLowerCase().includes(`\\${N.stripped.toLowerCase()}\\`) || String(t.name).toLowerCase().startsWith(N.stripped.toLowerCase()))) add('task', full, null, `Scheduled task: ${t.name}`, 'medium', 'Has a similar name to the program');
  }
  for (const k of (facts.software || [])) {
    const seg = lastSeg(k.key);
    if (S.PROTECTED.has(seg.toLowerCase())) continue;
    const subs = k.subs || [];
    if (N.stripped && eq(seg, N.stripped)) { add('registry', k.key, null, 'Program settings key', 'medium', 'A settings key with the same name as the program'); continue; }
    const isVendor = (N.pub && eq(seg, N.pub)) || (N.pubShort && eq(seg, N.pubShort));
    if (isVendor) {
      const own = subs.filter((s) => (N.stripped && eq(s, N.stripped)) || (N.exact && eq(s, N.exact)));
      for (const s of own) add('registry', `${k.key}\\${s}`, null, 'Program settings key', 'medium', `Under the publisher's key "${seg}"`);
      if (level === 'advanced' && subs.length && own.length === subs.length) add('registry', k.key, null, 'Publisher settings key', 'low', 'Only holds this program, so it would be left empty');
    } else if (level === 'advanced' && N.stripped && N.stripped.length >= 5 && seg.toLowerCase().includes(N.stripped.toLowerCase())) {
      add('registry', k.key, null, 'Similarly named settings key', 'low', 'The name contains the program name');
    }
  }
  for (const r of (ctx.refs || [])) {                      // advanced: any key whose data points into the install folder
    if (!inDirs(exeOf(r.data) || r.data, dirs) && !dirs.some((d) => String(r.data || '').toLowerCase().includes(d.toLowerCase()))) continue;
    const key = normalizeRefKey(r.key);
    if (key) add('registry', key, null, 'Registration pointing at the removed files', 'low', 'Its data refers to the install folder');
  }
  return out;
}

function normalizeRefKey(key) {                            // ...\CLSID\{guid}\InprocServer32 -> ...\CLSID\{guid}
  const p = S.parseKey(key);
  if (!p) return null;
  const i = p.lower.findIndex((x, n) => n > 0 && S.GUID.test(p.parts[n]) && ['clsid', 'typelib', 'appid', 'interface'].includes(p.lower[n - 1]));
  if (i < 0) return key;
  return `${p.hive}\\${p.parts.slice(0, i + 1).join('\\')}`;
}

function traceFindings(trace, ctx) {
  const out = [];
  if (!trace) return out;
  const why = 'Recorded when this program was installed';
  for (const f of trace.files || []) out.push(finding('file', f, null, 'Installed file or folder', 'high', why, { kind: 'install' }));
  for (const k of trace.registryKeys || []) out.push(finding('registry', k, null, 'Settings key it created', 'high', why));
  for (const r of trace.runValues || []) out.push(finding('regvalue', r.key, r.name, `Starts with Windows: ${r.name}`, 'high', why));
  for (const s of trace.services || []) out.push(finding('service', s, null, `Service: ${s}`, 'high', why));
  for (const t of trace.tasks || []) out.push(finding('task', t, null, `Scheduled task: ${lastSeg(t)}`, 'high', why));
  return out;
}

const safeFinding = (f, env) => {
  if (f.type === 'file') return L.isSafeToTrash(f.target, env);
  if (f.type === 'registry') return S.isSafeRegistryKey(f.target);
  if (f.type === 'regvalue') return S.isSafeRunKey(f.target) && !!f.name;
  if (f.type === 'service') return S.isService(f.target);
  if (f.type === 'task') return S.isSafeTaskPath(f.target);
  return false;
};

/** ctx: { env, facts, level, fsx: {exists,sizeKB,listDir}, others, trace, refs } */
async function scan(p, ctx) {
  const level = LEVEL[ctx.level] ? ctx.level : 'moderate';
  const c = { ...ctx, level, facts: ctx.facts || {} };
  const dirs = installDirs(p, c.env);
  const all = [...(await fileFindings(p, c, dirs)), ...registryFindings(p, c, dirs), ...traceFindings(c.trace, c)];
  const best = new Map();
  for (const f of all) { const o = best.get(f.id); if (!o || CONF[f.confidence] < CONF[o.confidence]) best.set(f.id, f); }
  const otherDirs = (ctx.others || []).filter((o) => o.id !== p.id && o.installLocation).map((o) => L.norm(o.installLocation));
  const out = [];
  for (const f of best.values()) {
    if (CONF[f.confidence] > LEVEL[level] && !(f.reason || '').startsWith('Recorded')) continue;
    if (!safeFinding(f, c.env)) continue;
    if (f.type === 'file') {                              // never touch another installed program's folder
      const n = L.norm(f.target);
      if (otherDirs.some((o) => o === n || o.startsWith(n + '\\') || n.startsWith(o + '\\'))) continue;
      try { f.sizeKB = await c.fsx.sizeKB(f.target); } catch { f.sizeKB = 0; }
    }
    out.push(f);
  }
  return out.sort((a, b) => TYPE_ORDER[a.type] - TYPE_ORDER[b.type] || CONF[a.confidence] - CONF[b.confidence] || String(a.label).localeCompare(b.label));
}

module.exports = { scan, installDirs, exeOf, nameInfo, finding, normalizeRefKey, cleanPublisher, safeFinding, LEVEL };
