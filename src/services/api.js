/**
 * 渲染进程唯一的业务入口。
 *
 * 页面只依赖这里的方法和事件，不直接碰 window.ainote，也不拼 IPC 通道名。
 * 主进程返回统一信封 {ok,data} / {ok:false,reason,message}，这里拆封并抛 ApiError。
 */

export class ApiError extends Error {
  constructor(reason, message, details) {
    super(message || reason)
    this.name = 'ApiError'
    this.reason = reason || 'INTERNAL'
    this.details = details
  }
}

function bridge() {
  const value = globalThis.window?.ainote || null
  if (!value) {
    throw new ApiError('AINOTE_UNAVAILABLE', '桌面能力未注入：请通过 Electron 外壳启动')
  }
  return value
}

async function call(namespace, method, payload) {
  const result = await bridge()[namespace][method](payload)
  if (!result || typeof result.ok !== 'boolean') {
    throw new ApiError('INTERNAL', '主进程返回了无法识别的结果')
  }
  if (!result.ok) throw new ApiError(result.reason, result.message, result.details)
  return result.data
}

export const workspace = {
  open: () => call('workspace', 'open'),
  current: () => call('workspace', 'current'),
  openPath: (path) => call('workspace', 'openPath', { path }),
  info: () => call('workspace', 'info'),
  readFile: (path) => call('workspace', 'readFile', { path }),
  saveFile: (path, text, baseVersion) => call('workspace', 'saveFile', { path, text, baseVersion }),
  createFile: (path, text = '') => call('workspace', 'createFile', { path, text }),
  skills: () => call('workspace', 'skills'),
  skillEnable: (id, version) => call('workspace', 'skillEnable', { id, version }),
  skillDisable: (id) => call('workspace', 'skillDisable', { id }),
  close: () => call('workspace', 'close'),
  remove: (path) => call('workspace', 'remove', { path }),
  onOpened: (callback) => bridge().workspace.onOpened(callback),
  onClosed: (callback) => bridge().workspace.onClosed(callback),
}

export const library = {
  skills: () => call('library', 'skills'),
  skillSave: (payload) => call('library', 'skillSave', payload),
  skillDelete: (id) => call('library', 'skillDelete', { id }),
  skillSetGlobal: (id, enabled) => call('library', 'skillSetGlobal', { id, enabled }),
}

export const dsh = {
  start: () => call('dsh', 'start'),
  stop: () => call('dsh', 'stop'),
  state: () => call('dsh', 'state'),
  skills: () => call('dsh', 'skills'),
  runtime: () => call('dsh', 'runtime'),
  pickPack: () => call('dsh', 'pickPack'),
  installPack: (packPath) => call('dsh', 'installPack', { path: packPath }),
  onStatus: (callback) => bridge().dsh.onStatus(callback),
}

export const prompts = {
  list: () => call('prompts', 'list'),
  save: (template) => call('prompts', 'save', template),
  remove: (id) => call('prompts', 'delete', { id }),
}

export const settings = {  load: () => call('settings', 'load'),
  save: (patch) => call('settings', 'save', patch),
  pickWorkspace: () => call('settings', 'pickWorkspace'),
}

export const appApi = {
  openConfigDir: () => call('app', 'openConfigDir'),
  initConfig: () => call('app', 'initConfig'),
  showInFolder: (path) => call('app', 'showInFolder', { path }),
  copyText: (text) => call('app', 'copyText', { text }),
  pickFiles: () => call('app', 'pickFiles'),
}

export const editors = {
  list: () => call('editors', 'list'),
  setEnabled: (id, enabled) => call('editors', 'setEnabled', { id, enabled }),
  updateParams: (id, params) => call('editors', 'updateParams', { id, params }),
  remove: (id) => call('editors', 'remove', { id }),
}

export const assignments = {
  list: () => call('assignments', 'list'),
  create: (patch) => call('assignments', 'create', { patch }),
  info: () => call('assignments', 'info'),
  update: (id, patch) => call('assignments', 'update', { id, patch }),
  setStatus: (id, status) => call('assignments', 'setStatus', { id, status }),
  remove: (id) => call('assignments', 'remove', { id }),
  onChanged: (callback) => bridge().assignments.onChanged(callback),
}
