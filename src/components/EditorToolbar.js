import { icon } from './ui/icons.js'

const STORAGE_KEY = 'ainote.editor.toolbar.v1'

/**
 * 工具栏注册表。
 *
 * 顶部工具栏不是写死的 DOM，而是一组“动作 id”。默认动作如下；
 * 以后设置页或扩展只需要改 id 数组，不必改编辑器组件。
 * 动作只能调用宿主暴露的方法，不允许注入任意 HTML。
 */
export const TOOLBAR_ACTIONS = {
  save: {
    label: '保存',
    title: '保存（Ctrl+S）',
    icon: 'save',
    enabled: (host) => host.canSave(),
    run: (host) => host.save(),
  },
  reload: {
    label: '重新载入',
    title: '放弃修改并重新载入磁盘内容',
    icon: 'refresh',
    enabled: (host) => host.canReload(),
    run: (host) => host.reload(),
  },
  undo: {
    label: '撤销',
    title: '撤销（Ctrl+Z）',
    icon: 'undo',
    enabled: (host) => host.canUndo(),
    run: (host) => host.undo(),
  },
  redo: {
    label: '重做',
    title: '重做（Ctrl+Y）',
    icon: 'redo',
    enabled: (host) => host.canRedo(),
    run: (host) => host.redo(),
  },
  wrap: {
    label: '自动换行',
    title: '切换自动换行',
    icon: 'wrap',
    active: (host) => host.isWrapEnabled(),
    run: (host) => host.toggleWrap(),
  },
  preview: {
    label: '预览',
    title: '切换 Markdown 预览',
    icon: 'eye',
    enabled: (host) => host.canPreview?.() !== false,
    active: (host) => host.isPreviewing?.() === true,
    run: (host) => host.togglePreview(),
  },
  toc: {
    label: '目录',
    title: '显示或隐藏标题目录',
    icon: 'toc',
    enabled: (host) => host.canToc?.() !== false,
    active: (host) => host.isTocVisible?.() === true,
    run: (host) => host.toggleToc?.(),
  },
}

export const DEFAULT_TOOLBAR = ['save', 'reload', 'preview', 'toc', 'undo', 'redo', 'wrap']

export function loadToolbarConfig() {
  try {
    const value = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null')
    if (!Array.isArray(value)) return [...DEFAULT_TOOLBAR]
    const valid = value.filter((id) => Object.hasOwn(TOOLBAR_ACTIONS, id))
    if (valid.length === 0) return [...DEFAULT_TOOLBAR]
    // 旧配置没有「目录」动作：在预览之后补一个，不覆盖用户自行调整的顺序。
    if (!valid.includes('toc')) {
      const at = valid.indexOf('preview')
      valid.splice(at < 0 ? valid.length : at + 1, 0, 'toc')
    }
    return valid
  } catch {
    return [...DEFAULT_TOOLBAR]
  }
}

export function saveToolbarConfig(ids) {
  const valid = Array.from(new Set((ids || []).filter((id) => Object.hasOwn(TOOLBAR_ACTIONS, id))))
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(valid))
  } catch {
    // 存储不可用时本次仍生效，下次回默认。
  }
  return valid
}

/**
 * 渲染工具栏。host 需要提供：
 * canSave/canUndo/canRedo/isWrapEnabled/save/undo/redo/toggleWrap/subscribe。
 */
export function createEditorToolbar({ host, initial = loadToolbarConfig() }) {
  const element = document.createElement('div')
  element.className = 'editor-actions'
  element.setAttribute('role', 'toolbar')
  element.setAttribute('aria-label', '编辑工具栏')

  let config = [...initial]

  function render() {
    element.replaceChildren()
    for (const id of config) {
      const action = TOOLBAR_ACTIONS[id]
      if (!action) continue
      const button = document.createElement('button')
      button.type = 'button'
      button.className = 'editor-action'
      button.dataset.action = id
      button.title = action.title || action.label
      button.setAttribute('aria-label', action.title || action.label)
      if (action.active?.(host)) button.classList.add('is-active')
      if (action.enabled && !action.enabled(host)) button.disabled = true
      button.innerHTML = icon(action.icon)
      button.addEventListener('click', () => {
        if (button.disabled) return
        action.run(host)
      })
      element.append(button)
    }
  }

  const unsubscribe = host.subscribe?.(render) || (() => {})
  render()

  return {
    element,
    getConfig: () => [...config],
    setConfig(ids) {
      config = saveToolbarConfig(ids)
      render()
    },
    refresh: render,
    destroy() {
      unsubscribe()
      element.replaceChildren()
    },
  }
}
