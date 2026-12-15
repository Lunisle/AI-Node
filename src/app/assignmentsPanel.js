import { icon } from '../components/ui/icons.js'

/**
 * 作业面板：从右侧滑出的独立面板，不占用中列。
 *
 * 数据是工作区 `作业/` 下的标准格式 Markdown 文件；这里只负责列出与打开，
 * 新建 / 状态流转由作业模块后续接入（P5）。
 */
export function createAssignmentsPanel({ getWorkspace, onOpenFile }) {
  const element = document.createElement('aside')
  element.className = 'assignment-drawer'
  element.hidden = true
  element.setAttribute('aria-label', '作业')
  element.innerHTML = `
    <header class="drawer-heading">
      <h2>作业</h2>
      <button class="icon-button" type="button" data-action="close" title="收起">${icon('close')}</button>
    </header>
    <div class="drawer-body" data-drawer-body></div>
  `

  const body = element.querySelector('[data-drawer-body]')
  element.querySelector('[data-action="close"]').addEventListener('click', () => {
    element.dispatchEvent(new CustomEvent('ainote:close-drawer', { bubbles: true }))
  })

  function filesUnder(node, prefix = '') {
    if (!node) return []
    const current = `${prefix}${node.name}`
    if (node.kind !== 'directory') {
      return current.startsWith('作业/') ? [{ path: current, name: node.name }] : []
    }
    return (node.children || []).flatMap((child) => filesUnder(child, `${current}/`))
  }

  function refresh() {
    const workspace = getWorkspace()
    body.textContent = ''
    if (!workspace) {
      body.innerHTML = '<p class="empty-hint">先打开一个工作区，作业会显示在这里。</p>'
      return
    }
    const folder = (workspace.tree || []).find((node) => node.name === '作业')
    const files = folder ? filesUnder(folder) : []
    if (!files.length) {
      body.innerHTML = '<p class="empty-hint">还没有作业文件。</p>'
      return
    }
    const list = document.createElement('ul')
    list.className = 'drawer-list'
    for (const file of files) {
      const item = document.createElement('li')
      const button = document.createElement('button')
      button.type = 'button'
      button.className = 'drawer-item'
      button.innerHTML = `${icon('fileText')}<span>${file.name}</span>`
      button.addEventListener('click', () => onOpenFile(file))
      item.append(button)
      list.append(item)
    }
    body.append(list)
  }

  return {
    element,
    refresh,
    setOpen(open) {
      element.hidden = !open
      element.classList.toggle('is-open', open)
      if (open) refresh()
    },
  }
}
