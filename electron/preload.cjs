'use strict'

const { contextBridge, ipcRenderer } = require('electron')

// 只暴露业务需要的窄接口：渲染进程拿不到 Node，也拿不到任意通道。
function listen(channel, callback) {
  if (typeof callback !== 'function') return () => {}
  const handler = (_event, payload) => callback(payload)
  ipcRenderer.on(channel, handler)
  return () => ipcRenderer.removeListener(channel, handler)
}

const workspace = {
  open: () => ipcRenderer.invoke('workspace:open'),
  openPath: (payload) => ipcRenderer.invoke('workspace:openPath', payload),
  info: () => ipcRenderer.invoke('workspace:info'),
  readFile: (payload) => ipcRenderer.invoke('workspace:readFile', payload),
  saveFile: (payload) => ipcRenderer.invoke('workspace:saveFile', payload),
  createFile: (payload) => ipcRenderer.invoke('workspace:createFile', payload),
  skills: () => ipcRenderer.invoke('workspace:skills'),
  skillEnable: (payload) => ipcRenderer.invoke('workspace:skillEnable', payload),
  skillDisable: (payload) => ipcRenderer.invoke('workspace:skillDisable', payload),
  close: () => ipcRenderer.invoke('workspace:close'),
  remove: (payload) => ipcRenderer.invoke('workspace:remove', payload),
  onOpened: (callback) => listen('workspace:opened', callback),
  onClosed: (callback) => listen('workspace:closed', callback),
}

const library = {
  skills: () => ipcRenderer.invoke('library:skills'),
  skillSave: (payload) => ipcRenderer.invoke('library:skillSave', payload),
  skillDelete: (payload) => ipcRenderer.invoke('library:skillDelete', payload),
  skillSetGlobal: (payload) => ipcRenderer.invoke('library:skillSetGlobal', payload),
}

const dsh = {
  start: () => ipcRenderer.invoke('dsh:start'),
  stop: () => ipcRenderer.invoke('dsh:stop'),
  state: () => ipcRenderer.invoke('dsh:state'),
  skills: () => ipcRenderer.invoke('dsh:skills'),
  runtime: () => ipcRenderer.invoke('dsh:runtime'),
  pickPack: () => ipcRenderer.invoke('dsh:pickPack'),
  installPack: (path) => ipcRenderer.invoke('dsh:installPack', { path }),
  onStatus: (callback) => listen('dsh:status', callback),
}

const settings = {
  load: () => ipcRenderer.invoke('settings:load'),
  save: (patch) => ipcRenderer.invoke('settings:save', patch),
  pickWorkspace: () => ipcRenderer.invoke('settings:pickWorkspace'),
}

const prompts = {
  list: () => ipcRenderer.invoke('prompts:list'),
  save: (payload) => ipcRenderer.invoke('prompts:save', payload),
  delete: (payload) => ipcRenderer.invoke('prompts:delete', payload),
}

const editors = {
  list: () => ipcRenderer.invoke('editors:list'),
  setEnabled: (payload) => ipcRenderer.invoke('editors:setEnabled', payload),
  updateParams: (payload) => ipcRenderer.invoke('editors:updateParams', payload),
  remove: (payload) => ipcRenderer.invoke('editors:remove', payload),
}

const appBridge = {
  openConfigDir: () => ipcRenderer.invoke('app:openConfigDir'),
  initConfig: () => ipcRenderer.invoke('app:initConfig'),
  showInFolder: (payload) => ipcRenderer.invoke('app:showInFolder', payload),
  copyText: (payload) => ipcRenderer.invoke('app:copyText', payload),
  pickFiles: () => ipcRenderer.invoke('app:pickFiles'),
}

const assignments = {
  list: () => ipcRenderer.invoke('assignments:list'),
  create: (payload) => ipcRenderer.invoke('assignments:create', payload),
  info: () => ipcRenderer.invoke('assignments:info'),
  update: (payload) => ipcRenderer.invoke('assignments:update', payload),
  setStatus: (payload) => ipcRenderer.invoke('assignments:status', payload),
  remove: (payload) => ipcRenderer.invoke('assignments:remove', payload),
  onChanged: (callback) => listen('assignments:changed', callback),
}

contextBridge.exposeInMainWorld('ainoteShell', {
  isDesktop: true,
  platform: process.platform,
})

contextBridge.exposeInMainWorld('ainote', { workspace, library, dsh, settings, prompts, editors, app: appBridge, assignments })
