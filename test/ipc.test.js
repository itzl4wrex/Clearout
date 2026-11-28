'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { register } = require('../src/main/ipc');
const { createSessions } = require('../src/main/sessions');
const M = require('../src/main/monitor');
const Q = require('../src/main/quarantine');
const { parseFacts } = require('../src/main/registry');

const UN = 'Microsoft.PowerShell.Core\\Registry::HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\';
const REG = JSON.stringify([
  { PSPath: UN + 'Foo', PSChildName: 'Foo', DisplayName: 'Foo', DisplayVersion: '1.0', Publisher: 'Acme', UninstallString: '"C:\\Program Files\\Foo\\unins.exe"', DisplayIcon: 'C:\\Program Files\\Foo\\foo.exe', InstallLocation: 'C:\\Program Files\\Foo' },
  { PSPath: UN + '{AC76BA86-7AD7-1033-7B44-AC0F074E4100}', PSChildName: '{AC76BA86-7AD7-1033-7B44-AC0F074E4100}', DisplayName: 'Reader', WindowsInstaller: 1, UninstallString: 'MsiExec.exe /I{AC76BA86-7AD7-1033-7B44-AC0F074E4100}' },
]);
const STORE = JSON.stringify([{ Name: 'Clipchamp.Clipchamp', PackageFullName: 'Clipchamp.Clipchamp_2.9_neutral__x', Publisher: 'CN=Microsoft', Version: '2.9', InstallLocation: 'C:\\x' }]);
const env = { ProgramFiles: 'C:\\Program Files', ProgramData: 'C:\\ProgramData', LOCALAPPDATA: 'C:\\Users\\Bob\\AppData\\Local', APPDATA: 'C:\\Users\\Bob\\AppData\\Roaming', USERPROFILE: 'C:\\Users\\Bob', SystemRoot: 'C:\\Windows' };
const FOO = 'reg:HKLM:SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Foo';
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'clearout-i-'));

function setup(over = {}) {
  const handlers = {}, sent = [], calls = { runFile: [], ops: [], restorePoint: [], stopped: [] };
  const dir = tmp();
  const settings = { theme: 'system', scanLevel: 'moderate', restorePoint: true, quarantineDays: 30, ...(over.settings || {}) };
  const there = new Set(['c:\\program files\\foo', 'c:\\users\\bob\\appdata\\roaming\\foo']);
  const win = { isDestroyed: () => false, webContents: { send: (c, d) => sent.push([c, d]) }, setTitleBarOverlay() {} };
  const sessions = createSessions(path.join(dir, 'ud')), traces = M.createTraces(path.join(dir, 'ud'));
  const state = { snap: 0 };
  const deps = {
    ipcMain: { handle: (ch, fn) => { handlers[ch] = (...a) => fn({}, ...a); } },
    app: { getFileIcon: async () => ({ isEmpty: () => true }), getPath: () => 'C:\\ud', quit() {} },
    shell: { openPath: async () => '' }, dialog: { showSaveDialog: async () => ({ canceled: false, filePath: 'C:\\out.csv' }) },
    nativeTheme: { themeSource: 'system', shouldUseDarkColors: false, on() {} },
    runPs: async (s) => { if (/Uninstall\\\*/.test(s)) return REG; if (/Get-AppxPackage \| Where-Object \{ -not/.test(s)) return STORE; if (/Test-Path/.test(s)) return over.stillInstalled ? 'True' : 'False'; if (/IsInRole/.test(s)) return 'False'; return ''; },
    runExe: async () => ({ code: 0, stdout: '', stderr: '' }),
    runFile: async (f, a, o) => { calls.runFile.push([f, a, o]); return { code: over.code || 0 }; },
    fsx: { exists: async (p) => there.has(p.toLowerCase()), sizeKB: async () => 42, listDir: async () => [], writeFile: async (p, d) => { calls.written = [p, d]; } },
    env, getWindow: () => win,
    store: { getSettings: () => settings, setSettings: (p) => Object.assign(settings, p), getHistory: () => [], addHistory: () => [] },
    sessions, traces,
    makeOps: (sid) => ({
      quarantine: async (p, n) => { calls.ops.push(['quarantine', p]); return path.join(dir, 'q', sid, `${n}`); },
      exportKey: async (k, f) => { calls.ops.push(['export', k]); fs.writeFileSync(f, k); }, deleteKey: async (k) => { calls.ops.push(['deleteKey', k]); },
      deleteValue: async () => {}, exportTask: async () => {}, deleteTask: async () => {}, stopService: async () => {}, deleteService: async () => {},
      restore: async (d, o) => { calls.ops.push(['restore', o]); }, importFile: async (f) => { calls.ops.push(['import', fs.readFileSync(f, 'utf8')]); }, createTask: async () => {},
      stopProcessesIn: async (d) => { calls.stopped.push(d); return 2; },
    }),
    restorePoint: async (l) => { calls.restorePoint.push(l); return { ok: true, message: 'Restore point created.' }; },
    collectFacts: async () => parseFacts(JSON.stringify({ run: [{ key: 'HKCU\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Run', name: 'FooTray', data: '"C:\\Program Files\\Foo\\tray.exe"' }] })),
    searchRefs: async () => [],
    snapshot: async () => { state.snap += 1; return state.snap === 1 ? { files: new Map(), reg: M.parseRegSnapshot('{}') } : { files: new Map([['c:\\program files\\newapp', 'C:\\Program Files\\NewApp']]), reg: M.parseRegSnapshot(JSON.stringify({ uninstall: [{ key: 'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\NewApp', name: 'New App' }] })) }; },
    sizeOf: async () => 5,
  };
  register(deps);
  return { h: handlers, sent, calls, deps, settings, sessions, traces, dir };
}

test('listing: registry + store apps', async () => {
  const { h } = setup();
  const list = await h['programs:list']();
  assert.deepEqual(list.map((p) => p.name).sort(), ['Clipchamp', 'Foo', 'Reader']);
  assert.equal(list[0].hasTrace, false);
});

test('uninstall: right command, success judged by the program disappearing', async () => {
  let t = setup(); await t.h['programs:list']();
  assert.deepEqual(await t.h['programs:uninstall'](FOO, false), { ok: true, stillInstalled: false, code: 0, message: '' });
  assert.equal(t.calls.runFile[0][0], 'cmd.exe');
  t = setup({ code: 1603, stillInstalled: true }); await t.h['programs:list']();
  assert.match((await t.h['programs:uninstall'](FOO, false)).message, /1603/);
  assert.equal((await t.h['programs:uninstall']('nope', false)).ok, false);
});

test('deep scan, apply, undo: the whole life of a clean-up', async () => {
  const t = setup(); await t.h['programs:list']();
  const scan = await t.h['deep:scan'](FOO, 'moderate');
  assert.equal(scan.ok, true);
  const by = (type) => scan.findings.filter((f) => f.type === type);
  assert.ok(by('file').some((f) => /Program Files\\Foo$/i.test(f.target) && f.defaultChecked));
  assert.ok(by('regvalue').some((f) => f.name === 'FooTray'));
  assert.ok(by('registry').some((f) => /Uninstall\\Foo$/.test(f.target)));
  assert.ok(t.sent.some(([c]) => c === 'deep:progress'));

  const ids = scan.findings.filter((f) => f.defaultChecked).map((f) => f.id);
  const r = await t.h['deep:apply'](scan.scanId, [...ids, 'forged-id-from-the-window']);
  assert.equal(r.ok, true); assert.ok(r.results.every((x) => x.ok)); assert.equal(r.results.length, ids.length);
  assert.deepEqual(t.calls.restorePoint, ['Clearout: Foo']);                                 // registry items were involved
  assert.ok(t.calls.ops.some((o) => o[0] === 'quarantine' && /Program Files\\Foo$/i.test(o[1])));
  assert.equal(t.calls.stopped.length, 0);
  assert.equal((await t.h['deep:apply'](scan.scanId, ids)).ok, false);                        // a scan can only be applied once

  const list = await t.h['sessions:list']();
  assert.equal(list.length, 1); assert.equal(list[0].program.name, 'Foo'); assert.ok(list[0].counts.file >= 1);
  const undo = await t.h['sessions:undo'](r.sessionId);
  assert.equal(undo.failed, 0); assert.ok(undo.restored >= 3);
  assert.ok(t.calls.ops.some((o) => o[0] === 'restore' && /Program Files\\Foo$/i.test(o[1])));
  assert.equal((await t.h['sessions:undo'](r.sessionId)).ok, false);                          // already undone
  assert.equal((await t.h['quarantine:info']()).sessions, 1);
  assert.equal(await t.h['sessions:remove'](r.sessionId), true); assert.equal((await t.h['sessions:list']()).length, 0);
});

test('file-only clean-ups need no restore point; force mode closes running programs; settings are respected', async () => {
  let t = setup(); await t.h['programs:list']();
  let scan = await t.h['deep:scan'](FOO, 'safe');
  await t.h['deep:apply'](scan.scanId, scan.findings.filter((f) => f.type === 'file').map((f) => f.id));
  assert.equal(t.calls.restorePoint.length, 0);

  t = setup({ settings: { restorePoint: false } }); await t.h['programs:list']();
  scan = await t.h['deep:scan'](FOO, 'safe');
  const f = await t.h['deep:apply'](scan.scanId, scan.findings.map((x) => x.id), { force: true });
  assert.equal(t.calls.restorePoint.length, 0); assert.equal(f.stopped, 2); assert.equal(t.calls.stopped[0][0], 'C:\\Program Files\\Foo');
  assert.equal((await t.h['sessions:list']())[0].kind, 'force');
  assert.equal((await t.h['deep:apply']('missing', ['x'])).ok, false);
  assert.equal((await t.h['deep:scan']('nope', 'safe')).ok, false);
  assert.equal((await t.h['deep:scan'](FOO, 'bogus-level')).level, 'moderate');             // falls back to the saved level
});

test('install monitor: record, install, compare, save, and the trace is used later', async () => {
  const t = setup();
  assert.equal((await t.h['monitor:finish']()).ok, false);                                    // nothing recorded yet
  assert.equal((await t.h['monitor:start']()).ok, true);
  assert.equal((await t.h['monitor:start']()).ok, false);                                     // only one at a time
  const fin = await t.h['monitor:finish']();
  assert.equal(fin.ok, true); assert.equal(fin.suggestedName, 'New App'); assert.equal(fin.items.length, 2);
  assert.equal((await t.h['monitor:save']('wrong-id', 'x', fin.items.map((i) => i.id))).ok, false);
  const saved = await t.h['monitor:save'](fin.tempId, 'New App', fin.items.map((i) => i.id));
  assert.equal(saved.ok, true);
  const list = await t.h['traces:list'](); assert.equal(list.length, 1); assert.equal(list[0].name, 'New App');
  assert.equal((await t.h['monitor:status']()).state, 'idle');
  await t.h['monitor:start'](); await t.h['monitor:cancel']();
  assert.equal(await t.h['traces:remove'](list[0].id), true);
});

test('settings, admin check, CSV export', async () => {
  const t = setup();
  assert.equal((await t.h['settings:set']({ theme: 'dark' })).theme, 'dark'); assert.equal(t.deps.nativeTheme.themeSource, 'dark');
  assert.equal(await t.h['system:isAdmin'](), false);
  assert.deepEqual(await t.h['export:csv']('a,b'), { ok: true, path: 'C:\\out.csv' });
  assert.deepEqual(t.calls.written, ['C:\\out.csv', '\ufeffa,b']);
});
