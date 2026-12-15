import { createChatPanel } from '../components/ChatPanel.js'
import { createEditorHost } from '../services/editorHost.js'

export const meta = {
  id: 'workspace',
  label: '资源管理器',
  railIcon: 'folder',
  usesExplorer: true,
}

function renderWelcome(center, workspace) {
  center.classList.remove('has-file')
  center.replaceChildren()

  const wrapper = document.createElement('div')
  wrapper.className = 'welcome-content'

  const brand = document.createElement('img')
  brand.className = 'brand-large'
  brand.src = '/brand.svg'
  brand.alt = ''

  const title = document.createElement('h1')
  title.textContent = workspace ? workspace.name : '模块化 AI 笔记助手'

  const hint = document.createElement('p')
  hint.textContent = workspace
    ? '工作区已就绪。从左侧选择一个文件开始编辑。'
    : '打开或新建工作区，管理笔记与材料'

  wrapper.append(brand, title, hint)
  center.append(wrapper)
}

/**
 * 工作区页面：左侧资源树由 App 提供，中央是欢迎页或编辑区，右侧聊天。
 * 编辑区宿主与 CodeMirror 视图在 EditorPane 中；本页只负责挂载和切换。
 */
export function create(ctx) {
  const center = document.createElement('section')
  center.className = 'page-view workspace-view'
  center.setAttribute('aria-label', '工作区')

  const chat = createChatPanel(ctx)

  const editor = createEditorHost(ctx)

  // App 在打开/切换/刷新前通过这里检查未保存修改，并调用编辑器方法。
  if (ctx) ctx.editor = editor

  function showWelcome(workspace) {
    renderWelcome(center, workspace)
  }

  function showEditor() {
    center.classList.add('has-file')
    if (editor.element.parentNode !== center) {
      center.replaceChildren(editor.element)
    }
    editor.measure?.()
  }

  function render(state) {
    editor.setReadonly?.(!state.workspace?.writable)
    if (state.file) showEditor()
    else showWelcome(state.workspace)
  }

  const unsubscribe = ctx.workspace?.subscribe?.(render)

  return {
    center,
    right: chat.element,
    chat,
    onEnter() {},
    onLeave() {},
    destroy() {
      if (typeof unsubscribe === 'function') unsubscribe()
      editor.destroy()
    },
  }
}
