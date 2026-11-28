'use strict';
// Carries out a clean-up and undoes it. Every change is backed up first; nothing here talks to Windows directly.
const ORDER = { task: 1, service: 2, regvalue: 3, registry: 4, file: 5 };

async function applyFindings(findings, { ops, session, isCancelled, onProgress }) {
  const list = [...findings].sort((a, b) => ORDER[a.type] - ORDER[b.type]);
  const results = [];
  for (let i = 0; i < list.length; i++) {
    const f = list[i];
    if (isCancelled && isCancelled()) { results.push({ id: f.id, ok: false, error: 'Cancelled' }); continue; }
    if (onProgress) onProgress({ done: i, total: list.length, label: f.label });
    const action = { type: f.type, target: f.target, name: f.name, label: f.label, ok: false };
    try {
      if (f.type === 'file') {
        action.quarantine = await ops.quarantine(f.target, session.data.actions.length);
      } else if (f.type === 'registry') {
        action.backup = session.backupPath('.reg');
        await ops.exportKey(f.target, action.backup);
        await ops.deleteKey(f.target);
      } else if (f.type === 'regvalue') {
        action.backup = session.backupPath('.reg');
        await ops.exportKey(f.target, action.backup);
        await ops.deleteValue(f.target, f.name);
      } else if (f.type === 'service') {
        action.backup = session.backupPath('.reg');
        await ops.exportKey(`HKLM\\SYSTEM\\CurrentControlSet\\Services\\${f.target}`, action.backup);
        await ops.stopService(f.target);
        await ops.deleteService(f.target);
      } else if (f.type === 'task') {
        action.backup = session.backupPath('.xml');
        await ops.exportTask(f.target, action.backup);
        await ops.deleteTask(f.target);
      } else {
        throw new Error('Unknown item type');
      }
      action.ok = true;
      results.push({ id: f.id, ok: true });
    } catch (e) {
      action.error = e.message;
      results.push({ id: f.id, ok: false, error: friendly(e) });
    }
    session.add(action);
    session.save();
  }
  return results;
}

function friendly(e) {
  if (e && (e.code === 'EPERM' || e.code === 'EACCES')) return 'Access denied. Try "Restart as administrator".';
  if (e && (e.code === 'EBUSY' || e.code === 'ENOTEMPTY')) return 'In use by a running program. Close it and try again.';
  return (e && e.message) || String(e);
}

async function undoSession(data, ops) {
  const results = [];
  for (const a of [...data.actions].reverse()) {
    if (!a.ok) continue;
    try {
      if (a.type === 'file') await ops.restore(a.quarantine, a.target);
      else if (a.type === 'task') await ops.createTask(a.target, a.backup);
      else await ops.importFile(a.backup);
      results.push({ target: a.target, type: a.type, ok: true });
    } catch (e) { results.push({ target: a.target, type: a.type, ok: false, error: friendly(e) }); }
  }
  return results;
}

module.exports = { applyFindings, undoSession, friendly };
