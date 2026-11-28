'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const M = require('../src/main/monitor');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'clearout-m-'));
const write = (p, c = 'x') => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, c); };

test('file snapshot: a new program folder is reported once, noise is ignored', async () => {
  const root = tmp();
  const env = { ProgramFiles: path.join(root, 'PF'), LOCALAPPDATA: path.join(root, 'Local'), APPDATA: path.join(root, 'Roaming'), ProgramData: path.join(root, 'PD') };
  write(path.join(env.ProgramFiles, 'Existing', 'old.txt'));
  write(path.join(env.LOCALAPPDATA, 'Temp', 'old.tmp'));
  write(path.join(env.LOCALAPPDATA, 'Microsoft', 'Windows', 'old'));          // exists on every real PC
  const before = { files: (await M.snapshotFiles(env)).files };
  write(path.join(env.ProgramFiles, 'NewApp', 'bin', 'app.exe')); write(path.join(env.ProgramFiles, 'NewApp', 'readme.txt'));
  write(path.join(env.ProgramFiles, 'Existing', 'added.txt'));
  write(path.join(env.LOCALAPPDATA, 'Temp', 'installer.tmp')); write(path.join(env.LOCALAPPDATA, 'Microsoft', 'Windows', 'INetCache', 'x'));
  write(path.join(env.APPDATA, 'NewApp', 'settings.json'));
  const after = { files: (await M.snapshotFiles(env)).files };
  const d = M.diffSnapshots({ ...before, reg: emptyReg() }, { ...after, reg: emptyReg() });
  const rel = d.files.map((f) => path.relative(root, f).replace(/\\/g, '/')).sort();
  assert.deepEqual(rel, ['PF/Existing/added.txt', 'PF/NewApp', 'Roaming/NewApp']);
  const small = await M.snapshotFiles(env, fs, { cap: 3 });
  assert.equal(small.truncated, true);
  await assert.rejects(M.snapshotFiles(env, fs, { isCancelled: () => true }), /Cancelled/);
});

function emptyReg() { return M.parseRegSnapshot('{}'); }

test('registry snapshot: new keys, uninstall entry, startup entry, services and tasks', () => {
  const mk = (extra) => M.parseRegSnapshot(JSON.stringify({ software: ['HKCU\\Software\\Old'], uninstall: [], run: [], services: ['Spooler'], tasks: ['\\Old\\Task'], ...extra }));
  const before = { files: new Map(), reg: mk({}) };
  const after = { files: new Map(), reg: mk({
    software: ['HKCU\\Software\\Old', 'HKCU\\Software\\NewApp', 'HKCU\\Software\\NewApp\\Settings', 'HKLM\\SOFTWARE\\Vendor', 'HKLM\\SOFTWARE\\Vendor\\NewApp', 'HKLM\\SOFTWARE\\Microsoft\\Fresh'],
    uninstall: [{ key: 'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\NewApp', name: 'New App 2.0' }],
    run: [{ key: 'HKCU\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Run', name: 'NewTray', data: 'C:\\x.exe' }],
    services: ['Spooler', 'NewSvc'], tasks: ['\\Old\\Task', '\\NewApp\\Update', '\\Microsoft\\Windows\\Noise'] }) };
  const d = M.diffSnapshots(before, after);
  assert.deepEqual(d.registryKeys.sort(), ['HKCU\\Software\\NewApp', 'HKLM\\SOFTWARE\\Vendor']);     // sub-keys folded into their parent, Microsoft branch ignored
  assert.deepEqual(d.uninstall.map((u) => u.name), ['New App 2.0']);
  assert.deepEqual(d.runValues.map((r) => r.name), ['NewTray']);
  assert.deepEqual(d.services, ['NewSvc']); assert.deepEqual(d.tasks, ['\\NewApp\\Update']);
});

test('recording to findings to trace to storage and lookup', () => {
  const env = { ProgramFiles: 'C:\\Program Files', ProgramData: 'C:\\ProgramData', LOCALAPPDATA: 'C:\\Users\\Bob\\AppData\\Local', APPDATA: 'C:\\Users\\Bob\\AppData\\Roaming', USERPROFILE: 'C:\\Users\\Bob', SystemRoot: 'C:\\Windows' };
  const d = { files: ['C:\\Program Files\\NewApp', 'C:\\Windows\\System32\\drop.dll', 'C:\\Users\\Bob\\AppData\\Roaming\\NewApp'], registryKeys: ['HKCU\\Software\\NewApp'],
    uninstall: [{ key: 'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\NewApp', name: 'New App 2.0' }],
    runValues: [{ key: 'HKCU\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Run', name: 'NewTray', data: 'x' }], services: ['NewSvc'], tasks: ['\\NewApp\\Update'] };
  const items = M.diffToFindings(d, env);
  assert.ok(!items.some((f) => /drop\.dll/.test(f.target)), 'files in Windows are never offered');
  assert.equal(items.length, 7);
  assert.ok(items.every((f) => f.confidence === 'high' && f.defaultChecked));
  const chosen = items.filter((f) => !/Roaming/.test(f.target));                                      // the user unticked one
  const trace = M.buildTrace('New App 2.0', d, chosen);
  assert.equal(trace.programKey, 'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\NewApp');
  assert.deepEqual([trace.files.length, trace.registryKeys.length, trace.runValues.length, trace.services.length, trace.tasks.length], [1, 2, 1, 1, 1]);
  const traces = M.createTraces(tmp());
  traces.save(trace);
  assert.equal(traces.list()[0].counts.files, 1);
  assert.ok(traces.findFor({ name: 'whatever', regKey: 'hklm\\software\\microsoft\\windows\\currentversion\\uninstall\\newapp' }));   // by uninstall key, any case
  assert.ok(traces.findFor({ name: 'new app 2.0', regKey: null }));                                       // or by name
  assert.equal(traces.findFor({ name: 'Different', regKey: 'HKLM\\x' }), null);
  assert.equal(traces.remove(trace.id), true); assert.equal(traces.list().length, 0);
});
