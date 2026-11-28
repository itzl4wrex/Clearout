'use strict';
// The real Windows commands behind the cleaner. Arguments are always passed as lists (no shell).
const fs = require('fs');
const Q = require('./quarantine');
const { psq } = require('./programs');

function makeOps({ runExe, runPs, env, sessionId, fsx = fs }) {
  const must = async (file, args, msg) => {
    const r = await runExe(file, args);
    if (r.code !== 0) throw new Error(msg + (r.stderr ? ` (${String(r.stderr).trim().slice(0, 120)})` : ''));
    return r;
  };
  return {
    quarantine: (p, n) => Q.moveIn(p, sessionId, n, env, fsx),
    restore: (dest, orig) => Q.restore(dest, orig, fsx),
    exportKey: (key, file) => must('reg.exe', ['export', key, file, '/y'], 'Could not back up the registry key first, so it was left alone'),
    deleteKey: (key) => must('reg.exe', ['delete', key, '/f'], 'Windows refused to remove the registry key (try administrator mode)'),
    deleteValue: (key, name) => must('reg.exe', ['delete', key, '/v', name, '/f'], 'Windows refused to remove the startup entry (try administrator mode)'),
    importFile: (file) => must('reg.exe', ['import', file], 'Could not restore the registry backup'),
    exportTask: async (task, file) => {
      const r = await must('schtasks.exe', ['/Query', '/TN', task, '/XML'], 'Could not back up the scheduled task first, so it was left alone');
      await fsx.promises.writeFile(file, Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(r.stdout, 'utf16le')]));
    },
    deleteTask: (task) => must('schtasks.exe', ['/Delete', '/TN', task, '/F'], 'Windows refused to remove the scheduled task (try administrator mode)'),
    createTask: (task, file) => must('schtasks.exe', ['/Create', '/TN', task, '/XML', file, '/F'], 'Could not restore the scheduled task'),
    stopService: (name) => runExe('sc.exe', ['stop', name]),
    deleteService: (name) => must('sc.exe', ['delete', name], 'Windows refused to remove the service (try administrator mode)'),
    stopProcessesIn: async (dirs) => {
      const list = dirs.map((d) => `'${psq(d)}\\*'`).join(',');
      const out = await runPs(`$n=0; Get-Process | Where-Object { $p=$_.Path; $p -and ((@(${list}) | Where-Object { $p -like $_ }).Count -gt 0) } | ForEach-Object { try { Stop-Process -Id $_.Id -Force -ErrorAction Stop; $n++ } catch {} }; $n`).catch(() => '0');
      return Number(String(out).trim()) || 0;
    },
  };
}

async function createRestorePoint(runPs, label) {
  try {
    await runPs(`Checkpoint-Computer -Description '${psq(label).slice(0, 100)}' -RestorePointType MODIFY_SETTINGS -ErrorAction Stop`, { timeout: 240000 });
    return { ok: true, message: 'Restore point created.' };
  } catch (e) {
    const m = String(e.message || '');
    if (/past 1440 minutes|within the past/i.test(m)) return { ok: false, message: 'Windows made a restore point recently, so no new one was created. Clearout\'s own backups still protect this clean-up.' };
    if (/disabled|turned off|not enabled/i.test(m)) return { ok: false, message: 'System Protection is off, so no restore point was created. Clearout\'s own backups still protect this clean-up.' };
    return { ok: false, message: 'Could not create a restore point. Clearout\'s own backups still protect this clean-up.' };
  }
}

module.exports = { makeOps, createRestorePoint };
