'use strict';
// A "session" is one clean-up: what was removed, where the backups are. This is what Undo reads.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

function createSessions(dir, fsx = fs) {
  const base = path.join(dir, 'sessions');
  const file = (id) => path.join(base, id, 'session.json');
  const readData = (id) => { try { return JSON.parse(fsx.readFileSync(file(id), 'utf8')); } catch { return null; } };
  const summary = (d) => ({
    id: d.id, date: d.date, kind: d.kind, program: d.program, restorePoint: d.restorePoint, undoneAt: d.undoneAt || null,
    counts: d.actions.reduce((c, a) => { if (a.ok) c[a.type] = (c[a.type] || 0) + 1; else c.failed = (c.failed || 0) + 1; return c; }, {}),
  });
  return {
    create({ program, kind }) {
      const id = `${new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)}-${crypto.randomBytes(3).toString('hex')}`;
      fsx.mkdirSync(path.join(base, id, 'backups'), { recursive: true });
      const data = { id, date: new Date().toISOString(), kind, program: { name: program.name, version: program.version || '', publisher: program.publisher || '' }, restorePoint: null, actions: [], undoneAt: null };
      let n = 0;
      const s = {
        id, data,
        backupPath: (ext) => path.join(base, id, 'backups', `${++n}${ext}`),
        add: (a) => data.actions.push(a),
        save: () => { const t = file(id) + '.tmp'; fsx.writeFileSync(t, JSON.stringify(data)); fsx.renameSync(t, file(id)); },
      };
      s.save();
      return s;
    },
    get: readData,
    list() {
      let ids = [];
      try { ids = fsx.readdirSync(base); } catch { /* none yet */ }
      return ids.map(readData).filter(Boolean).map(summary).sort((a, b) => b.date.localeCompare(a.date));
    },
    markUndone(id) { const d = readData(id); if (!d) return; d.undoneAt = new Date().toISOString(); fsx.writeFileSync(file(id), JSON.stringify(d)); },
    async remove(id) {                                                    // forget a session and free its backups
      const d = readData(id);
      if (!d) return false;
      for (const a of d.actions) if (a.quarantine) await fsx.promises.rm(a.quarantine, { recursive: true, force: true });
      await fsx.promises.rm(path.join(base, id), { recursive: true, force: true });
      return true;
    },
    async purgeOlderThan(days) {
      const limit = Date.now() - days * 86400000;
      let n = 0;
      for (const s of this.list()) if (new Date(s.date).getTime() < limit) { await this.remove(s.id); n += 1; }
      return n;
    },
  };
}

module.exports = { createSessions };
