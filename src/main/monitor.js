'use strict';
// Install monitor: take a picture of the PC, let an installer run, take another, and keep the difference.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const L = require('./leftovers');
const D = require('./deepscan');

const NOISE = ['\\temp\\', '\\microsoft\\windows\\', '\\microsoft\\edge\\', '\\google\\chrome\\user data', '\\packages\\', '\\crashdumps\\',
  '\\inetcache\\', '\\cache\\', '\\code cache\\', '\\gpucache\\', '\\clearout\\', '\\.clearout', '\\windowsapps\\'];
/** Noise is judged on the part of the path BELOW the scanned folder, so a PC whose own folders contain "Temp" still works. */
const isNoise = (rel) => { const low = '\\' + String(rel).toLowerCase().replace(/\//g, '\\') + '\\'; return NOISE.some((n) => low.includes(n)); };

function snapshotRoots(env) {
  const R = L.roots(env);
  const list = [R.pf, R.pf86, R.pd, R.local, R.localLow, R.roam, R.desktop, R.pubDesktop].filter(Boolean);
  return [...new Set(list)];
}

/** Every file and folder under the usual install locations (names only, so it is quick). */
async function snapshotFiles(env, fsx = fs, { cap = 1500000, onProgress, isCancelled } = {}) {
  const files = new Map();
  const stack = snapshotRoots(env).map((r) => ({ dir: r, root: r }));
  let n = 0;
  while (stack.length) {
    const { dir, root } = stack.pop();
    let entries;
    try { entries = await fsx.promises.readdir(dir, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (isNoise(path.relative(root, full))) continue;
      files.set(full.toLowerCase(), full);
      if (e.isDirectory() && !e.isSymbolicLink()) stack.push({ dir: full, root });
      if (++n > cap) return { files, truncated: true };
    }
    if (onProgress && n % 2000 < entries.length) onProgress(n);
    if (isCancelled && isCancelled()) throw new Error('Cancelled');
  }
  return { files, truncated: false };
}

const REG_SNAP_SCRIPT = String.raw`$ErrorActionPreference='SilentlyContinue'
$sw=New-Object System.Collections.Generic.List[string]
function Walk($p,$s,$d){ if($d -gt 3){return}; Get-ChildItem -LiteralPath $p | ForEach-Object { if(-not ($d -eq 1 -and $_.PSChildName -eq 'Classes')){ $k=$s+'\'+$_.PSChildName; $sw.Add($k); Walk $_.PSPath $k ($d+1) } } }
Walk 'HKCU:\Software' 'HKCU\Software' 1; Walk 'HKLM:\SOFTWARE' 'HKLM\SOFTWARE' 1
$un=@(); foreach($r in @(@('HKLM','HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall'),@('HKLM','HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall'),@('HKCU','HKCU:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall'))){ Get-ChildItem -LiteralPath $r[1] | ForEach-Object { $un += [pscustomobject]@{ key=($r[0]+'\'+($_.Name -replace '^HKEY_[A-Z_]+\\','')); name=[string](Get-ItemProperty -LiteralPath $_.PSPath).DisplayName } } }
$run=@(); foreach($k in 'HKCU:\SOFTWARE\Microsoft\Windows\CurrentVersion\Run','HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Run','HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Run'){ $p=Get-ItemProperty -LiteralPath $k; if($p){ foreach($n in $p.PSObject.Properties){ if($n.Name -notlike 'PS*'){ $run += [pscustomobject]@{ key=(($k -replace '^HKCU:','HKCU') -replace '^HKLM:','HKLM'); name=$n.Name; data=[string]$n.Value } } } } }
$svc=@(Get-CimInstance Win32_Service | ForEach-Object { $_.Name })
$tasks=@(Get-ScheduledTask | ForEach-Object { $_.TaskPath + $_.TaskName })
ConvertTo-Json -InputObject ([pscustomobject]@{ software=$sw.ToArray(); uninstall=$un; run=$run; services=$svc; tasks=$tasks }) -Compress -Depth 4`;

const arr = (v) => (Array.isArray(v) ? v : v == null ? [] : [v]);
function parseRegSnapshot(text) {
  let o = {};
  try { o = JSON.parse(text || '{}') || {}; } catch { o = {}; }
  const set = (a) => new Set(arr(a).map(String));
  return {
    software: new Map(arr(o.software).map((k) => [String(k).toLowerCase(), String(k)])),
    uninstall: new Map(arr(o.uninstall).filter((x) => x && x.key).map((x) => [String(x.key).toLowerCase(), { key: String(x.key), name: String(x.name || '') }])),
    run: new Map(arr(o.run).filter((x) => x && x.key && x.name).map((x) => [`${x.key}|${x.name}`.toLowerCase(), { key: String(x.key), name: String(x.name), data: String(x.data || '') }])),
    services: set(o.services), tasks: set(o.tasks),
  };
}

const added = (before, after) => { const out = []; for (const [k, v] of after) if (!before.has(k)) out.push(v); return out; };

/** What appeared between two snapshots. Folders that are entirely new are reported once, not file by file. */
function diffSnapshots(a, b) {
  const newFiles = added(a.files, b.files);
  const lows = new Set(newFiles.map((f) => f.toLowerCase()));
  const files = newFiles.filter((f) => !lows.has(path.dirname(f).toLowerCase()));
  const keys = added(a.reg.software, b.reg.software);
  const klows = new Set(keys.map((k) => k.toLowerCase()));
  const registryKeys = keys.filter((k) => !klows.has(k.slice(0, k.lastIndexOf('\\')).toLowerCase()) && !/^(HKCU\\Software|HKLM\\SOFTWARE)\\(WOW6432Node\\)?Microsoft(\\|$)/i.test(k));
  return {
    files, registryKeys,
    uninstall: added(a.reg.uninstall, b.reg.uninstall),
    runValues: added(a.reg.run, b.reg.run),
    services: [...b.reg.services].filter((s) => !a.reg.services.has(s)),
    tasks: [...b.reg.tasks].filter((t) => !a.reg.tasks.has(t) && !/^\\Microsoft\\/i.test(t)),
  };
}

/** The same item format the scanner uses, so the window can show a recording like any other result. */
function diffToFindings(d, env) {
  const why = 'Added while the installer ran';
  const out = [];
  for (const f of d.files) out.push(D.finding('file', f, null, 'Installed file or folder', 'high', why, { kind: 'install' }));
  for (const u of d.uninstall) out.push(D.finding('registry', u.key, null, `Entry in the list of installed programs${u.name ? ': ' + u.name : ''}`, 'high', why));
  for (const k of d.registryKeys) out.push(D.finding('registry', k, null, 'Settings key', 'high', why));
  for (const r of d.runValues) out.push(D.finding('regvalue', r.key, r.name, `Starts with Windows: ${r.name}`, 'high', why));
  for (const s of d.services) out.push(D.finding('service', s, null, `Service: ${s}`, 'high', why));
  for (const t of d.tasks) out.push(D.finding('task', t, null, `Scheduled task: ${t.split('\\').pop()}`, 'high', why));
  return out.filter((f) => D.safeFinding(f, env));
}

function buildTrace(name, d, chosen) {
  const of = (t) => chosen.filter((f) => f.type === t);
  const u = d.uninstall.find((x) => chosen.some((f) => f.target === x.key)) || null;
  return {
    version: 1, id: crypto.randomUUID(), name: String(name || 'Unnamed program').slice(0, 120), createdAt: new Date().toISOString(),
    programKey: u ? u.key : null,
    files: of('file').map((f) => f.target),
    registryKeys: of('registry').map((f) => f.target),
    runValues: of('regvalue').map((f) => ({ key: f.target, name: f.name })),
    services: of('service').map((f) => f.target),
    tasks: of('task').map((f) => f.target),
  };
}

function createTraces(dir, fsx = fs) {
  const base = path.join(dir, 'traces');
  const file = (id) => path.join(base, `${id}.json`);
  const read = (id) => { try { return JSON.parse(fsx.readFileSync(file(id), 'utf8')); } catch { return null; } };
  const same = (a, b) => !!a && !!b && String(a).toLowerCase() === String(b).toLowerCase();
  return {
    save(t) { fsx.mkdirSync(base, { recursive: true }); fsx.writeFileSync(file(t.id), JSON.stringify(t)); return t; },
    get: read,
    list() {
      let ids = [];
      try { ids = fsx.readdirSync(base).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5)); } catch { /* none */ }
      return ids.map(read).filter(Boolean).map((t) => ({ id: t.id, name: t.name, createdAt: t.createdAt, programKey: t.programKey, counts: { files: t.files.length, keys: t.registryKeys.length, startup: t.runValues.length, services: t.services.length, tasks: t.tasks.length } }))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    },
    remove(id) { try { fsx.unlinkSync(file(id)); return true; } catch { return false; } },
    findFor(p) {
      for (const s of this.list()) {
        if (s.programKey && p.regKey && same(s.programKey, p.regKey)) return read(s.id);
        if (same(s.name, p.name) || same(s.name, L.cleanName(p.name))) return read(s.id);
      }
      return null;
    },
  };
}

module.exports = { snapshotFiles, snapshotRoots, isNoise, REG_SNAP_SCRIPT, parseRegSnapshot, diffSnapshots, diffToFindings, buildTrace, createTraces };
