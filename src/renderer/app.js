import { formatSize, formatDate, ago, filterPrograms, sortPrograms, totalKB, toCsv, initials, hueFor, countFilters, describeCounts, FILTERS } from './logic.js';
import { icon, iconSvg } from './icons.js';

const api = window.api;
const $ = (s, r = document) => r.querySelector(s);

/** Build DOM safely: all text goes in as text nodes, never as HTML. */
function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k === 'checked' || k === 'value' || k === 'disabled' || k === 'hidden') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid == null || kid === false) continue;
    el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  }
  return el;
}

// replaceChildren() would print "null" for a missing optional piece: skip empty values instead
const nativeReplace = Element.prototype.replaceChildren;
Element.prototype.replaceChildren = function replaceChildren(...kids) {
  return nativeReplace.apply(this, kids.flat(Infinity).filter((k) => k != null && k !== false));
};

if (!api) {
  document.body.textContent = 'Clearout must be opened from its desktop app.';
  throw new Error('window.api is missing');
}

const ACCENTS = ['#7c5cff', '#3b82f6', '#14b8a6', '#f59e0b', '#ef4444', '#ec4899'];
const state = {
  programs: [], icons: new Map(), filter: 'all', view: 'programs', query: '', sort: { key: 'name', dir: 1 },
  selected: new Set(), detailId: null, settings: { theme: 'system', accent: '#7c5cff', silent: false, adminBannerDismissed: false },
  history: [], loading: true, error: null, isAdmin: true,
  sessions: [], qinfo: { sessions: 0, sizeKB: 0 }, traces: [],
  monitor: { phase: 'idle', result: null, list: null, nameInput: null },
};
let progressSink = null;
const LEVEL_HELP = { safe: 'Only what is certainly this program’s', moderate: 'Also things with the same name', advanced: 'Also riskier guesses, including a registry search' };
const CONF_LABEL = { high: 'Sure', medium: 'Likely', low: 'Guess' };
const CONF_CLASS = { high: 'ok', medium: 'warn', low: 'fail' };

document.querySelectorAll('[data-icon]').forEach((el) => { el.innerHTML = iconSvg(el.dataset.icon); });

// ---------------------------------------------------------------- theme
function applyTheme() {
  const t = state.settings.theme;
  const dark = t === 'dark' || (t === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  document.documentElement.style.setProperty('--accent', state.settings.accent);
}
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applyTheme);
if (api.onTheme) api.onTheme(applyTheme);

async function saveSettings(partial) {
  state.settings = await api.setSettings(partial);
  applyTheme();
  renderAll();
}

// ---------------------------------------------------------------- helpers
let renderQueued = false;
function scheduleRender() {
  if (renderQueued) return;
  renderQueued = true;
  requestAnimationFrame(() => { renderQueued = false; renderList(); renderDetail(); renderActionBar(); renderNav(); });
}

function toast(msg, bad = false) {
  const t = h('div', { class: 'toast' + (bad ? ' bad' : '') }, msg);
  $('#toasts').append(t);
  setTimeout(() => t.remove(), 4200);
}

function avatar(p, big = false) {
  const url = state.icons.get(p.id);
  if (url) return h('div', { class: 'avatar' + (big ? ' big' : '') }, h('img', { src: url, alt: '' }));
  const a = h('div', { class: 'avatar' + (big ? ' big' : '') }, initials(p.name));
  a.style.background = `hsl(${hueFor(p.name)} 52% 52%)`;
  return a;
}

const visible = () => sortPrograms(filterPrograms(state.programs, { query: state.query, filter: state.filter }), state.sort.key, state.sort.dir);
const byId = (id) => state.programs.find((p) => p.id === id);

// ---------------------------------------------------------------- modals
const modalStack = [];
function openModal({ title, body, footer = [], dismissible = true, onClose }) {
  const scrim = h('div', { class: 'scrim', onmousedown: (e) => { if (e.target === scrim && dismissible) close(); } });
  const bodyEl = h('div', { class: 'body' }, body);
  const footEl = h('footer', {}, footer);
  const titleEl = h('h2', {}, title);
  const modal = h('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
    h('header', {}, titleEl, dismissible ? h('button', { class: 'btn ghost icon-btn', type: 'button', 'aria-label': 'Close', onclick: () => close() }, icon('x')) : null),
    bodyEl, footEl);
  scrim.append(modal);
  $('#modals').append(scrim);
  const handle = { el: modal, bodyEl, footEl, dismissible, close, setTitle: (t) => { titleEl.textContent = t; }, setFooter: (f) => footEl.replaceChildren(...[f].flat()) };
  function close(result) {
    if (!scrim.isConnected) return;
    scrim.remove();
    const i = modalStack.indexOf(handle);
    if (i >= 0) modalStack.splice(i, 1);
    if (onClose) onClose(result);
  }
  modalStack.push(handle);
  return handle;
}

function confirmModal({ title, body, confirmText = 'Continue', danger = false }) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => { if (done) return; done = true; m.close(); resolve(v); };
    const m = openModal({
      title, body, onClose: () => finish(false),
      footer: [h('button', { class: 'btn', type: 'button', onclick: () => finish(false) }, 'Cancel'),
        h('button', { class: 'btn ' + (danger ? 'danger' : 'primary'), type: 'button', onclick: () => finish(true) }, confirmText)],
    });
  });
}

// ---------------------------------------------------------------- sidebar + header
function renderNav() {
  const counts = countFilters(state.programs);
  const nav = $('#nav');
  const icons = { all: 'box', large: 'weight', recent: 'clock', store: 'store' };
  const go = async (view) => {
    state.view = view; state.detailId = null;
    if (view === 'history') state.history = await api.getHistory();
    if (view === 'recovery') { state.sessions = await api.sessionsList(); state.qinfo = await api.quarantineInfo(); }
    if (view === 'monitor') state.traces = await api.tracesList();
    renderAll();
  };
  const link = (view, iconName, label) => h('button', { class: 'nav-item' + (state.view === view ? ' active' : ''), type: 'button', onclick: () => go(view) }, icon(iconName), h('span', {}, label));
  nav.replaceChildren(
    ...FILTERS.map((f) => h('button', {
      class: 'nav-item' + (state.view === 'programs' && state.filter === f.id ? ' active' : ''), type: 'button',
      onclick: () => { state.view = 'programs'; state.filter = f.id; renderAll(); },
    }, icon(icons[f.id]), h('span', {}, f.label), h('span', { class: 'count' }, state.loading ? '' : counts[f.id]))),
    h('div', { class: 'nav-sep' }),
    link('monitor', 'record', 'Install monitor'), link('recovery', 'undo', 'Recovery'), link('history', 'history', 'History'));
  const total = totalKB(state.programs);
  $('#summary').replaceChildren(h('b', {}, state.loading ? '…' : String(state.programs.length)), `programs · ${formatSize(total)} known size`);
}

const VIEW_TITLES = {
  history: ['History', 'Everything you removed with Clearout'],
  recovery: ['Recovery', 'Undo a clean-up, or free the space its backups use'],
  monitor: ['Install monitor', 'Record an installation so it can be removed perfectly later'],
};

function renderHeader() {
  const vt = VIEW_TITLES[state.view];
  $('#title').textContent = vt ? vt[0] : (FILTERS.find((f) => f.id === state.filter) || FILTERS[0]).label;
  if (vt) {
    $('#subtitle').textContent = vt[1];
  } else if (state.loading) {
    $('#subtitle').textContent = 'Reading your installed programs…';
  } else {
    const items = visible();
    $('#subtitle').textContent = `${items.length} ${items.length === 1 ? 'program' : 'programs'} · ${formatSize(totalKB(items))}`;
    $('#sort').value = `${state.sort.key}:${state.sort.dir}`;
  }
  document.querySelector('.tools').hidden = !!vt;
  document.querySelector('#btn-refresh .ico').classList.toggle('spin', !!state.refreshing);
}

function renderBanner() {
  const b = $('#admin-banner');
  if (state.isAdmin || state.settings.adminBannerDismissed) { b.hidden = true; return; }
  b.hidden = false;
  b.replaceChildren(icon('shield'), h('div', { class: 'grow' }, 'Some programs and folders need administrator rights to be removed.'),
    h('button', { class: 'btn small', type: 'button', onclick: restartAsAdmin }, 'Restart as administrator'),
    h('button', { class: 'btn ghost small icon-btn', type: 'button', 'aria-label': 'Dismiss', onclick: () => saveSettings({ adminBannerDismissed: true }) }, icon('x')));
}

async function restartAsAdmin() {
  const r = await api.relaunchAdmin();
  if (!r.ok) toast(r.message || 'Could not restart as administrator.', true);
}

// ---------------------------------------------------------------- list
function toggleSelect(id) {
  if (state.selected.has(id)) state.selected.delete(id); else state.selected.add(id);
  renderList(); renderActionBar();
}

function emptyState(iconName, title, text, action) {
  return h('div', { class: 'empty' }, icon(iconName), h('h3', {}, title), h('div', {}, text), action || null);
}

function headRow(items) {
  const allOn = items.length > 0 && items.every((p) => state.selected.has(p.id));
  const sortBtn = (key, label, cls = '') => h('button', {
    type: 'button', class: cls,
    onclick: () => { state.sort = { key, dir: state.sort.key === key ? -state.sort.dir : (key === 'name' ? 1 : -1) }; renderAll(); },
  }, label, state.sort.key === key ? (state.sort.dir === 1 ? ' ↑' : ' ↓') : '');
  return h('div', { class: 'list-head' },
    h('label', { class: 'check', title: 'Select all shown' },
      h('input', { type: 'checkbox', checked: allOn, 'aria-label': 'Select all shown', onchange: (e) => { items.forEach((p) => (e.target.checked ? state.selected.add(p.id) : state.selected.delete(p.id))); renderList(); renderActionBar(); } }),
      h('span', { class: 'box' }, icon('check'))),
    h('span'), sortBtn('name', 'Name'), sortBtn('size', 'Size', 'right'), sortBtn('date', 'Installed'), h('span'));
}

function row(p) {
  const on = state.selected.has(p.id);
  return h('div', {
    class: 'row' + (on ? ' selected' : '') + (state.detailId === p.id ? ' active' : ''), role: 'listitem', tabindex: '0', 'data-id': p.id,
    onclick: () => openDetail(p.id),
    onkeydown: (e) => { if (e.key === 'Enter') openDetail(p.id); },
  },
    h('label', { class: 'check', onclick: (e) => e.stopPropagation() },
      h('input', { type: 'checkbox', checked: on, 'aria-label': `Select ${p.name}`, onchange: () => toggleSelect(p.id) }),
      h('span', { class: 'box' }, icon('check'))),
    avatar(p),
    h('div', { class: 'name' }, h('div', { class: 'title' }, p.name), h('div', { class: 'sub' }, [p.publisher, p.version].filter(Boolean).join(' · ') || (p.source === 'store' ? 'Microsoft Store' : ''))),
    h('div', { class: 'size right' }, formatSize(p.sizeKB)),
    h('div', { class: 'date' }, p.installDate ? formatDate(p.installDate) : '—'),
    h('button', { class: 'btn small act', type: 'button', onclick: (e) => { e.stopPropagation(); startUninstall([p]); } }, icon('trash'), 'Uninstall'));
}

function renderList() {
  renderHeader();
  const list = $('#list');
  if (state.view === 'history') { renderHistory(list); return; }
  if (state.view === 'recovery') { renderRecovery(list); return; }
  if (state.view === 'monitor') { renderMonitor(list); return; }
  if (state.loading) {
    list.replaceChildren(...Array.from({ length: 8 }, () => h('div', { class: 'skeleton' },
      h('i', { style: 'width:20px;height:20px' }), h('i', { style: 'width:36px;height:36px;border-radius:10px' }),
      h('i', { style: 'flex:1;height:14px' }), h('i', { style: 'width:70px;height:14px' }))));
    return;
  }
  if (state.error) {
    list.replaceChildren(emptyState('alert', "Couldn't read your programs", state.error,
      h('button', { class: 'btn primary', type: 'button', onclick: () => refresh() }, 'Try again')));
    return;
  }
  const items = visible();
  if (!items.length) {
    list.replaceChildren(emptyState('search', 'Nothing found',
      state.query ? `No program matches “${state.query}”.` : 'No programs in this view yet.'));
    return;
  }
  list.replaceChildren(headRow(items), ...items.map(row));
}

function renderHistory(list) {
  if (!state.history.length) {
    list.replaceChildren(emptyState('history', 'Nothing here yet', 'Programs you uninstall with Clearout will be listed here.'));
    return;
  }
  const freed = state.history.reduce((s, e) => s + (e.freedKB || 0), 0);
  const chip = { ok: ['ok', 'Removed'], cancelled: ['warn', 'Cancelled'], failed: ['fail', 'Failed'] };
  list.replaceChildren(
    h('div', { class: 'item', style: 'padding:14px 18px' }, icon('sparkle'), h('div', { class: 'grow' }, h('div', { class: 't' }, `${formatSize(freed)} freed so far`), h('div', { class: 's' }, `${state.history.length} entries`))),
    ...state.history.map((e) => h('div', { class: 'item', style: 'padding:12px 18px' },
      h('div', { class: 'grow' }, h('div', { class: 't' }, e.name), h('div', { class: 's' }, [e.version, `${formatDate(e.date)}`].filter(Boolean).join(' · '))),
      h('span', { class: 'chip ' + (chip[e.result] || chip.failed)[0] }, (chip[e.result] || chip.failed)[1]),
      h('span', { class: 'note', style: 'width:80px;text-align:right' }, e.freedKB ? formatSize(e.freedKB) : ''))));
}

// ---------------------------------------------------------------- detail panel
function openDetail(id) { state.detailId = id; renderList(); renderDetail(); }
function closeDetail() { state.detailId = null; renderList(); renderDetail(); }

function renderDetail() {
  const el = $('#detail');
  const p = byId(state.detailId);
  if (!p || state.view !== 'programs') { el.hidden = true; el.replaceChildren(); return; }
  el.hidden = false;
  const kv = (k, v) => [h('dt', {}, k), h('dd', {}, v)];
  el.replaceChildren(
    h('div', { class: 'head' }, avatar(p, true),
      h('div', {}, h('h2', {}, p.name), h('div', { class: 'note' }, p.publisher || 'Unknown publisher')),
      h('button', { class: 'btn ghost icon-btn close', type: 'button', 'aria-label': 'Close details', onclick: closeDetail }, icon('x'))),
    p.hasTrace ? h('div', {}, h('span', { class: 'chip ok' }, 'Install recorded'), h('span', { class: 'note', style: 'margin-left:8px' }, 'Removal will use the recording')) : null,
    h('dl', { class: 'kv' },
      kv('Version', p.version || '—'), kv('Size', formatSize(p.sizeKB)),
      kv('Installed', p.installDate ? `${formatDate(p.installDate)} (${ago(p.installDate)})` : '—'),
      kv('Type', p.source === 'store' ? 'Microsoft Store app' : p.wow64 ? 'Desktop program (32-bit)' : 'Desktop program'),
      p.installLocation ? kv('Location', p.installLocation) : null),
    p.installLocation ? h('button', { class: 'btn small', type: 'button', style: 'align-self:flex-start', onclick: () => api.openFolder(p.id) }, icon('external'), 'Open install folder') : null,
    p.uninstallString ? h('div', {}, h('div', { class: 'note', style: 'margin-bottom:4px' }, 'Uninstall command'), h('div', { class: 'mono' }, p.uninstallString)) : null,
    h('div', { class: 'stack' },
      p.canUninstall
        ? h('button', { class: 'btn danger', type: 'button', onclick: () => startUninstall([p]) }, icon('trash'), 'Uninstall')
        : h('p', { class: 'note' }, 'This program has no uninstaller of its own.'),
      p.source === 'registry' ? h('button', { class: 'btn' + (p.canUninstall ? ' ghost small' : ' danger'), type: 'button', onclick: () => forceRemove(p) }, icon('bolt'), 'Force remove…') : null,
      p.source === 'registry' ? h('p', { class: 'note' }, 'Force remove is for broken or stubborn programs. It removes the program’s files, startup entries, services and registry keys, with a backup you can undo.') : null));
}

async function forceRemove(p) {
  const ok = await confirmModal({
    title: `Force remove ${p.name}?`, confirmText: 'Scan and review', danger: true,
    body: h('div', {}, h('p', {}, 'Use this when a program cannot be uninstalled normally. Clearout looks for everything it left on your PC and shows you the list before anything changes.'),
      h('p', { class: 'note' }, 'Programs running from its folder are closed. A restore point is created if Windows allows it, and every change is backed up so you can undo it in Recovery.')),
  });
  if (!ok) return;
  const level = state.settings.scanLevel === 'safe' ? 'moderate' : state.settings.scanLevel;
  const scan = await withScanModal(() => api.deepScan(p.id, level));
  if (!scan.ok) { toast(scan.message || 'The scan failed.', true); return; }
  const r = await findingsModal({
    program: p, title: `Force remove ${p.name}`, firstScan: scan, force: true,
    intro: 'Review what will be removed. Items marked “Sure” are ticked. Everything is backed up first.',
  });
  if (!r) return;
  await api.addHistory({ name: p.name, version: p.version, result: 'ok', freedKB: r.freedKB });
  closeDetail();
  await refresh();
}

// ---------------------------------------------------------------- action bar
function renderActionBar() {
  const bar = $('#actionbar');
  const sel = state.programs.filter((p) => state.selected.has(p.id));
  if (!sel.length || state.view !== 'programs') { bar.hidden = true; bar.replaceChildren(); return; }
  bar.hidden = false;
  bar.replaceChildren(
    h('div', { class: 'info' }, h('b', {}, `${sel.length} selected`), h('span', {}, formatSize(totalKB(sel)))),
    h('label', { class: 'toggle', title: 'Skip the uninstaller windows when the program supports it' },
      h('input', { type: 'checkbox', checked: state.settings.silent, onchange: (e) => saveSettings({ silent: e.target.checked }) }), 'Silent'),
    h('button', { class: 'btn ghost', type: 'button', onclick: () => { state.selected.clear(); renderList(); renderActionBar(); } }, 'Clear'),
    h('button', { class: 'btn danger', type: 'button', onclick: () => startUninstall(sel) }, icon('trash'), sel.length === 1 ? 'Uninstall' : `Uninstall ${sel.length}`));
}

// ---------------------------------------------------------------- uninstall flow
async function startUninstall(list) {
  const items = list.filter((p) => p.canUninstall);
  if (!items.length) { toast('Nothing selected can be uninstalled.', true); return; }
  const silent = h('input', { type: 'checkbox', checked: state.settings.silent });
  const shown = items.slice(0, 6);
  const ok = await confirmModal({
    title: items.length === 1 ? `Uninstall ${items[0].name}?` : `Uninstall ${items.length} programs?`,
    confirmText: 'Uninstall', danger: true,
    body: h('div', {},
      ...shown.map((p) => h('div', { class: 'item' }, avatar(p), h('div', { class: 'grow' }, h('div', { class: 't' }, p.name), h('div', { class: 's' }, [p.version, formatSize(p.sizeKB)].filter((x) => x && x !== '—').join(' · '))))),
      items.length > shown.length ? h('p', { class: 'note' }, `…and ${items.length - shown.length} more`) : null,
      h('p', { class: 'note' }, "Each program's own uninstaller does the work. Afterwards Clearout looks for leftover files and lets you choose what to remove."),
      h('label', { class: 'toggle' }, silent, 'Silent mode (skip uninstaller windows when possible)')),
  });
  if (!ok) return;
  if (silent.checked !== state.settings.silent) saveSettings({ silent: silent.checked });
  closeDetail();

  const ui = new Map();
  const setStatus = (id, kind, text, detail) => {
    const u = ui.get(id);
    u.chip.className = 'chip ' + ({ run: 'run', ok: 'ok', warn: 'warn', fail: 'fail' }[kind] || '');
    u.chip.textContent = text;
    u.sub.textContent = detail || '';
  };
  const body = h('div', {}, items.map((p) => {
    const chip = h('span', { class: 'chip' }, 'Waiting');
    const sub = h('div', { class: 's' }, '');
    ui.set(p.id, { chip, sub });
    return h('div', { class: 'item' }, avatar(p), h('div', { class: 'grow' }, h('div', { class: 't' }, p.name), sub), chip);
  }));
  const progress = openModal({ title: 'Uninstalling…', body, dismissible: false });

  let removed = 0, freed = 0;
  for (const p of items) {
    setStatus(p.id, 'run', 'Running', silent.checked ? 'Working in the background…' : "Follow the uninstaller's window");
    let r;
    try { r = await api.uninstall(p.id, silent.checked); } catch (e) { r = { ok: false, message: e.message }; }
    if (r.ok) {
      removed += 1;
      setStatus(p.id, 'ok', 'Removed', r.message || 'Looking for leftovers…');
      const freedLeft = await offerLeftovers(p);
      freed += (p.sizeKB || 0) + freedLeft;
      setStatus(p.id, 'ok', 'Removed', freedLeft ? `Leftovers cleared (${formatSize(freedLeft)})` : (r.message || ''));
      await api.addHistory({ name: p.name, version: p.version, result: 'ok', freedKB: (p.sizeKB || 0) + freedLeft });
    } else {
      const cancelled = r.stillInstalled && !r.code;
      setStatus(p.id, cancelled ? 'warn' : 'fail', cancelled ? 'Cancelled' : 'Failed', r.message);
      await api.addHistory({ name: p.name, version: p.version, result: cancelled ? 'cancelled' : 'failed', freedKB: 0 });
    }
  }
  progress.setTitle(removed === items.length ? 'All done' : `Finished: ${removed} of ${items.length} removed`);
  progress.bodyEl.append(h('p', { class: 'note', style: 'margin-top:10px' }, freed ? `About ${formatSize(freed)} freed.` : 'Nothing was freed.'));
  progress.setFooter(h('button', { class: 'btn primary', type: 'button', onclick: () => progress.close() }, 'Close'));
  state.selected.clear();
  await refresh();
}

async function withScanModal(fn) {
  const text = h('p', { class: 'note' }, 'Starting…');
  const m = openModal({ title: 'Scanning…', body: h('div', { class: 'wizard-busy' }, icon('refresh', 'spin big-ico'), text), dismissible: false });
  progressSink = (p) => { if (p && p.text) text.textContent = p.text; };
  try { return await fn(); } catch (e) { return { ok: false, message: e.message }; } finally { progressSink = null; m.close(); }
}

const GROUPS = [
  { title: 'Files and folders', types: ['file'] },
  { title: 'Registry', types: ['registry'] },
  { title: 'Startup, services and tasks', types: ['regvalue', 'service', 'task'] },
];

function findingsList(items, onChange) {
  const boxes = new Map();
  const root = h('div', {});
  for (const g of GROUPS) {
    const rows = items.filter((f) => g.types.includes(f.type));
    if (!rows.length) continue;
    root.append(h('div', { class: 'group-title' }, `${g.title} (${rows.length})`));
    for (const f of rows) {
      const cb = h('input', { type: 'checkbox', checked: f.defaultChecked, 'aria-label': f.label, onchange: () => onChange && onChange() });
      boxes.set(f.id, cb);
      root.append(h('div', { class: 'item' },
        h('label', { class: 'check' }, cb, h('span', { class: 'box' }, icon('check'))),
        h('div', { class: 'grow' },
          h('div', { class: 't' }, f.label, ' ', h('span', { class: 'chip ' + CONF_CLASS[f.confidence] }, CONF_LABEL[f.confidence])),
          h('div', { class: 's' }, f.name ? `${f.target}  →  ${f.name}` : f.target),
          h('div', { class: 's' }, f.reason)),
        h('span', { class: 'note' }, f.sizeKB ? formatSize(f.sizeKB) : '')));
    }
  }
  return {
    el: root,
    selected: () => items.filter((f) => boxes.get(f.id).checked).map((f) => f.id),
    set: (fn) => { items.forEach((f) => { boxes.get(f.id).checked = fn(f); }); if (onChange) onChange(); },
  };
}

function findingsModal({ program, title, intro, firstScan, force = false }) {
  return new Promise((resolve) => {
    let scan = firstScan;
    let list = null;
    const body = h('div', {});
    const m = openModal({ title, body, dismissible: false, footer: [] });
    const finish = (v) => { m.close(); resolve(v); };

    async function rescan(level) {
      body.replaceChildren(h('div', { class: 'wizard-busy' }, icon('refresh', 'spin big-ico'), h('p', { class: 'note' }, 'Scanning…')));
      m.setFooter([]);
      progressSink = (p) => { if (p && p.text) body.querySelector('p').textContent = p.text; };
      let next;
      try { next = await api.deepScan(program.id, level); } catch (e) { next = { ok: false, message: e.message }; }
      progressSink = null;
      if (!next.ok) { toast(next.message || 'The scan failed.', true); draw(); return; }
      scan = next; draw();
    }

    function draw() {
      const count = h('span', { class: 'note' });
      const removeBtn = h('button', { class: 'btn ' + (force ? 'danger' : 'primary'), type: 'button', onclick: apply }, force ? 'Force remove selected' : 'Remove selected');
      list = findingsList(scan.findings, () => {
        const n = list.selected().length;
        count.textContent = `${n} of ${scan.findings.length} ticked`;
        removeBtn.disabled = n === 0;
      });
      const seg = h('div', { class: 'seg' }, ...['safe', 'moderate', 'advanced'].map((l) => h('button', { type: 'button', class: scan.level === l ? 'on' : '', onclick: () => rescan(l) }, l[0].toUpperCase() + l.slice(1))));
      body.replaceChildren(
        intro ? h('p', { class: 'note', style: 'margin-top:0' }, intro) : null,
        scan.hasTrace ? h('p', {}, h('span', { class: 'chip ok' }, 'Install recorded'), ' The recording of this installation was used.') : null,
        h('div', { class: 'setting', style: 'padding:6px 0' }, h('div', {}, 'Scan depth', h('small', {}, LEVEL_HELP[scan.level])), seg),
        scan.findings.length
          ? h('div', { class: 'toolrow' },
            h('button', { class: 'btn small', type: 'button', onclick: () => list.set((f) => f.defaultChecked) }, 'Recommended'),
            h('button', { class: 'btn small', type: 'button', onclick: () => list.set(() => true) }, 'Select all'),
            h('button', { class: 'btn small', type: 'button', onclick: () => list.set(() => false) }, 'None'), count)
          : null,
        scan.findings.length ? list.el : emptyState('sparkle', 'Nothing left behind', 'Nothing was found at this depth. Try Moderate or Advanced.'),
        h('p', { class: 'note' }, 'Everything is backed up first. You can undo this later in Recovery.'));
      m.setFooter([h('button', { class: 'btn', type: 'button', onclick: () => finish(null) }, scan.findings.length ? 'Keep everything' : 'Close'), scan.findings.length ? removeBtn : null]);
      list.set((f) => f.defaultChecked);
    }

    async function apply() {
      const ids = list.selected();
      if (!ids.length) return;
      const text = h('p', { class: 'note' }, 'Starting…');
      body.replaceChildren(h('div', { class: 'wizard-busy' }, icon('refresh', 'spin big-ico'), text));
      m.setFooter([]);
      progressSink = (p) => { if (p && p.text) text.textContent = p.total ? `${p.done + 1} of ${p.total}: ${p.text}` : p.text; };
      let r;
      try { r = await api.deepApply(scan.scanId, ids, { force }); } catch (e) { r = { ok: false, message: e.message }; }
      progressSink = null;
      showResult(r);
    }

    function showResult(r) {
      if (!r.ok) {
        body.replaceChildren(emptyState('alert', 'Nothing was changed', r.message || 'Something went wrong.'));
        m.setFooter([h('button', { class: 'btn primary', type: 'button', onclick: () => finish(null) }, 'Close')]);
        return;
      }
      const okN = r.results.filter((x) => x.ok).length;
      const bad = r.results.filter((x) => !x.ok);
      const label = (id) => (scan.findings.find((f) => f.id === id) || {}).label || id;
      body.replaceChildren(
        h('div', { class: 'item', style: 'border:0' }, icon('sparkle'), h('div', { class: 'grow' },
          h('div', { class: 't' }, `${okN} item${okN === 1 ? '' : 's'} removed${r.freedKB ? ` · about ${formatSize(r.freedKB)} freed` : ''}`),
          r.restorePoint ? h('div', { class: 's' }, r.restorePoint.message) : null,
          r.stopped ? h('div', { class: 's' }, `${r.stopped} running program${r.stopped === 1 ? ' was' : 's were'} closed first.`) : null)),
        bad.length ? h('div', {}, h('div', { class: 'group-title' }, `Could not remove (${bad.length})`),
          ...bad.map((x) => h('div', { class: 'item' }, h('div', { class: 'grow' }, h('div', { class: 't' }, label(x.id)), h('div', { class: 's' }, x.error))))) : null,
        h('p', { class: 'note' }, 'A backup was saved. If something stops working, press Undo.'));
      m.setFooter([
        h('button', { class: 'btn', type: 'button', onclick: async () => { const u = await api.sessionsUndo(r.sessionId); toast(u.ok ? `Put back ${u.restored} item${u.restored === 1 ? '' : 's'}.${u.needsRestart ? ' Restart Windows to finish restoring services.' : ''}` : u.message, !u.ok); finish(null); } }, 'Undo'),
        h('button', { class: 'btn primary', type: 'button', onclick: () => finish({ freedKB: r.freedKB, sessionId: r.sessionId }) }, 'Done')]);
    }

    draw();
  });
}

async function offerLeftovers(p) {
  const scan = await withScanModal(() => api.deepScan(p.id, state.settings.scanLevel));
  if (!scan.ok || !scan.findings.length) return 0;
  const r = await findingsModal({ program: p, title: `Leftovers from ${p.name}`, firstScan: scan, intro: 'Tick what you want removed. Items marked “Sure” are ticked for you.' });
  return r ? r.freedKB || 0 : 0;
}

// ---------------------------------------------------------------- recovery (undo)
function renderRecovery(list) {
  if (!state.sessions.length) {
    list.replaceChildren(emptyState('undo', 'Nothing to undo', 'When Clearout removes leftovers, a backup is kept here so you can undo it.'));
    return;
  }
  const kinds = { cleanup: 'Clean-up', force: 'Force remove' };
  list.replaceChildren(
    h('div', { class: 'item', style: 'padding:14px 18px' }, icon('shield'),
      h('div', { class: 'grow' }, h('div', { class: 't' }, (() => { const n = state.sessions.filter((s) => !s.undoneAt).length; return n ? `${n} clean-up${n === 1 ? '' : 's'} can be undone` : 'Nothing left to undo'; })()), h('div', { class: 's' }, `Backups use ${formatSize(state.qinfo.sizeKB)} and are deleted after ${state.settings.quarantineDays || 30} days.`)),
      h('button', { class: 'btn small', type: 'button', onclick: async () => { if (await confirmModal({ title: 'Delete all backups?', danger: true, confirmText: 'Delete backups', body: h('p', {}, 'You will no longer be able to undo these clean-ups.') })) { await api.sessionsPurge(); state.sessions = []; state.qinfo = { sessions: 0, sizeKB: 0 }; renderAll(); } } }, 'Delete all backups')),
    ...state.sessions.map((s) => h('div', { class: 'item', style: 'padding:12px 18px' },
      h('div', { class: 'grow' },
        h('div', { class: 't' }, s.program.name, ' ', h('span', { class: 'chip' }, kinds[s.kind] || 'Clean-up'), s.undoneAt ? h('span', { class: 'chip warn', style: 'margin-left:6px' }, 'Undone') : null),
        h('div', { class: 's' }, `${formatDate(s.date)} · ${describeCounts(s.counts)}`),
        s.restorePoint ? h('div', { class: 's' }, s.restorePoint.ok ? 'A Windows restore point was created.' : s.restorePoint.message) : null),
      s.undoneAt ? null : h('button', { class: 'btn small', type: 'button', onclick: () => undoFlow(s) }, icon('undo'), 'Undo'),
      h('button', { class: 'btn ghost small icon-btn', type: 'button', 'aria-label': 'Delete backup', title: 'Delete this backup', onclick: async () => { await api.sessionsRemove(s.id); state.sessions = await api.sessionsList(); state.qinfo = await api.quarantineInfo(); renderAll(); } }, icon('trash')))));
}

async function undoFlow(s) {
  const ok = await confirmModal({ title: `Undo the clean-up of ${s.program.name}?`, confirmText: 'Undo', body: h('div', {}, h('p', {}, `Everything removed — ${describeCounts(s.counts)} — will be put back where it was.`), h('p', { class: 'note' }, 'Files that were created at the same place in the meantime are never overwritten.')) });
  if (!ok) return;
  const u = await api.sessionsUndo(s.id);
  if (!u.ok) { toast(u.message || 'Could not undo.', true); return; }
  toast(`Put back ${u.restored} item${u.restored === 1 ? '' : 's'}.${u.failed ? ` ${u.failed} could not be restored.` : ''}${u.needsRestart ? ' Restart Windows to finish restoring services.' : ''}`, u.failed > 0);
  state.sessions = await api.sessionsList(); state.qinfo = await api.quarantineInfo();
  await refresh();
}

// ---------------------------------------------------------------- install monitor
function renderMonitor(list) {
  const mon = state.monitor;
  const card = (...kids) => h('div', { class: 'wizard' }, ...kids);
  if (mon.phase === 'starting' || mon.phase === 'finishing') {
    const text = h('p', { class: 'note', id: 'monitor-progress' }, 'Working…');
    list.replaceChildren(card(h('div', { class: 'wizard-busy' }, icon('refresh', 'spin big-ico'), h('h3', {}, mon.phase === 'starting' ? 'Recording the current state of your PC…' : 'Comparing…'), text, h('p', { class: 'note' }, 'This can take a minute. Please keep this window open.'))));
    return;
  }
  if (mon.phase === 'waiting') {
    list.replaceChildren(card(
      h('div', { class: 'wizard-busy' }, icon('record', 'big-ico rec'), h('h3', {}, 'Recording is on'), h('p', {}, 'Install your program now.')),
      h('p', { class: 'note' }, 'When the installer has finished, come back and press Finish. Clearout will compare your PC with how it was.'),
      h('div', { class: 'toolrow' }, h('button', { class: 'btn primary', type: 'button', onclick: finishMonitor }, 'Finish'), h('button', { class: 'btn', type: 'button', onclick: cancelMonitor }, 'Cancel'))));
    return;
  }
  if (mon.phase === 'review') {
    const r = mon.result;
    mon.nameInput = h('input', { class: 'text-input', type: 'text', value: r.suggestedName || '', placeholder: 'Name of the program', 'aria-label': 'Name of the program' });
    const count = h('span', { class: 'note' });
    const save = h('button', { class: 'btn primary', type: 'button', onclick: saveMonitor }, 'Save recording');
    mon.list = findingsList(r.items, () => { const n = mon.list.selected().length; count.textContent = `${n} of ${r.items.length} ticked`; save.disabled = n === 0; });
    list.replaceChildren(card(
      h('h3', {}, `${r.items.length} change${r.items.length === 1 ? '' : 's'} found`),
      h('p', { class: 'note' }, 'Untick anything that does not belong to this program, then name it. When you uninstall it later, Clearout removes exactly what is recorded here.'),
      mon.nameInput,
      r.hidden ? h('p', { class: 'note' }, `${r.hidden} more changes are not shown.`) : null,
      h('div', { class: 'toolrow' }, save, h('button', { class: 'btn', type: 'button', onclick: cancelMonitor }, 'Discard'), count),
      mon.list.el));
    mon.list.set((f) => f.defaultChecked);
    return;
  }
  list.replaceChildren(card(
    h('div', { class: 'wizard-busy' }, icon('record', 'big-ico'), h('h3', {}, 'Record an installation')),
    h('p', {}, 'Windows programs often scatter files and settings across your PC. If you record the installation, Clearout knows exactly what to remove later — even things a normal scan would miss.'),
    h('ol', { class: 'steps' }, h('li', {}, 'Press Start recording.'), h('li', {}, 'Install your program as usual.'), h('li', {}, 'Come back and press Finish, then save the recording.')),
    h('div', { class: 'toolrow' }, h('button', { class: 'btn primary', type: 'button', onclick: startMonitor }, icon('record'), 'Start recording')),
    h('div', { class: 'group-title' }, `Saved recordings (${state.traces.length})`),
    state.traces.length
      ? h('div', {}, ...state.traces.map((t) => h('div', { class: 'item' },
        h('div', { class: 'grow' }, h('div', { class: 't' }, t.name), h('div', { class: 's' }, `${formatDate(t.createdAt)} · ${t.counts.files} files · ${t.counts.keys} registry keys · ${t.counts.startup + t.counts.services + t.counts.tasks} startup items`)),
        h('button', { class: 'btn ghost small icon-btn', type: 'button', 'aria-label': `Delete recording ${t.name}`, onclick: async () => { await api.tracesRemove(t.id); state.traces = await api.tracesList(); await refresh(); } }, icon('trash')))))
      : h('p', { class: 'note' }, 'No recordings yet.')));
}

async function startMonitor() {
  state.monitor = { phase: 'starting', result: null, list: null, nameInput: null }; renderList();
  const r = await api.monitorStart();
  if (!r.ok) { toast(r.message || 'Could not start recording.', true); state.monitor.phase = 'idle'; } else { state.monitor.phase = 'waiting'; if (r.truncated) toast('Your PC has a very large number of files; the recording may miss some.'); }
  renderList();
}
async function finishMonitor() {
  state.monitor.phase = 'finishing'; renderList();
  const r = await api.monitorFinish();
  if (!r.ok) { toast(r.message || 'Could not compare.', true); state.monitor.phase = 'idle'; } else { state.monitor.phase = 'review'; state.monitor.result = r; }
  renderList();
}
async function saveMonitor() {
  const mon = state.monitor;
  const name = mon.nameInput.value.trim();
  if (!name) { toast('Give the program a name first.', true); mon.nameInput.focus(); return; }
  const r = await api.monitorSave(mon.result.tempId, name, mon.list.selected());
  if (!r.ok) { toast(r.message || 'Could not save.', true); return; }
  toast('Recording saved. Clearout will use it when you uninstall this program.');
  state.monitor = { phase: 'idle', result: null, list: null, nameInput: null };
  state.traces = await api.tracesList();
  await refresh();
  renderAll();
}
async function cancelMonitor() {
  await api.monitorCancel();
  state.monitor = { phase: 'idle', result: null, list: null, nameInput: null };
  renderList();
}

// ---------------------------------------------------------------- settings
function openSettings() {
  const body = h('div', {});
  const draw = () => {
    const s = state.settings;
    const seg = (key, values, labels) => h('div', { class: 'seg' }, ...values.map((v, n) => h('button', { type: 'button', class: s[key] === v ? 'on' : '', onclick: async () => { await saveSettings({ [key]: v }); draw(); } }, labels[n])));
    body.replaceChildren(
      h('div', { class: 'setting' }, h('div', {}, 'Theme', h('small', {}, 'System follows Windows')), seg('theme', ['system', 'light', 'dark'], ['System', 'Light', 'Dark'])),
      h('div', { class: 'setting' }, 'Accent color',
        h('div', { class: 'swatches' }, ...ACCENTS.map((c) => { const b = h('button', { type: 'button', class: s.accent === c ? 'on' : '', 'aria-label': c, onclick: async () => { await saveSettings({ accent: c }); draw(); } }); b.style.background = c; return b; }))),
      h('div', { class: 'setting' }, h('div', {}, 'Leftover scan depth', h('small', {}, LEVEL_HELP[s.scanLevel])), seg('scanLevel', ['safe', 'moderate', 'advanced'], ['Safe', 'Moderate', 'Advanced'])),
      h('div', { class: 'setting' }, h('div', {}, 'Restore point before registry changes', h('small', {}, 'Windows may skip it if one was made recently')),
        h('label', { class: 'toggle' }, h('input', { type: 'checkbox', checked: s.restorePoint, 'aria-label': 'Restore point', onchange: async (e) => { await saveSettings({ restorePoint: e.target.checked }); } }))),
      h('div', { class: 'setting' }, h('div', {}, 'Keep backups for', h('small', {}, `Backups use ${formatSize(state.qinfo.sizeKB)} now`)),
        seg('quarantineDays', [7, 30, 90], ['7 days', '30 days', '90 days'])),
      h('div', { class: 'setting' }, h('div', {}, 'Silent uninstall', h('small', {}, 'Skip uninstaller windows when a program supports it')),
        h('label', { class: 'toggle' }, h('input', { type: 'checkbox', checked: s.silent, onchange: async (e) => { await saveSettings({ silent: e.target.checked }); } }))),
      h('div', { class: 'setting' }, h('div', {}, 'Export program list', h('small', {}, 'Save what you see as a CSV file')),
        h('button', { class: 'btn small', type: 'button', onclick: async () => { const r = await api.exportCsv(toCsv(visible())); if (r.ok) toast('Saved.'); else if (!r.canceled) toast(r.message || 'Could not save.', true); } }, icon('download'), 'Export')),
      h('div', { class: 'setting' }, h('div', {}, 'Administrator mode', h('small', {}, state.isAdmin ? 'Clearout has administrator rights.' : 'Needed to remove some programs and folders.')),
        state.isAdmin ? h('span', { class: 'chip ok' }, 'Active') : h('button', { class: 'btn small', type: 'button', onclick: restartAsAdmin }, 'Restart as administrator')));
  };
  draw();
  api.quarantineInfo().then((q) => { state.qinfo = q; if (body.isConnected) draw(); }).catch(() => {});
  openModal({ title: 'Settings', body, footer: [h('button', { class: 'btn primary', type: 'button', onclick: () => modalStack[modalStack.length - 1].close() }, 'Done')] });
}

// ---------------------------------------------------------------- load + wire up
async function refresh() {
  state.loading = state.programs.length === 0;       // first load shows placeholders; later refreshes keep the list
  state.refreshing = true; state.error = null;
  renderAll();
  try { state.programs = await api.listPrograms(); } catch (e) { state.error = e.message || String(e); state.programs = []; }
  state.loading = false; state.refreshing = false;
  const ids = new Set(state.programs.map((p) => p.id));
  state.selected = new Set([...state.selected].filter((id) => ids.has(id)));
  if (state.detailId && !ids.has(state.detailId)) state.detailId = null;
  renderAll();
}

function renderAll() { renderNav(); renderList(); renderDetail(); renderActionBar(); renderBanner(); }

$('#q').addEventListener('input', (e) => { state.query = e.target.value; renderList(); });
$('#sort').addEventListener('change', (e) => { const [key, dir] = e.target.value.split(':'); state.sort = { key, dir: Number(dir) }; renderList(); });
$('#btn-refresh').addEventListener('click', () => refresh());
$('#btn-settings').addEventListener('click', openSettings);
document.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') { e.preventDefault(); $('#q').focus(); $('#q').select(); }
  if (e.key === 'Escape') {
    const top = modalStack[modalStack.length - 1];
    if (top) { if (top.dismissible) top.close(); } else if (state.detailId) closeDetail();
  }
});
if (api.onDeepProgress) api.onDeepProgress((p) => { if (progressSink) progressSink(p); });
if (api.onMonitorProgress) api.onMonitorProgress((p) => { const el = document.getElementById('monitor-progress'); if (el && p) el.textContent = p.text; });
if (api.onIcon) api.onIcon(({ id, dataUrl }) => { state.icons.set(id, dataUrl); scheduleRender(); });
if (api.onSize) api.onSize(({ id, sizeKB }) => { const p = byId(id); if (p) { p.sizeKB = sizeKB; scheduleRender(); } });

(async function init() {
  try { state.settings = await api.getSettings(); } catch { /* defaults */ }
  applyTheme();
  refresh();
  try { state.isAdmin = await api.isAdmin(); } catch { state.isAdmin = true; }
  renderBanner();
})();
