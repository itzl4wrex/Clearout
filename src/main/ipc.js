'use strict';
// Everything the window may ask for. The window only ever sends IDs; this side looks things up itself,
// so the window can never make us run an arbitrary command or touch an arbitrary path.
const crypto = require('crypto');
const P = require('./programs');
const D = require('./deepscan');
const M = require('./monitor');
const { applyFindings, undoSession } = require('./cleaner');

function overlayFor(dark) {
  return dark ? { color: '#16161a', symbolColor: '#ededf2', height: 44 } : { color: '#f5f5f8', symbolColor: '#1b1b22', height: 44 };
}

const LEVELS = ['safe', 'moderate', 'advanced'];
const MAX_ITEMS = 3000;

function register(deps) {
  const { ipcMain, app, shell, dialog, nativeTheme, runPs, runExe, runFile, fsx, env, store, getWindow,
    sessions, traces, makeOps, restorePoint, collectFacts, searchRefs, snapshot, sizeOf } = deps;
  let programs = new Map();
  let generation = 0;
  const scans = new Map();
  let factsCache = null;
  let mon = { state: 'idle', before: null, cancel: false, pending: null };

  const send = (channel, payload) => { const w = getWindow(); if (w && !w.isDestroyed()) w.webContents.send(channel, payload); };
  const handle = (channel, fn) => ipcMain.handle(channel, async (_e, ...args) => fn(...args));
  const parse = (text) => { try { return JSON.parse(text || '[]'); } catch { return []; } };
  const applyOverlay = () => {
    const w = getWindow();
    if (w && typeof w.setTitleBarOverlay === 'function') { try { w.setTitleBarOverlay(overlayFor(nativeTheme.shouldUseDarkColors)); } catch { /* not supported */ } }
  };
  const getFacts = async () => {
    if (factsCache && Date.now() - factsCache.at < 30000) return factsCache.facts;
    const facts = await collectFacts();
    factsCache = { at: Date.now(), facts };
    return facts;
  };

  async function background(list, gen) {
    for (const p of list) {
      if (gen !== generation) return;
      if (!p.iconPath) continue;
      try {
        const img = await app.getFileIcon(p.iconPath, { size: 'normal' });
        if (img && !img.isEmpty()) send('program:icon', { id: p.id, dataUrl: img.toDataURL() });
      } catch { /* no icon */ }
    }
    for (const p of list) {
      if (gen !== generation) return;
      if (p.sizeKB == null && p.installLocation) {
        try { const kb = await fsx.sizeKB(p.installLocation); if (kb > 0) { p.sizeKB = kb; send('program:size', { id: p.id, sizeKB: kb }); } } catch { /* missing */ }
      }
    }
  }

  // ---------------------------------------------------------------- programs
  handle('programs:list', async () => {
    const [reg, store_] = await Promise.all([runPs(P.REG_SCRIPT), runPs(P.STORE_SCRIPT).catch(() => '[]')]);
    const list = [...P.parseRegistry(parse(reg)), ...P.parseStore(parse(store_))];
    for (const p of list) p.hasTrace = !!traces.findFor(p);
    programs = new Map(list.map((p) => [p.id, p]));
    generation += 1;
    factsCache = null;
    background(list, generation);
    return list;
  });

  handle('programs:uninstall', async (id, silent) => {
    const p = programs.get(id);
    if (!p) return { ok: false, message: 'Unknown program. Refresh the list and try again.' };
    const cmd = P.buildUninstallCommand(p, { silent: !!silent });
    if (!cmd) return { ok: false, message: 'This program has no uninstaller. Use "Force remove" instead.' };
    let code;
    try { ({ code } = await runFile(cmd.file, cmd.args, { verbatim: cmd.verbatim })); } catch (e) { return { ok: false, message: `Couldn't start the uninstaller: ${e.message}` }; }
    let still = true;
    try { still = /true/i.test(await runPs(P.stillInstalledScript(p))); } catch { still = code !== 0; }
    let message = '';
    if (still) message = code ? `The uninstaller reported an error (code ${code}).` : 'The program is still installed. The uninstall may have been cancelled.';
    else if (code === 3010 || code === 1641) message = 'Done. A restart is needed to finish.';
    return { ok: !still, stillInstalled: still, code, message };
  });

  handle('programs:openFolder', async (id) => {
    const p = programs.get(id);
    return p && p.installLocation ? shell.openPath(p.installLocation) : 'No install folder known.';
  });

  // ---------------------------------------------------------------- deep scan + clean-up
  handle('deep:scan', async (id, level) => {
    const p = programs.get(id);
    if (!p) return { ok: false, message: 'Unknown program. Refresh the list and try again.' };
    const lv = LEVELS.includes(level) ? level : store.getSettings().scanLevel;
    send('deep:progress', { text: 'Reading what Windows knows about it…' });
    let facts = {};
    try { facts = await getFacts(); } catch { facts = {}; }
    const dirs = D.installDirs(p, env);
    let refs = [];
    if (lv === 'advanced' && dirs.length) {
      send('deep:progress', { text: 'Searching the registry (this can take a minute)…' });
      try { refs = await searchRefs(dirs); } catch { refs = []; }
    }
    send('deep:progress', { text: 'Checking for leftovers…' });
    const trace = traces.findFor(p);
    const findings = await D.scan(p, { env, facts, level: lv, fsx, others: [...programs.values()], trace, refs });
    const scanId = crypto.randomUUID();
    scans.set(scanId, { program: p, findings, dirs });
    while (scans.size > 20) scans.delete(scans.keys().next().value);
    return { ok: true, scanId, level: lv, hasTrace: !!trace, dirs, findings };
  });

  handle('deep:apply', async (scanId, ids, opts = {}) => {
    const sc = scans.get(scanId);
    if (!sc) return { ok: false, message: 'This scan has expired. Scan again.' };
    const want = new Set(Array.isArray(ids) ? ids : []);
    const chosen = sc.findings.filter((f) => want.has(f.id));
    if (!chosen.length) return { ok: false, message: 'Nothing was selected.' };
    let rp = null;
    if (store.getSettings().restorePoint && chosen.some((f) => f.type !== 'file')) {
      send('deep:progress', { text: 'Creating a restore point…' });
      rp = await restorePoint(`Clearout: ${sc.program.name}`);
    }
    const force = !!(opts && opts.force);
    const session = sessions.create({ program: sc.program, kind: force ? 'force' : 'cleanup' });
    session.data.restorePoint = rp;
    const ops = makeOps(session.id);
    let stopped = 0;
    if (force && sc.dirs.length) { send('deep:progress', { text: 'Closing programs that run from its folder…' }); stopped = await ops.stopProcessesIn(sc.dirs); }
    const results = await applyFindings(chosen, { ops, session, onProgress: (p) => send('deep:progress', { text: p.label, done: p.done, total: p.total }) });
    session.save();
    const ok = new Set(results.filter((r) => r.ok).map((r) => r.id));
    const freedKB = chosen.filter((f) => ok.has(f.id)).reduce((s, f) => s + (f.sizeKB || 0), 0);
    scans.delete(scanId);
    return { ok: true, sessionId: session.id, results, restorePoint: rp, freedKB, stopped };
  });

  // ---------------------------------------------------------------- undo center
  handle('sessions:list', () => sessions.list());
  handle('sessions:undo', async (id) => {
    const d = sessions.get(id);
    if (!d) return { ok: false, message: 'This clean-up was not found.' };
    if (d.undoneAt) return { ok: false, message: 'This clean-up was already undone.' };
    const results = await undoSession(d, makeOps(id));
    const failed = results.filter((r) => !r.ok);
    if (!failed.length) sessions.markUndone(id);
    return { ok: true, results, restored: results.length - failed.length, failed: failed.length, needsRestart: results.some((r) => r.ok && r.type === 'service') };
  });
  handle('sessions:remove', async (id) => sessions.remove(id));
  handle('sessions:purge', async () => { let n = 0; for (const s of sessions.list()) if (await sessions.remove(s.id)) n += 1; return n; });
  handle('quarantine:info', async () => {
    const list = sessions.list();
    let kb = 0;
    for (const s of list) { const d = sessions.get(s.id); for (const a of d.actions) if (a.quarantine && sizeOf) kb += await sizeOf(a.quarantine).catch(() => 0); }
    return { sessions: list.length, sizeKB: kb };
  });

  // ---------------------------------------------------------------- install monitor
  handle('monitor:start', async () => {
    if (mon.state !== 'idle') return { ok: false, message: 'A recording is already in progress.' };
    mon = { state: 'snapshotting', before: null, cancel: false, pending: null };
    try {
      mon.before = await snapshot({ onProgress: (n) => send('monitor:progress', { text: `Recording… ${n.toLocaleString()} items so far`, count: n }), isCancelled: () => mon.cancel });
      mon.state = 'waiting';
      return { ok: true, truncated: !!mon.before.truncated };
    } catch (e) {
      mon = { state: 'idle', before: null, cancel: false, pending: null };
      return { ok: false, message: e.message === 'Cancelled' ? 'Recording cancelled.' : `Could not record: ${e.message}` };
    }
  });
  handle('monitor:finish', async () => {
    if (mon.state !== 'waiting') return { ok: false, message: 'No recording is waiting for an installer.' };
    mon.state = 'diffing';
    try {
      const after = await snapshot({ onProgress: (n) => send('monitor:progress', { text: `Comparing… ${n.toLocaleString()} items`, count: n }), isCancelled: () => mon.cancel });
      const d = M.diffSnapshots(mon.before, after);
      const all = M.diffToFindings(d, env);
      const items = all.slice(0, MAX_ITEMS);
      const tempId = crypto.randomUUID();
      const named = d.uninstall.find((u) => u.name);
      mon.pending = { tempId, d, items };
      mon.state = 'review';
      return { ok: true, tempId, suggestedName: named ? named.name : '', items, hidden: all.length - items.length };
    } catch (e) {
      mon = { state: 'idle', before: null, cancel: false, pending: null };
      return { ok: false, message: e.message === 'Cancelled' ? 'Cancelled.' : `Could not compare: ${e.message}` };
    }
  });
  handle('monitor:save', async (tempId, name, ids) => {
    if (mon.state !== 'review' || !mon.pending || mon.pending.tempId !== tempId) return { ok: false, message: 'This recording has expired.' };
    const want = new Set(Array.isArray(ids) ? ids : []);
    const chosen = mon.pending.items.filter((f) => want.has(f.id));
    if (!chosen.length) return { ok: false, message: 'Nothing was selected.' };
    const t = traces.save(M.buildTrace(name, mon.pending.d, chosen));
    mon = { state: 'idle', before: null, cancel: false, pending: null };
    return { ok: true, id: t.id };
  });
  handle('monitor:cancel', async () => { mon.cancel = true; if (mon.state !== 'snapshotting' && mon.state !== 'diffing') mon = { state: 'idle', before: null, cancel: false, pending: null }; return { ok: true }; });
  handle('monitor:status', () => ({ state: mon.state }));
  handle('traces:list', () => traces.list());
  handle('traces:remove', (id) => traces.remove(id));

  // ---------------------------------------------------------------- system, settings, history
  handle('system:isAdmin', async () => { try { return /true/i.test(await runPs(P.ADMIN_SCRIPT)); } catch { return false; } });
  handle('system:relaunchAdmin', async () => {
    const exe = String(process.execPath).replace(/'/g, "''");
    const r = await runExe('powershell.exe', ['-NoProfile', '-Command', `Start-Process -FilePath '${exe}' -Verb RunAs`]);
    if (r.code === 0) { setTimeout(() => app.quit(), 300); return { ok: true }; }
    return { ok: false, message: 'Administrator permission was not given.' };
  });
  handle('settings:get', () => store.getSettings());
  handle('settings:set', (partial) => { const s = store.setSettings(partial); nativeTheme.themeSource = s.theme; applyOverlay(); return s; });
  handle('history:get', () => store.getHistory());
  handle('history:add', (entry) => store.addHistory(entry || {}));
  handle('export:csv', async (text) => {
    if (typeof text !== 'string' || text.length > 5e6) return { ok: false, message: 'Nothing to export.' };
    const r = await dialog.showSaveDialog(getWindow(), { defaultPath: 'installed-programs.csv', filters: [{ name: 'CSV', extensions: ['csv'] }] });
    if (r.canceled || !r.filePath) return { ok: false, canceled: true };
    await fsx.writeFile(r.filePath, '\ufeff' + text);
    return { ok: true, path: r.filePath };
  });
  nativeTheme.on('updated', () => { applyOverlay(); send('theme:changed', { dark: nativeTheme.shouldUseDarkColors }); });
}

module.exports = { register, overlayFor };
