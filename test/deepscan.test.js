'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const D = require('../src/main/deepscan');
const L = require('../src/main/leftovers');

const env = { ProgramFiles: 'C:\\Program Files', 'ProgramFiles(x86)': 'C:\\Program Files (x86)', ProgramData: 'C:\\ProgramData', LOCALAPPDATA: 'C:\\Users\\Bob\\AppData\\Local', APPDATA: 'C:\\Users\\Bob\\AppData\\Roaming', USERPROFILE: 'C:\\Users\\Bob', PUBLIC: 'C:\\Users\\Public', SystemRoot: 'C:\\Windows' };
const SM = 'C:\\ProgramData\\Microsoft\\Windows\\Start Menu\\Programs\\7-Zip';
const prog = { id: 'p1', name: '7-Zip 23.01 (x64)', publisher: 'Igor Pavlov', version: '23.01', installLocation: 'C:\\Program Files\\7-Zip',
  regKey: 'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\7-Zip', uninstallString: '"C:\\Program Files\\7-Zip\\Uninstall.exe"', iconPath: 'C:\\Program Files\\7-Zip\\7zFM.exe' };
const facts = {
  software: [{ key: 'HKCU\\Software\\7-Zip', subs: ['FM'] }, { key: 'HKCU\\Software\\Igor Pavlov', subs: ['7-Zip'] }, { key: 'HKCU\\Software\\Microsoft', subs: ['Windows'] }, { key: 'HKCU\\Software\\Other Vendor', subs: ['X'] }, { key: 'HKLM\\SOFTWARE\\Notes7ZipTools', subs: [] }],
  appPaths: [{ key: 'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\7zFM.exe', target: 'C:\\Program Files\\7-Zip\\7zFM.exe' }, { key: 'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\notepad.exe', target: 'C:\\Windows\\notepad.exe' }],
  run: [{ key: 'HKCU\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Run', name: '7zTray', data: '"C:\\Program Files\\7-Zip\\tray.exe" -x' }, { key: 'HKCU\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Run', name: 'Spotify', data: '"C:\\Users\\Bob\\AppData\\Roaming\\Spotify\\Spotify.exe"' }],
  services: [{ name: '7zSvc', display: '7-Zip Helper', path: '"C:\\Program Files\\7-Zip\\svc.exe" -k' }, { name: 'Winmgmt', display: 'Windows Management', path: 'C:\\Windows\\system32\\svchost.exe -k x' }, { name: 'OtherSvc', display: 'Other', path: 'C:\\Other\\o.exe' }],
  tasks: [{ name: '7-Zip Update', path: '\\7-Zip\\', exec: 'C:\\Program Files\\7-Zip\\u.exe' }, { name: 'ScheduledDefrag', path: '\\Microsoft\\Windows\\Defrag\\', exec: 'C:\\Windows\\system32\\defrag.exe' }],
  shortcuts: [{ path: SM + '\\7-Zip File Manager.lnk', target: 'C:\\Program Files\\7-Zip\\7zFM.exe' }, { path: 'C:\\Users\\Bob\\Desktop\\Notepad.lnk', target: 'C:\\Windows\\notepad.exe' }],
};
const there = new Set(['c:\\program files\\7-zip', 'c:\\users\\bob\\appdata\\roaming\\7-zip', 'c:\\users\\bob\\appdata\\roaming\\igor pavlov', 'c:\\users\\bob\\appdata\\roaming\\igor pavlov\\7-zip',
  SM.toLowerCase() + '\\7-zip file manager.lnk', 'c:\\users\\bob\\desktop\\notepad.lnk', 'c:\\windows\\notepad.exe']);
const fsx = { exists: async (p) => there.has(L.norm(p)), sizeKB: async () => 10, listDir: async (p) => (L.norm(p) === 'c:\\users\\bob\\appdata\\roaming\\igor pavlov' ? ['7-Zip'] : []) };
const run = (level, extra = {}) => D.scan(prog, { env, facts, level, fsx, others: [prog], ...extra });
const targets = (list) => list.map((f) => `${f.type}:${f.target}${f.name ? '|' + f.name : ''}`);

test('safe level: only findings backed by evidence, all pre-ticked', async () => {
  const out = await run('safe');
  const t = targets(out).map((x) => x.toLowerCase());
  for (const want of ['file:c:\\program files\\7-zip', 'registry:hklm\\software\\microsoft\\windows\\currentversion\\uninstall\\7-zip', 'registry:hklm\\software\\microsoft\\windows\\currentversion\\app paths\\7zfm.exe',
    'regvalue:hkcu\\software\\microsoft\\windows\\currentversion\\run|7ztray', 'service:7zsvc', 'task:\\7-zip\\7-zip update']) assert.ok(t.includes(want), want + '\n' + t.join('\n'));
  assert.ok(t.some((x) => x.endsWith('7-zip file manager.lnk')));
  assert.ok(out.every((f) => f.confidence === 'high' && f.defaultChecked));
  assert.ok(!t.some((x) => x.includes('hkcu\\software\\7-zip')), 'name-only matches wait for the moderate level');
  assert.ok(!t.some((x) => x.includes('roaming\\7-zip')));
});

test('moderate level adds name matches, but they are not ticked', async () => {
  const out = await run('moderate');
  const t = targets(out).map((x) => x.toLowerCase());
  assert.ok(t.includes('registry:hkcu\\software\\7-zip'));
  assert.ok(t.includes('registry:hkcu\\software\\igor pavlov\\7-zip'));
  assert.ok(t.includes('file:c:\\users\\bob\\appdata\\roaming\\7-zip'));
  const medium = out.filter((f) => f.confidence === 'medium');
  assert.ok(medium.length >= 3 && medium.every((f) => !f.defaultChecked));
  assert.ok(!out.some((f) => f.confidence === 'low'));
});

test('advanced level adds the riskiest guesses, clearly marked low', async () => {
  const refs = [{ key: 'HKLM\\SOFTWARE\\Classes\\CLSID\\{AAAAAAAA-0000-1111-2222-333333333333}\\InprocServer32', name: '(Default)', data: 'C:\\Program Files\\7-Zip\\7-zip.dll' },
    { key: 'HKLM\\SOFTWARE\\Classes\\CLSID\\{BBBBBBBB-0000-1111-2222-333333333333}\\InprocServer32', name: '(Default)', data: 'C:\\Windows\\system32\\other.dll' }];
  const out = await run('advanced', { refs });
  const low = out.filter((f) => f.confidence === 'low');
  const lt = targets(low).map((x) => x.toLowerCase());
  assert.ok(lt.includes('registry:hkcu\\software\\igor pavlov'), 'vendor key that only holds this program');
  assert.ok(lt.includes('registry:hklm\\software\\classes\\clsid\\{aaaaaaaa-0000-1111-2222-333333333333}'), 'registration normalised to the GUID key');
  assert.ok(!lt.some((x) => x.includes('bbbbbbbb')), 'registrations of other files are ignored');
  assert.ok(lt.includes('file:c:\\users\\bob\\appdata\\roaming\\igor pavlov'));
  assert.ok(low.every((f) => !f.defaultChecked));
});

test('Windows itself, other vendors and other programs are never offered', async () => {
  const out = await run('advanced');
  const t = targets(out).join('\n').toLowerCase();
  for (const bad of ['notepad', 'winmgmt', 'othersvc', 'scheduleddefrag', 'other vendor', 'spotify', 'c:\\windows']) assert.ok(!t.includes(bad), bad);
  assert.ok(!out.some((f) => f.type === 'registry' && /^HKCU\\Software\\Microsoft(\\Windows)?$/i.test(f.target)), 'Windows registry branches are never offered');
  const other = { id: 'p2', name: 'Plugin', installLocation: 'C:\\Program Files\\7-Zip\\Plugin' };
  const out2 = await run('safe', { others: [prog, other] });
  assert.ok(!targets(out2).join('\n').toLowerCase().includes('file:c:\\program files\\7-zip\n'), 'a folder that holds another program is left alone');
  assert.ok(out.every((f) => D.safeFinding(f, env)));
});

test('programs without an install location are found through their icon and uninstaller', async () => {
  const p = { id: 'x', name: 'Foo Bar 1.2.3', publisher: '', iconPath: 'C:\\Program Files\\Foo Bar\\bar.exe', uninstallString: '"C:\\Program Files\\Foo Bar\\unins000.exe" /x' };
  assert.deepEqual(D.installDirs(p, env), ['C:\\Program Files\\Foo Bar']);
  assert.deepEqual(D.installDirs({ ...p, iconPath: 'C:\\Windows\\Installer\\{1}\\i.exe', uninstallString: 'MsiExec.exe /X{1}' }, env), []);
  const f2 = { ...facts, services: [{ name: 'BarSvc', display: 'Bar', path: 'C:\\Program Files\\Foo Bar\\s.exe' }] };
  const out = await D.scan(p, { env, facts: f2, level: 'safe', fsx: { exists: async () => false, sizeKB: async () => 0, listDir: async () => [] }, others: [] });
  assert.deepEqual(targets(out), ['service:BarSvc']);
});

test('a recording of the install is trusted, but only for safe targets', async () => {
  const trace = { files: ['C:\\Program Files\\7-Zip', 'C:\\Windows\\System32\\evil.dll', 'C:\\Users\\Bob\\Documents\\mine.docx'], registryKeys: ['HKCU\\Software\\7-Zip', 'HKLM\\SOFTWARE\\Microsoft'],
    runValues: [{ key: 'HKCU\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Run', name: '7zTray' }, { key: 'HKCU\\Software\\Foo', name: 'x' }], services: ['7zSvc'], tasks: ['\\7-Zip\\Update', '\\Microsoft\\Windows\\Bad'] };
  const out = await D.scan({ ...prog, name: 'Brand New Name', installLocation: null, iconPath: null, uninstallString: null, regKey: null, publisher: '' }, { env, facts: {}, level: 'safe', fsx, others: [], trace });
  const t = targets(out).map((x) => x.toLowerCase());
  assert.ok(t.includes('registry:hkcu\\software\\7-zip') && t.includes('service:7zsvc') && t.includes('task:\\7-zip\\update'));
  assert.ok(t.includes('regvalue:hkcu\\software\\microsoft\\windows\\currentversion\\run|7ztray'));
  assert.ok(!t.join().includes('evil') && !t.join().includes('mine.docx') && !t.includes('registry:hklm\\software\\microsoft') && !t.join().includes('\\microsoft\\windows\\bad') && !t.join().includes('hkcu\\software\\foo|x'));
});

test('ids are stable and unique', async () => {
  const a = await run('advanced'), b = await run('advanced');
  assert.deepEqual(a.map((f) => f.id), b.map((f) => f.id));
  assert.equal(new Set(a.map((f) => f.id)).size, a.length);
  assert.equal(D.normalizeRefKey('HKLM\\SOFTWARE\\Classes\\CLSID\\{AAAAAAAA-0000-1111-2222-333333333333}\\InprocServer32'), 'HKLM\\SOFTWARE\\Classes\\CLSID\\{AAAAAAAA-0000-1111-2222-333333333333}');
});
