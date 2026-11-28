'use strict';
// Rules for what the cleaner may touch in the registry, services and scheduled tasks.
const PROTECTED = new Set(['microsoft', 'windows', 'classes', 'policies', 'clients', 'odbc', 'registeredapplications',
  'wow6432node', 'intel', 'nvidia corporation', 'amd', 'realtek', 'synaptics', 'dolby', 'qualcomm', 'khronos', 'javasoft']);
const GUID = /^\{[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\}$/i;

function parseKey(key) {
  const m = /^(HKEY_LOCAL_MACHINE|HKLM|HKEY_CURRENT_USER|HKCU)\\(.+)$/i.exec(String(key || '').replace(/\\+$/, ''));
  if (!m || m[2].includes('\0')) return null;
  const hive = /LOCAL|HKLM/i.test(m[1]) ? 'HKLM' : 'HKCU';
  const parts = m[2].split('\\');
  if (parts.some((p) => !p || p === '.' || p === '..')) return null;
  return { hive, parts, lower: parts.map((p) => p.toLowerCase()) };
}

const isService = (n) => /^[A-Za-z0-9_.\-]{1,80}$/.test(String(n || ''));

function microsoftAllowed(rest) {
  const [a, b, c, d] = rest;
  return rest.length === 5 && a === 'microsoft' && b === 'windows' && c === 'currentversion' && (d === 'uninstall' || d === 'app paths');
}

function classesAllowed(rest) {                                    // classes\CLSID\{guid} and friends, never the whole branch
  return rest[0] === 'classes' && ['clsid', 'typelib', 'appid', 'interface'].includes(rest[1]) && rest.length >= 3 && GUID.test(rest[2]);
}

/** May this registry key be removed (after being backed up)? */
function isSafeRegistryKey(key) {
  const p = parseKey(key);
  if (!p) return false;
  const [root, ...tail] = p.lower;
  if (p.hive === 'HKLM' && root === 'system') {                    // only one service's own key
    return tail.length === 3 && tail[0] === 'currentcontrolset' && tail[1] === 'services' && isService(p.parts[3]);
  }
  if (root !== 'software') return false;
  let rest = tail;
  if (p.hive === 'HKLM' && rest[0] === 'wow6432node') rest = rest.slice(1);
  if (!rest.length) return false;
  if (rest[0] === 'classes') return p.hive === 'HKLM' && classesAllowed(rest);
  if (PROTECTED.has(rest[0])) return microsoftAllowed(rest);
  return true;                                                      // HKCU\Software\<vendor or product>...
}

const RUN_KEYS = /^(HKLM|HKCU)\\SOFTWARE\\(WOW6432Node\\)?Microsoft\\Windows\\CurrentVersion\\(Run|RunOnce)$/i;
function isSafeRunKey(key) { return RUN_KEYS.test(String(key || '').replace(/^HKEY_LOCAL_MACHINE/i, 'HKLM').replace(/^HKEY_CURRENT_USER/i, 'HKCU')); }

/** Scheduled tasks Windows itself relies on are never touched. */
function isSafeTaskPath(taskPath) {
  const t = String(taskPath || '');
  return t.startsWith('\\') && !/^\\Microsoft\\/i.test(t) && !t.includes('..') && t.length < 260 && !/[\u0000-\u001f"]/.test(t);
}

module.exports = { isSafeRegistryKey, isSafeRunKey, isSafeTaskPath, isService, parseKey, PROTECTED, GUID };
