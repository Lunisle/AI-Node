import { icon } from './ui/icons.js'

function escapeHtml(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
}

function fileIconClass(format) {
  if (format === 'md' || format === 'markdown') return ' is-md'
  if (format === 'txt' || format === 'text') return ' is-txt'
  return ''
}export function createExplorerPanel({ onOpenFolder, onOpenFile, onRefresh, toast }) {
  const element = document.createElement('aside')
  element.className = 'explorer-panel'
  element.id = 'explorer-panel'
  element.setAttribute('aria-label', '资源管理器')

  const expanded = new Set([''])
  let workspace = null
  let selectedPath = null

  function renderNodes(nodes, depth, parentPath) {
    return nodes.map((node) => {
      const path = node.path || (parentPath ? `${parentPath}/${node.name}` : node.name)
      const indent = 8 + depth * 12
      if (node.kind === 'directory') {
        const open = expanded.has(path)
        const caret = icon('chevronDown', `tree-caret${open ? '' : ' is-collapsed'}`)
        let children = ''
        if (open) {
          if (node.children?.length) {
            children = renderNodes(node.children, depth + 1, path)
          } else {
            const label = node.truncated ? '层级过深，未展开' : '空文件夹'
            children = `<div class="tree-empty-child" style="padding-left:${indent + 26}px">${label}</div>`
          }
        }
        return `<button class="tree-row" type="button" data-dir="${escapeHtml(path)}" aria-expanded="${open}" style="padding-left:${indent}px">
          ${caret}${icon('folder', 'tree-icon is-folder')}<span class="tree-label">${escapeHtml(node.name)}</span>
        </button>${children}`
      }
      const active = selectedPath === path ? ' is-selected' : ''
      return `<button class="tree-row${active}" type="button" data-file="${escapeHtml(path)}" data-format="${escapeHtml(node.format || '')}" style="padding-left:${indent}px">
        ${icon('fileText', `tree-icon${fileIconClass(node.format)}`)}<span class="tree-label">${escapeHtml(node.name)}</span>
      </button>`
    }).join('')
  }

  function realBody() {
    const nodes = workspace.tree || []
    const tree = nodes.length
      ? renderNodes(nodes, 0, '')
      : '<div class="tree-empty-child" style="padding-left:34px">空文件夹</div>'
    return `
      <div class="explorer-workspace">
        <span class="explorer-workspace-name" title="${escapeHtml(workspace.path)}">${escapeHtml(workspace.name)}</span>
        <span class="explorer-workspace-state">${workspace.initialized ? '已初始化' : workspace.writable === false ? '只读' : '未初始化'}</span>
      </div>
      <div class="tree">${tree}</div>
      ${workspace.truncated ? '<p class="explorer-demo-note">文件较多，只显示前 8000 项</p>' : ''}`
  }

  function emptyBody() {
    return `<div class="explorer-empty">
      ${icon('folder', 'empty-folder-icon')}
      <h3>无打开的工作区</h3>
      <p>选择一个空文件夹新建工作区，或打开已初始化的文件夹</p>
      <button class="button button-primary" type="button" data-action="open-folder">打开文件夹</button>
    </div>`
  }

  function render() {
    const hasContent = Boolean(workspace)
    element.innerHTML = `
      <header class="panel-heading">
        <h2>资源管理器</h2>
        ${hasContent ? `<div class="panel-actions">
          <button class="icon-button" type="button" data-action="open-folder" title="切换文件夹" aria-label="切换文件夹">${icon('folder')}</button>
          <button class="icon-button" type="button" data-action="refresh" title="刷新" aria-label="刷新">${icon('refresh')}</button>
        </div>` : ''}
      </header>
      <div class="explorer-body">${workspace ? realBody() : emptyBody()}</div>`
  }

  element.addEventListener('click', (event) => {
    const action = event.target.closest('[data-action]')?.dataset.action
    if (action === 'open-folder') {
      onOpenFolder()
      return
    }
    if (action === 'refresh') {
      if (workspace) onRefresh?.()
      else toast?.('演示文件树没有磁盘内容可刷新')
      return
    }

    const directory = event.target.closest('[data-dir]')
    if (directory) {
      const path = directory.dataset.dir
      if (expanded.has(path)) expanded.delete(path)
      else expanded.add(path)
      render()
      return
    }

    const file = event.target.closest('[data-file]')
    if (file) {
      if (!workspace) {
        toast?.('演示数据只展示文件树，打开真实文件夹后可预览内容')
        return
      }
      // 选中状态由 App 在文件真正打开成功后设置，失败时保留原选中项
      const path = file.dataset.file
      onOpenFile?.({
        path,
        name: file.querySelector('.tree-label')?.textContent || path,
        format: file.dataset.format,
      })
    }
  })

  function setWorkspace(next, { preserveExpanded = false } = {}) {
    workspace = next || null
    selectedPath = null
    if (!preserveExpanded) {
      expanded.clear()
      expanded.add('')
    }
    render()
  }

  function setSelected(path) {
    selectedPath = path || null
    render()
  }

  render()
  return { element, setWorkspace, setSelected }
}
