import { editors as editorsApi } from './api.js'

/**
 * 编辑区宿主：壳只提供一个「区域」和参数，具体编辑器来自 editors/<id>/ 目录。
 *
 * 壳的职责：
 *   1. 向主进程取编辑器表（哪些已装、是否启用）和文件类型 → 编辑器映射；
 *   2. 按当前文件类型挑编辑器，把它挂到编辑区；
 *   3. 没有映射时显示“不支持该文件类型”。
 * 编辑器模块只认对外契约：createEditor(ctx) 返回 element 和
 * open/close/save/reload/confirmDiscard/... 等实例方法。
 */
const modules = import.meta.glob('../../editors/*/index.js')

function moduleIdOf(key) {
  const match = /editors\/([^/]+)\/index\.js$/.exec(key)
  return match ? match[1] : ''
}

async function fetchTable() {
  return editorsApi.list()
}

/** 取编辑器模块：随包内置的走 Vite 打包好的模块；配置目录里的自定义编辑器按 app:// 动态导入。 */
async function loadModule(id) {
  const key = Object.keys(modules).find((item) => moduleIdOf(item) === id)
  if (key && typeof modules[key] === 'function') return modules[key]()
  const url = new URL(`/editors/${encodeURIComponent(id)}/index.js`, location.origin).href
  return import(/* @vite-ignore */ `${url}?v=${Date.now()}`)
}

export function createEditorHost(ctx) {
  const element = document.createElement('div')
  element.className = 'editor-host'

  const listeners = new Set()
  let table = { editors: [], mapping: {} }
  let pane = null
  let paneId = ''
  let paneParams = ''
  let paneDoc = null
  let unsupported = null
  let lastFile = null

  function emit() {
    for (const listener of listeners) listener()
  }

  async function ensureTable() {
    try {
      const data = await fetchTable()
      if (data) table = data
    } catch {
      // 取不到表时沿用上一次结果，至少让已打开的编辑器继续可用
    }
    return table
  }

  function showUnsupported(file) {
    lastFile = file || lastFile
    if (!unsupported) {
      unsupported = document.createElement('div')
      unsupported.className = 'editor-unsupported'
      unsupported.innerHTML = '<h3>暂不支持该文件类型</h3><p></p>'
    }
    unsupported.querySelector('p').textContent =
      `没有已启用的编辑器可以处理 “${file?.name || ''}”。可在 设置 → 编辑区 中启用或安装编辑器。`
    element.replaceChildren(unsupported)
    paneDoc = { path: file.path, name: file.name, format: file.format, size: 0, version: '', unsupported: true }
    emit()
  }

  async function open(file) {
    if (!file?.path) return false
    if (!confirmDiscard()) return false
    lastFile = file
    const current = await ensureTable()
    const type = String(file.format || '').toLowerCase()
    const id = current.mapping?.[type]
    const manifest = current.editors.find((item) => item.id === id)
    if (!id || !manifest) {
      showUnsupported(file)
      return true
    }
    const paramsKey = JSON.stringify(manifest.params || {})
    let pending = null
    let target = pane
    if (!pane || paneId !== id || paneParams !== paramsKey) {
      let mod = null
      try {
        mod = await loadModule(id)
      } catch {
        mod = null
      }
      if (!mod || typeof mod.createEditor !== 'function') {
        showUnsupported(file)
        return true
      }
      let nextPane = null
      nextPane = mod.createEditor({
        ...ctx,
        editorParams: manifest.params || {},
        // 编辑器里点了关闭：清空宿主状态，并让壳把文件状态收回到“未打开”。
        onClose: () => {
          if (pane !== nextPane) return
          paneDoc = null
          ctx?.workspace?.closeFile?.()
        },
      })
      pending = nextPane
      target = nextPane
    }
    const opened = await target.open(file)
    if (!opened) {
      // 打开失败：新编辑器直接丢弃，旧编辑器和旧文档保持原样
      if (pending) pending.destroy?.()
      return false
    }
    if (pending) {
      pane?.destroy?.()
      pane = pending
      paneId = id
      paneParams = paramsKey
      if (pane.subscribe) pane.subscribe(emit)
    }
    if (element.firstChild !== pane.element) element.replaceChildren(pane.element)
    paneDoc = pane.getDoc ? pane.getDoc() : null
    emit()
    return true
  }

  function confirmDiscard() {
    return pane ? Boolean(pane.confirmDiscard()) : true
  }

  function delegate(name, ...args) {
    if (pane && typeof pane[name] === 'function') return pane[name](...args)
    return undefined
  }

  function clearDoc() {
    paneDoc = null
    unsupported = null
    element.replaceChildren()
    if (pane) element.replaceChildren(pane.element)
  }

  async function onEditorsChanged() {
    await ensureTable()
    if (!pane) return
    const manifest = table.editors.find((item) => item.id === paneId)
    if (manifest && manifest.enabled) {
      paneParams = JSON.stringify(manifest.params || {})
      pane.applyParams?.(manifest.params || {})
    } else {
      pane.reset?.()
      pane.destroy?.()
      pane = null
      paneId = ''
      paneParams = ''
      showUnsupported(lastFile)
    }
  }

  window.addEventListener('ainote:editors-changed', onEditorsChanged)

  return {
    element,
    open,
    close: () => {
      const closed = delegate('close')
      if (closed === false) return
      if (paneDoc) {
        paneDoc = null
        ctx?.workspace?.closeFile?.()
      }
    },
    reset: () => { delegate('reset'); paneDoc = null; emit() },
    save: () => delegate('save'),
    reload: () => delegate('reload'),
    confirmDiscard,
    refreshFromDisk: () => delegate('refreshFromDisk'),
    setReadonly: (value) => delegate('setReadonly', value),
    isDirty: () => Boolean(delegate('isDirty')),
    getDoc: () => (pane?.getDoc ? pane.getDoc() : paneDoc ? { ...paneDoc } : null),
    getText: () => delegate('getText') || '',
    setToolbar: (ids) => delegate('setToolbar', ids),
    getToolbar: () => delegate('getToolbar'),
    focus: () => delegate('focus'),
    measure: () => delegate('measure'),
    togglePreview: () => delegate('togglePreview'),
    isPreviewing: () => Boolean(delegate('isPreviewing')),
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    getTable: () => table,
    refreshTable: async () => { await ensureTable(); emit() },
    destroy() {
      window.removeEventListener('ainote:editors-changed', onEditorsChanged)
      pane?.destroy?.()
      pane = null
      listeners.clear()
    },
  }
}
