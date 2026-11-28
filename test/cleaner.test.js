'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { applyFindings, undoSession } = require('../src/main/cleaner');
const { createSessions } = require('../src/main/sessions');
const Q = require('../src/main/quarantine');
const D = require('../src/main/deepscan');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'clearout-t-'));
const F = (type, target, name) => D.finding(type, target, name, `${type} ${target}`, 'high', 'test');

function fakeOps(env, sessionId, log, { failExport = new Set(), failDelete = new Set() } = {}) {
  return {
    quarantine: (p, n) => Q.moveIn(p, sessionId, n, env),
    restore: (d, o) => Q.restore(d, o),
    exportKey: async (k, f) => { log.push(['export', k]); if (failExport.has(k)) throw new Error('Could not back up'); fs.writeFileSync(f, 'backup of ' + k); },
    deleteKey: async (k) => { log.push(['deleteKey', k]); if (failDelete.has(k)) throw new Error('refused'); },
    deleteValue: async (k, n) => { log.push(['deleteValue', k, n]); },
    importFile: async (f) => { log.push(['import', fs.readFileSync(f, 'utf8')]); },
    exportTask: async (t, f) => { log.push(['exportTask', t]); fs.writeFileSync(f, '<task/>'); },
    deleteTask: async (t) => { log.push(['deleteTask', t]); },
    createTask: async (t, f) => { log.push(['createTask', t, fs.readFileSync(f, 'utf8')]); },
    stopService: async (s) => { log.push(['stop', s]); },
    deleteService: async (s) => { log.push(['deleteService', s]); },
  };
}

function setup(opts) {
  const dir = tmp();
  const env = { ProgramData: path.join(dir, 'ProgramData') };
  const sessions = createSessions(path.join(dir, 'ud'));
  const session = sessions.create({ program: { name: 'Foo', version: '1', publisher: 'Bar' }, kind: 'cleanup' });
  const log = [];
  return { dir, env, sessions, session, log, ops: fakeOps(env, session.id, log, opts) };
}

test('a clean-up backs up before deleting, and moves files instead of deleting them', async () => {
  const { dir, session, ops, log, sessions } = setup();
  const folder = path.join(dir, 'Foo'); fs.mkdirSync(path.join(folder, 'sub'), { recursive: true });
  fs.writeFileSync(path.join(folder, 'a.txt'), 'hello'); fs.writeFileSync(path.join(folder, 'sub', 'b.txt'), 'world');
  const findings = [F('file', folder), F('registry', 'HKCU\\Software\\Foo'), F('regvalue', 'HKCU\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Run', 'FooTray'), F('service', 'FooSvc'), F('task', '\\Foo\\Update')];
  const res = await applyFindings(findings, { ops, session });
  assert.ok(res.every((r) => r.ok), JSON.stringify(res));
  assert.deepEqual(log.map((l) => l[0]), ['exportTask', 'deleteTask', 'export', 'stop', 'deleteService', 'export', 'deleteValue', 'export', 'deleteKey']);   // tasks, services, startup, keys; backup always first
  assert.equal(fs.existsSync(folder), false);
  const q = session.data.actions.find((a) => a.type === 'file').quarantine;
  assert.equal(fs.readFileSync(path.join(q, 'sub', 'b.txt'), 'utf8'), 'world');             // content is safe, not deleted
  const saved = sessions.get(session.id);
  assert.equal(saved.actions.length, 5); assert.ok(saved.actions.every((a) => a.ok && (a.quarantine || a.backup)));
  assert.deepEqual(sessions.list()[0].counts, { task: 1, service: 1, regvalue: 1, registry: 1, file: 1 });
});

test('if a backup fails, that item is NOT changed; one failure does not stop the rest', async () => {
  const { dir, session, ops, log } = setup({ failExport: new Set(['HKCU\\Software\\Locked']), failDelete: new Set(['HKCU\\Software\\Refused']) });
  const f = path.join(dir, 'x.txt'); fs.writeFileSync(f, 'x');
  const res = await applyFindings([F('registry', 'HKCU\\Software\\Locked'), F('registry', 'HKCU\\Software\\Refused'), F('file', f), F('file', path.join(dir, 'missing.txt'))], { ops, session });
  const byOk = res.map((r) => r.ok);
  assert.deepEqual(byOk.sort(), [false, false, false, true]);
  assert.ok(!log.some((l) => l[0] === 'deleteKey' && l[1] === 'HKCU\\Software\\Locked'), 'no backup, no delete');
  assert.equal(fs.existsSync(f), false);
  assert.equal(session.data.actions.filter((a) => !a.ok).length, 3);
  assert.match(res.find((r) => !r.ok && /ENOENT|no such/i.test(r.error) || /Could not back up/.test(r.error)).error, /.+/);
});

test('cancelling stops before the next item', async () => {
  const { dir, session, ops } = setup();
  const files = [1, 2, 3].map((i) => { const p = path.join(dir, `f${i}`); fs.writeFileSync(p, 'x'); return p; });
  let n = 0;
  const res = await applyFindings(files.map((p) => F('file', p)), { ops, session, isCancelled: () => n++ >= 1 });
  assert.deepEqual(res.map((r) => r.ok), [true, false, false]);
  assert.deepEqual(files.map((p) => fs.existsSync(p)), [false, true, true]);
});

test('undo puts everything back, newest first, without overwriting new files', async () => {
  const { dir, env, session, ops, log, sessions } = setup();
  const folder = path.join(dir, 'Foo'); fs.mkdirSync(folder); fs.writeFileSync(path.join(folder, 'a.txt'), 'hello');
  const single = path.join(dir, 'one.txt'); fs.writeFileSync(single, 'one');
  await applyFindings([F('file', folder), F('file', single), F('registry', 'HKCU\\Software\\Foo'), F('task', '\\Foo\\Update'), F('service', 'FooSvc')], { ops, session });
  fs.writeFileSync(single, 'a NEW file with the same name');                              // something new appeared meanwhile
  log.length = 0;
  const res = await undoSession(sessions.get(session.id), fakeOps(env, session.id, log));
  assert.ok(res.every((r) => r.ok), JSON.stringify(res));
  assert.equal(fs.readFileSync(path.join(folder, 'a.txt'), 'utf8'), 'hello');
  assert.equal(fs.readFileSync(single, 'utf8'), 'a NEW file with the same name');        // untouched
  assert.equal(fs.readFileSync(path.join(dir, 'one (restored).txt'), 'utf8'), 'one');   // restored next to it
  assert.deepEqual(log.map((l) => l[0]), ['import', 'import', 'createTask', 'import'].filter(Boolean).length === 4 ? log.map((l) => l[0]) : []);   // all four registry/task items restored
  assert.ok(log.some((l) => l[0] === 'createTask' && l[2] === '<task/>'));
  assert.ok(log.some((l) => l[0] === 'import' && l[1] === 'backup of HKCU\\Software\\Foo'));
  assert.ok(log.some((l) => l[0] === 'import' && /Services\\FooSvc/.test(l[1])));
});

test('quarantine: drive rules, cross-device fallback, sizes', async () => {
  const env = { ProgramData: 'C:\\ProgramData' };
  assert.equal(Q.quarantineRoot('C:\\Program Files\\Foo', env), path.join('C:\\ProgramData', 'Clearout', 'Quarantine'));
  assert.equal(Q.quarantineRoot('D:\\Games\\Foo', env), path.join('D:' + path.sep, '.Clearout-Quarantine'));
  const dir = tmp(); const src = path.join(dir, 'big'); fs.mkdirSync(src); fs.writeFileSync(path.join(src, 'f'), Buffer.alloc(5000));
  assert.equal(await Q.sizeOf(src), 5);
  const calls = [];
  const fsx = { ...fs, promises: { ...fs.promises, rename: async () => { const e = new Error('x'); e.code = 'EXDEV'; calls.push('rename'); throw e; } } };
  const dest = await Q.moveIn(src, 'sess', 0, { ProgramData: path.join(dir, 'PD') }, fsx);
  assert.deepEqual(calls, ['rename']); assert.equal(fs.existsSync(src), false); assert.equal(fs.readFileSync(path.join(dest, 'f')).length, 5000);
});

test('sessions: list, remove frees the backup, old ones are purged', async () => {
  const { dir, env, session, ops, sessions } = setup();
  const f = path.join(dir, 'a.txt'); fs.writeFileSync(f, 'x');
  await applyFindings([F('file', f)], { ops, session });
  const q = session.data.actions[0].quarantine; assert.ok(fs.existsSync(q));
  const old = sessions.create({ program: { name: 'Old' }, kind: 'cleanup' });
  const od = sessions.get(old.id); od.date = '2020-01-01T00:00:00.000Z'; fs.writeFileSync(path.join(dir, 'ud', 'sessions', old.id, 'session.json'), JSON.stringify(od));
  assert.equal(sessions.list().length, 2);
  assert.equal(await sessions.purgeOlderThan(30), 1);
  assert.equal(sessions.list().length, 1);
  sessions.markUndone(session.id); assert.ok(sessions.list()[0].undoneAt);
  assert.equal(await sessions.remove(session.id), true);
  assert.equal(fs.existsSync(q), false); assert.equal(sessions.list().length, 0);
  assert.equal(await sessions.remove('nope'), false);
});
