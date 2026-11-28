'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const S = require('../src/main/safety');

const G = '{AAAAAAAA-0000-1111-2222-333333333333}';

test('registry: product and vendor keys may be removed', () => {
  for (const k of ['HKCU\\Software\\Foo', 'HKCU\\Software\\Igor Pavlov\\7-Zip', 'HKLM\\SOFTWARE\\Foo', 'HKLM\\SOFTWARE\\WOW6432Node\\Foo\\Bar',
    'HKEY_CURRENT_USER\\Software\\Foo', 'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Foo',
    'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\App Paths\\foo.exe', `HKLM\\SOFTWARE\\Classes\\CLSID\\${G}`,
    `HKLM\\SOFTWARE\\Classes\\TypeLib\\${G}`, 'HKLM\\SYSTEM\\CurrentControlSet\\Services\\FooSvc']) assert.equal(S.isSafeRegistryKey(k), true, k);
});

test('registry: roots, Windows branches and system keys are never removed', () => {
  for (const k of ['HKLM', 'HKCU', 'HKCU\\Software', 'HKLM\\SOFTWARE', 'HKLM\\SOFTWARE\\WOW6432Node', 'HKLM\\SOFTWARE\\Microsoft', 'HKCU\\Software\\Microsoft\\Windows',
    'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Run', 'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
    'HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion', 'HKLM\\SOFTWARE\\Classes', 'HKLM\\SOFTWARE\\Classes\\CLSID', 'HKLM\\SOFTWARE\\Classes\\.txt',
    'HKLM\\SOFTWARE\\Classes\\CLSID\\notaguid', `HKCU\\Software\\Classes\\CLSID\\${G}`, 'HKLM\\SOFTWARE\\Policies\\Foo', 'HKLM\\SOFTWARE\\Intel', 'HKLM\\SOFTWARE\\NVIDIA Corporation\\x',
    'HKLM\\SYSTEM', 'HKLM\\SYSTEM\\CurrentControlSet', 'HKLM\\SYSTEM\\CurrentControlSet\\Services', 'HKLM\\SYSTEM\\CurrentControlSet\\Services\\Foo\\Parameters',
    'HKLM\\SYSTEM\\CurrentControlSet\\Services\\bad name!', 'HKLM\\SAM\\Foo', 'HKU\\.DEFAULT\\Software\\Foo', 'HKCU\\Software\\..\\Foo', 'HKCU\\Software\\\\Foo', '', null, undefined,
    'HKLM\\SOFTWARE\\Foo\0']) assert.equal(S.isSafeRegistryKey(k), false, JSON.stringify(k));
});

test('startup keys, tasks and services', () => {
  assert.equal(S.isSafeRunKey('HKCU\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Run'), true);
  assert.equal(S.isSafeRunKey('HKLM\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\RunOnce'), true);
  assert.equal(S.isSafeRunKey('HKCU\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Policies\\Explorer\\Run'), false);
  assert.equal(S.isSafeRunKey('HKLM\\SOFTWARE\\Foo'), false);
  assert.equal(S.isSafeTaskPath('\\Foo\\Updater'), true);
  assert.equal(S.isSafeTaskPath('\\Microsoft\\Windows\\Defrag\\ScheduledDefrag'), false);
  assert.equal(S.isSafeTaskPath('relative'), false);
  assert.equal(S.isSafeTaskPath('\\Foo\\..\\Bar'), false);
  assert.equal(S.isService('FooSvc'), true);
  assert.equal(S.isService('Foo Svc'), false);
  assert.equal(S.isService('..\\x'), false);
});
