'use strict';
const { contextBridge, ipcRenderer } = require('electron');
const call = (channel) => (...args) => ipcRenderer.invoke(channel, ...args);
const on = (channel) => (cb) => {
  const fn = (_e, data) => cb(data);
  ipcRenderer.on(channel, fn);
  return () => ipcRenderer.removeListener(channel, fn);
};

contextBridge.exposeInMainWorld('api', {
  listPrograms: call('programs:list'),
  uninstall: call('programs:uninstall'),
  openFolder: call('programs:openFolder'),
  deepScan: call('deep:scan'),
  deepApply: call('deep:apply'),
  sessionsList: call('sessions:list'),
  sessionsUndo: call('sessions:undo'),
  sessionsRemove: call('sessions:remove'),
  sessionsPurge: call('sessions:purge'),
  quarantineInfo: call('quarantine:info'),
  monitorStart: call('monitor:start'),
  monitorFinish: call('monitor:finish'),
  monitorSave: call('monitor:save'),
  monitorCancel: call('monitor:cancel'),
  tracesList: call('traces:list'),
  tracesRemove: call('traces:remove'),
  isAdmin: call('system:isAdmin'),
  relaunchAdmin: call('system:relaunchAdmin'),
  getSettings: call('settings:get'),
  setSettings: call('settings:set'),
  getHistory: call('history:get'),
  addHistory: call('history:add'),
  exportCsv: call('export:csv'),
  onIcon: on('program:icon'),
  onSize: on('program:size'),
  onTheme: on('theme:changed'),
  onDeepProgress: on('deep:progress'),
  onMonitorProgress: on('monitor:progress'),
});
