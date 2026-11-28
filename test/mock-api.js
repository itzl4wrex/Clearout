// Stand-in for the Windows side, so the window can be tried in any browser (used by tests only).
(() => {
  const day = (n) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);
  const mk = (id, name, publisher, version, sizeMB, days, extra = {}) => ({
    id, source: 'registry', name, publisher, version, installDate: days == null ? null : day(days),
    installLocation: `C:\\Program Files\\${name.split(' ')[0]}`, sizeKB: sizeMB == null ? null : Math.round(sizeMB * 1024),
    uninstallString: `"C:\\Program Files\\${name.split(' ')[0]}\\unins000.exe"`, quietUninstallString: null, msiGuid: null,
    regKey: `HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\${id}`, hive: 'HKLM', wow64: false, iconPath: 'x.exe',
    packageFullName: null, canUninstall: true, ...extra,
  });
  const store = (id, name, ver, days) => ({ ...mk(id, name, 'Microsoft Corporation', ver, null, days), source: 'store', id: 'store:' + id, installLocation: null, uninstallString: null, regKey: null, hive: null, packageFullName: id, iconPath: null });
  let list = [
    mk('r1', '7-Zip 23.01 (x64)', 'Igor Pavlov', '23.01', 5.4, 120),
    mk('r2', 'Google Chrome', 'Google LLC', '131.0.6778', 612, 3),
    mk('r3', 'Visual Studio Community 2022', 'Microsoft Corporation', '17.12', 6400, 200),
    mk('r4', 'Discord', 'Discord Inc.', '1.0.9175', 380, 12),
    mk('r5', 'Steam', 'Valve Corporation', '3.0', 2300, 340),
    mk('r6', 'Spotify', 'Spotify AB', '1.2.50', 310, 2),
    mk('r7', 'VLC media player', 'VideoLAN', '3.0.21', 180, 500),
    mk('r8', 'Notepad++', 'Notepad++ Team', '8.6.9', 12, 60),
    mk('r9', 'Python 3.12.1 (64-bit)', 'Python Software Foundation', '3.12.1', 98, 90),
    mk('r10', 'Zoom Workplace', 'Zoom Communications', '6.2.0', 420, 25),
    mk('r11', 'WinRAR 7.01', 'win.rar GmbH', '7.01', null, null, { canUninstall: false, uninstallString: null }),
    mk('r12', 'Node.js', 'Node.js Foundation', '22.11.0', 76, 15, { msiGuid: '{11111111-2222-3333-4444-555555555555}' }),
    store('Clipchamp.Clipchamp_2.9_x', 'Clipchamp', '2.9.1', 30),
    store('Microsoft.MicrosoftSolitaireCollection_4_x', 'Microsoft Solitaire Collection', '4.20', 400),
    store('Microsoft.XboxApp_48_x', 'Xbox', '48.1', 8),
  ];
  let history = [];
  let settings = { theme: 'system', accent: '#7c5cff', silent: false, adminBannerDismissed: false, scanLevel: 'moderate', restorePoint: true, quarantineDays: 30 };
  let sessions = [], traces = [], scans = {}, pending = null;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const iconFor = (name, hue) => 'data:image/svg+xml;utf8,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="hsl(${hue} 70% 55%)"/><text x="16" y="21" font-size="14" text-anchor="middle" fill="white" font-family="sans-serif">${name[0]}</text></svg>`);
  const cb = { icon: [], size: [], theme: [], deep: [], mon: [] };
  window.__calls = [];
  window.api = {
    listPrograms: async () => {
      await sleep(250);
      setTimeout(() => { list.slice(0, 6).forEach((p, i) => cb.icon.forEach((f) => f({ id: p.id, dataUrl: iconFor(p.name, i * 60) }))); }, 200);
      setTimeout(() => { const p = list.find((x) => x.id === 'r11'); if (p) cb.size.forEach((f) => f({ id: 'r11', sizeKB: 45000 })); }, 400);
      return list.map((p) => ({ ...p }));
    },
    uninstall: async (id, silent) => {
      window.__calls.push(['uninstall', id, silent]);
      await sleep(350);
      if (id === 'r10') return { ok: false, stillInstalled: true, code: 0, message: 'The program is still installed. The uninstall may have been cancelled.' };
      if (id === 'r4') return { ok: false, stillInstalled: true, code: 1603, message: 'The uninstaller reported an error (code 1603).' };
      list = list.filter((p) => p.id !== id);
      return { ok: true, stillInstalled: false, code: 0, message: '' };
    },
    deepScan: async (id, level) => {
      window.__calls.push(['scan', id, level]);
      cb.deep.forEach((f) => f({ text: 'Reading what Windows knows about it…' }));
      await sleep(250);
      const F = (id_, type, target, label, confidence, reason, extra = {}) => ({ id: id_, type, target, name: null, label, confidence, reason, defaultChecked: confidence === 'high', ...extra });
      let all = [];
      if (id === 'r1') all = [
        F('f1', 'file', 'C:\\Program Files\\7-Zip', 'Program folder', 'high', 'Its own install folder or shortcut', { sizeKB: 1200 }),
        F('f2', 'file', 'C:\\ProgramData\\Microsoft\\Windows\\Start Menu\\Programs\\7-Zip\\7-Zip File Manager.lnk', 'Shortcut', 'high', 'A shortcut that opens a file in the install folder', { sizeKB: 1 }),
        F('f5', 'file', 'C:\\Users\\Bob\\AppData\\Roaming\\7-Zip', 'Settings and data', 'medium', 'A folder with the same name; may hold your settings or saved data', { sizeKB: 12 }),
        F('f3', 'registry', 'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\7-Zip', 'Entry in the list of installed programs', 'high', 'The program is still listed by Windows'),
        F('f6', 'registry', 'HKCU\\Software\\7-Zip', 'Program settings key', 'medium', 'A settings key with the same name as the program'),
        F('f7', 'registry', 'HKCU\\Software\\Igor Pavlov', 'Publisher settings key', 'low', 'Only holds this program, so it would be left empty'),
        F('f8', 'registry', 'HKLM\\SOFTWARE\\Classes\\CLSID\\{AAAAAAAA-0000-1111-2222-333333333333}', 'Registration pointing at the removed files', 'low', 'Its data refers to the install folder'),
        { ...F('f4', 'regvalue', 'HKCU\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Run', 'Starts with Windows: 7zTray', 'high', 'Runs a file from the install folder at sign-in'), name: '7zTray' },
      ];
      if (id === 'r11') all = [
        F('w1', 'file', 'C:\\Program Files\\WinRAR', 'Program folder', 'high', 'Its own install folder or shortcut', { sizeKB: 9000 }),
        F('w2', 'registry', 'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\WinRAR', 'Entry in the list of installed programs', 'high', 'The program is still listed by Windows'),
        F('w3', 'registry', 'HKCU\\Software\\WinRAR', 'Program settings key', 'medium', 'A settings key with the same name as the program'),
      ];
      const rank = { safe: 1, moderate: 2, advanced: 3 }, conf = { high: 1, medium: 2, low: 3 };
      const lv = ['safe', 'moderate', 'advanced'].includes(level) ? level : settings.scanLevel;
      const findings = all.filter((f) => conf[f.confidence] <= rank[lv]);
      const scanId = 'scan' + Math.random();
      scans[scanId] = { id, findings, program: list.find((x) => x.id === id) || {} };
      return { ok: true, scanId, level: lv, hasTrace: false, dirs: [], findings };
    },
    deepApply: async (scanId, ids, opts) => {
      window.__calls.push(['apply', scanId, ids, opts]);
      cb.deep.forEach((f) => f({ text: 'Removing…', done: 0, total: ids.length }));
      await sleep(300);
      const sc = scans[scanId]; const chosen = sc.findings.filter((f) => ids.includes(f.id));
      const counts = {}; chosen.forEach((f) => { counts[f.type] = (counts[f.type] || 0) + 1; });
      const p = sc.program || {};
      sessions = [{ id: 's' + (sessions.length + 1), date: new Date().toISOString(), kind: opts && opts.force ? 'force' : 'cleanup', program: { name: p.name || 'Program', version: p.version || '' }, restorePoint: { ok: true, message: 'Restore point created.' }, undoneAt: null, counts }, ...sessions];
      if (opts && opts.force) list = list.filter((x) => x.id !== sc.id);
      return { ok: true, sessionId: sessions[0].id, results: chosen.map((f) => ({ id: f.id, ok: !/CLSID/.test(f.target) || true })), restorePoint: { ok: true, message: 'Restore point created.' }, freedKB: chosen.reduce((s, f) => s + (f.sizeKB || 0), 0), stopped: opts && opts.force ? 1 : 0 };
    },
    sessionsList: async () => sessions.map((s) => ({ ...s })),
    sessionsUndo: async (id) => { window.__calls.push(['undo', id]); const s = sessions.find((x) => x.id === id); if (s) s.undoneAt = new Date().toISOString(); return { ok: true, restored: 5, failed: 0, needsRestart: false }; },
    sessionsRemove: async (id) => { sessions = sessions.filter((s) => s.id !== id); return true; },
    sessionsPurge: async () => { const n = sessions.length; sessions = []; return n; },
    quarantineInfo: async () => ({ sessions: sessions.length, sizeKB: 4096 * sessions.length }),
    monitorStart: async () => { window.__calls.push(['monitorStart']); cb.mon.forEach((f) => f({ text: 'Recording… 1,234 items so far' })); await sleep(300); return { ok: true, truncated: false }; },
    monitorFinish: async () => {
      await sleep(300);
      const I = (id_, type, target, label, extra = {}) => ({ id: id_, type, target, name: null, label, confidence: 'high', reason: 'Added while the installer ran', defaultChecked: true, ...extra });
      pending = { tempId: 't1', suggestedName: 'New App', hidden: 0, items: [
        I('m1', 'file', 'C:\\Program Files\\NewApp', 'Installed file or folder'), I('m2', 'registry', 'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\NewApp', 'Entry in the list of installed programs: New App'),
        I('m3', 'regvalue', 'HKCU\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Run', 'Starts with Windows: NewTray', { name: 'NewTray' }), I('m4', 'service', 'NewSvc', 'Service: NewSvc')] };
      return { ok: true, ...pending };
    },
    monitorSave: async (tempId, name, ids) => { window.__calls.push(['monitorSave', name, ids]); traces = [{ id: 'tr1', name, createdAt: new Date().toISOString(), programKey: null, counts: { files: 1, keys: ids.length, startup: 1, services: 1, tasks: 0 } }, ...traces]; return { ok: true, id: 'tr1' }; },
    monitorCancel: async () => ({ ok: true }),
    tracesList: async () => traces.map((t) => ({ ...t })),
    tracesRemove: async (id) => { traces = traces.filter((t) => t.id !== id); return true; },
    openFolder: async () => '',
    isAdmin: async () => false,
    relaunchAdmin: async () => ({ ok: true }),
    getSettings: async () => ({ ...settings }),
    setSettings: async (p) => { settings = { ...settings, ...p }; return { ...settings }; },
    getHistory: async () => history,
    addHistory: async (e) => { history = [{ ...e, date: new Date().toISOString() }, ...history]; return history; },
    exportCsv: async (text) => { window.__csv = text; return { ok: true, path: 'C:\\x.csv' }; },
    onIcon: (f) => { cb.icon.push(f); }, onSize: (f) => { cb.size.push(f); }, onTheme: (f) => { cb.theme.push(f); }, onDeepProgress: (f) => { cb.deep.push(f); }, onMonitorProgress: (f) => { cb.mon.push(f); },
  };
})();
