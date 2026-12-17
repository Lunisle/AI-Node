import { icon } from '../components/ui/icons.js'
import { appApi, dsh as dshApi, editors as editorsApi, settings as settingsApi, workspace as workspaceApi } from '../services/api.js'
import { INIT_PERSONA_DEFAULT } from '../services/initPrompt.js'

/**
 * 壳设置：只放壳自己说了算的四类。
 *
 * 账号、模型、权限、上下文都在 DSH 自己的页面里，这里不重复。
 */
const CATEGORIES = [
  { id: 'general', label: '通用', glyph: 'settings' },
  { id: 'workspace', label: '工作区', glyph: 'folder' },
  { id: 'skills', label: '技能', glyph: 'skills' },
  { id: 'editor', label: '编辑区', glyph: 'fileText' },
]

function row(label, note, control) {
  return `<div class="setting-row">
    <div class="setting-copy"><strong>${label}</strong>${note ? `<div class="setting-note">${note}</div>` : ''}</div>
    <div class="setting-control">${control}</div>
  </div>`
}

function switchControl(name, checked) {
  return `<button class="switch${checked ? ' is-on' : ''}" type="button" role="switch" aria-checked="${checked}" data-toggle="${name}"><span></span></button>`
}

function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
}

function baseName(target) {
  const clean = String(target || '').replace(/[\\/]+$/, '')
  return clean.split(/[\\/]/).pop() || clean
}

export function openSettingsDialog({ page = 'general', toast, onClosed, onOpenWorkspace, getWorkspace } = {}) {
  const overlay = document.createElement('div')
  overlay.className = 'modal-backdrop'
  overlay.innerHTML = `
    <section class="settings-dialog" role="dialog" aria-modal="true" aria-labelledby="settings-title">
      <header class="dialog-head">
        <h2 id="settings-title">设置</h2>
        <div class="dialog-actions">
          <button class="button button-secondary" type="button" data-action="open-config">打开配置目录</button>
          <button class="icon-button" type="button" data-action="close" aria-label="关闭设置">${icon('close')}</button>
        </div>
      </header>
      <div class="settings-layout">
        <nav class="settings-sidebar" aria-label="设置分类">
          ${CATEGORIES.map((category) => `<button type="button" data-category="${category.id}">${icon(category.glyph)}<span>${category.label}</span></button>`).join('')}
        </nav>
        <section class="settings-main">
          <div class="settings-content" data-content></div>
          <footer class="settings-footer"><span class="footer-note">设置随壳保存；AI 相关设置在右侧 DSH 里</span><button class="button button-secondary" type="button" data-action="close">关闭</button></footer>
        </section>
      </div>
    </section>`

  const content = overlay.querySelector('[data-content]')
  let current = page
  let state = null
  let initConfig = null
  let editorTable = null
  let editorView = null
  let editorDrafts = {}

  function renderGeneral() {
    const persona = state?.general?.initPersona ?? INIT_PERSONA_DEFAULT
    const fixedPrompt = initConfig?.fixedPrompt ?? ''
    const fixedPath = initConfig?.fixedPromptPath || ''
    return `
      <div class="setting-block init-prompt-block">
        <div class="settings-section">初始化提示词</div>
        <p class="setting-note">新建/初始化工作区时，会把下面两部分连同作业提取协议、壳当前支持打开的文件类型清单一起发送给 AI。固定提示词可在配置文件目录里直接修改文件，这里只读展示；人设可以按自己的习惯修改。</p>
        <label class="init-prompt-label">不可修改部分 · 固定提示词（文件：${escapeHtml(fixedPath || '配置文件目录/init-prompt.txt')}）</label>
        <textarea class="init-prompt-box is-readonly" readonly rows="7">${escapeHtml(fixedPrompt || '正在读取固定提示词…')}</textarea>
        <label class="init-prompt-label">可修改部分 · 人设</label>
        <textarea class="init-prompt-box" data-init-persona rows="7">${escapeHtml(persona)}</textarea>
        <div class="editor-apply-row">
          <button class="button button-primary button-small" type="button" data-action="apply-general" title="保存通用页设置">应用</button>
        </div>
      </div>`
  }

  function renderWorkspace() {
    const current = getWorkspace?.()
    const currentPath = current?.path || state?.workspace || ''
    const currentName = current?.name || (currentPath ? baseName(currentPath) : '')
    const list = Array.isArray(state?.workspaces) ? state.workspaces : []
    const items = list.map((item) => `
      <div class="workspace-item" data-ws-path="${escapeHtml(item.path)}" data-ws-name="${escapeHtml(item.name)}">
        <div class="workspace-item-copy">
          <strong>${escapeHtml(item.name || baseName(item.path))}</strong>
          <span class="setting-note workspace-path" title="${escapeHtml(item.path)}">${escapeHtml(item.path)}</span>
        </div>
        <div class="workspace-item-actions">
          <button class="button button-secondary button-small" type="button" data-ws-action="copy">复制路径</button>
          <button class="button button-secondary button-small" type="button" data-ws-action="open">打开</button>
          <button class="button button-secondary button-small" type="button" data-ws-action="remove">移除</button>
        </div>
      </div>`).join('')
    return `
      <div class="setting-block">
        <div class="settings-section">当前工作区</div>
        <div class="current-workspace" data-current-workspace>
          <div class="workspace-item-copy">
            <strong data-workspace-name>${escapeHtml(currentName || '尚未打开工作区')}</strong>
            <span class="setting-note workspace-path" data-workspace-path title="${escapeHtml(currentPath || '')}">${escapeHtml(currentPath || '—')}</span>
          </div>
          ${currentPath ? `<button class="button button-secondary button-small" type="button" data-action="copy-current-path">复制路径</button>` : ''}
        </div>
      </div>
      <div class="setting-block">
        <div class="settings-section">工作区目录</div>
        <p class="setting-note">这里列出初始化过的工作区；移除会删除硬盘上的整个工作区目录，并从 DSH 的工作区表里移除。</p>
        <div class="workspace-list" data-workspace-list>
          ${items || '<p class="setting-note">还没有工作区记录。</p>'}
        </div>
      </div>`
  }

  function renderSkills() {
    return `
      <div class="setting-block">
        <div class="settings-section">DSH技能</div>
      <p class="setting-note">这里列出 DSH 自己的技能仓库（配置文件目录下 skills 文件夹）。<br>技能库路径：<span class="skills-root" data-skills-root>读取中…</span></p>
        <div class="skill-list" data-skill-list><p class="setting-note">正在读取技能…</p></div>
      </div>`
  }

  function editorField(item, value) {
    const options = item.type === 'toggle'
      ? [{ value: true, label: '开' }, { value: false, label: '关' }]
      : (item.options || []).map((option) => (typeof option === 'object' ? option : { value: option, label: String(option) }))
    const current = value !== undefined ? value : item.default
    const optionsHtml = options.map((option) => {
      const selected = option.value === current ? ' selected' : ''
      return `<option value="${String(option.value)}"${selected}>${option.label}</option>`
    }).join('')
    return row(item.label, item.description || '', `<select class="setting-select" data-editor-field="${item.key}" data-field-type="${item.type || 'select'}">${optionsHtml}</select>`)
  }

  function renderEditor() {
    if (editorView) {
      const editor = editorTable?.editors.find((item) => item.id === editorView)
      if (editor) {
        const draft = { ...(editor.params || {}), ...(editorDrafts[editor.id] || {}) }
        const types = (editor.types || []).map((type) => `<span class="editor-type-chip">.${type}</span>`).join('')
        return `
          <div class="editor-settings-head">
            <button class="button button-secondary button-small" type="button" data-editor-action="editor-back">返回</button>
            <strong>${editor.name}</strong>
          </div>
          <div class="editor-intro">
            <p class="editor-intro-desc">${editor.description || ''}</p>
            <div class="editor-intro-types">
              <span class="editor-intro-label">支持的格式：</span>
              <div class="editor-type-list">${types}</div>
            </div>
          </div>
          ${(editor.settings || []).map((item) => editorField(item, draft[item.key])).join('')}
          <div class="editor-apply-row">
            <button class="button button-primary button-small" type="button" data-editor-action="editor-apply">应用</button>
            <span class="setting-note">修改后点“应用”立即生效，不需要重新打开文件</span>
          </div>`
      }
      editorView = null
    }
    if (!editorTable) return '<div class="setting-block"><p class="setting-note">正在读取编辑器…</p></div>'
    const editorDir = editorTable.dir ? escapeHtml(editorTable.dir) : ''
    if (!editorTable.editors.length) {
      return `<div class="setting-block"><p class="setting-note">没有已安装的编辑器。把编辑器目录放到 <code>${editorDir}</code> 下即可。</p></div>`
    }
    const rows = editorTable.editors.map((editor) => `
      <div class="editor-row" data-editor-id="${editor.id}">
        <div class="editor-row-copy">
          <strong>${editor.name}</strong>
          <span class="setting-note">${editor.enabled ? '已启用' : '已停用'}</span>
        </div>
        <div class="editor-row-actions">
          <button class="button button-secondary button-small" type="button" data-editor-action="editor-settings">设置</button>
          <button class="button button-secondary button-small" type="button" data-editor-action="editor-toggle">${editor.enabled ? '停用' : '启用'}</button>
          <button class="button button-secondary button-small" type="button" data-editor-action="editor-remove">移除</button>
        </div>
      </div>`).join('')
    return `
      <div class="setting-block editor-manager">
        <p class="setting-note">编辑器目录：<code>${editorDir}</code>。停用会从编辑器表中移除该编辑器，其文件类型不再打开；移除会删除硬盘上的编辑器目录。</p>
        <div class="editor-list">${rows}</div>
      </div>`
  }

  async function refreshEditors() {
    try {
      editorTable = await editorsApi.list()
    } catch (error) {
      toast?.(error?.message || '读取编辑器失败')
    }
    if (current === 'editor') render()
  }

  async function refreshSkills() {
    const box = overlay.querySelector('[data-skill-list]')
    if (!box) return
    try {
      const data = await dshApi.skills()
      const skills = data?.skills || []
      const rootBox = overlay.querySelector('[data-skills-root]')
      if (rootBox) rootBox.textContent = data?.root || '—'
      if (!skills.length) {
        box.innerHTML = `<p class="setting-note">还没有技能。把技能目录放到 <code>${escapeHtml(data?.root || '')}</code> 下即可。</p>`
        return
      }
      box.innerHTML = skills.map((skill) => `
        <div class="skill-row">
          <strong class="skill-name">${escapeHtml(skill.name || skill.id)}</strong>
          <div class="skill-desc">${escapeHtml(skill.description || '暂无简介')}</div>
        </div>`).join('')
    } catch (error) {
      box.innerHTML = `<p class="setting-note">${error?.message || '读取技能失败'}</p>`
    }
  }

  const RENDER = {
    general: renderGeneral,
    workspace: renderWorkspace,
    skills: renderSkills,
    editor: renderEditor,
  }

  function render() {
    for (const button of overlay.querySelectorAll('[data-category]')) {
      button.classList.toggle('is-selected', button.dataset.category === current)
    }
    content.innerHTML = RENDER[current]()
    if (current === 'skills') void refreshSkills()
    if (current === 'editor' && !editorTable) void refreshEditors()
  }

  async function save(patch) {
    try {
      state = await settingsApi.save(patch)
    } catch (error) {
      toast?.(error?.message || '保存失败')
    }
  }

  overlay.addEventListener('click', async (event) => {
    const category = event.target.closest('[data-category]')
    if (category) {
      current = category.dataset.category
      render()
      return
    }
    const toggle = event.target.closest('[data-toggle]')
    if (toggle) {
      const on = !toggle.classList.contains('is-on')
      toggle.classList.toggle('is-on', on)
      toggle.setAttribute('aria-checked', String(on))
      await save({ editor: { [toggle.dataset.toggle]: on } })
      return
    }
    const editorAction = event.target.closest('[data-editor-action]')?.dataset.editorAction
    if (editorAction) {
      const rowEl = event.target.closest('[data-editor-id]')
      const id = rowEl?.dataset.editorId || editorView
      const editor = editorTable?.editors.find((item) => item.id === id)
      try {
        if (editorAction === 'editor-settings' && editor) {
          editorView = editor.id
          editorDrafts[editor.id] = editorDrafts[editor.id] || {}
          render()
        } else if (editorAction === 'editor-back') {
          editorView = null
          render()
        } else if (editorAction === 'editor-toggle' && editor) {
          editorTable = await editorsApi.setEnabled(editor.id, !editor.enabled)
          render()
        } else if (editorAction === 'editor-remove' && editor) {
          const ok = window.confirm(`确定移除编辑器“${editor.name}”吗？这会删除硬盘上的编辑器目录。`)
          if (!ok) return
          editorTable = await editorsApi.remove(editor.id)
          if (editorView === editor.id) editorView = null
          render()
        } else if (editorAction === 'editor-apply' && editor) {
          editorTable = await editorsApi.updateParams(editor.id, editorDrafts[editor.id] || {})
          delete editorDrafts[editor.id]
          window.dispatchEvent(new CustomEvent('ainote:editors-changed'))
          toast?.('已应用编辑器设置')
          render()
        }
      } catch (error) {
        toast?.(error?.message || '编辑器操作失败')
      }
      return
    }
    const action = event.target.closest('[data-action]')?.dataset.action
    if (action === 'close' || event.target === overlay) {
      overlay.remove()
      onClosed?.()
      return
    }
    const wsButton = event.target.closest('[data-ws-action]')
    if (wsButton) {
      const rowEl = wsButton.closest('[data-ws-path]')
      const targetPath = rowEl?.dataset.wsPath || ''
      const targetName = rowEl?.dataset.wsName || baseName(targetPath)
      try {
        if (wsButton.dataset.wsAction === 'copy') {
          await appApi.copyText(targetPath)
          toast?.('已复制路径')
        } else if (wsButton.dataset.wsAction === 'open') {
          const opened = await onOpenWorkspace?.(targetPath)
          toast?.(opened ? `已打开工作区：${targetName}` : '打开工作区失败')
          render()
        } else if (wsButton.dataset.wsAction === 'remove') {
          const confirmed = window.confirm(`确定移除工作区“${targetName}”吗？\n会删除硬盘上的整个目录：\n${targetPath}\n删除后不可恢复。`)
          if (!confirmed) return
          const next = await workspaceApi.remove(targetPath)
          // 重新读设置：当前工作区、工作区目录都从主进程的最新状态刷新
          const fresh = await settingsApi.load().catch(() => null)
          state = fresh || { ...(state || {}), workspaces: next || [] }
          toast?.(`已移除工作区：${targetName}`)
          render()
        }
      } catch (error) {
        toast?.(error?.message || '工作区操作失败')
      }
      return
    }
    if (action === 'copy-current-path') {
      const current = getWorkspace?.()
      const targetPath = current?.path || state?.workspace || ''
      if (!targetPath) return
      try {
        await appApi.copyText(targetPath)
        toast?.('已复制路径')
      } catch (error) {
        toast?.(error?.message || '复制失败')
      }
      return
    }
    if (action === 'apply-general') {
      const box = overlay.querySelector('[data-init-persona]')
      const persona = box ? box.value : ''
      try {
        await settingsApi.save({ general: { initPersona: persona } })
        state = { ...(state || {}), general: { ...(state?.general || {}), initPersona: persona } }
        toast?.('已应用通用设置')
      } catch (error) {
        toast?.(error?.message || '保存失败')
      }
      return
    }
    if (action === 'open-config') {
      void appApi.openConfigDir().then((result) => {
        if (result?.path) toast?.('已打开配置目录')
      }).catch((error) => toast?.(error?.message || '打不开配置目录'))
      return
    }
  })

  overlay.addEventListener('change', async (event) => {
    if (event.target.matches('[data-editor-field]')) {
      const id = editorView
      if (!id) return
      const field = event.target.dataset.editorField
      const type = event.target.dataset.fieldType
      const raw = event.target.value
      const value = type === 'toggle' ? raw === 'true' : (type === 'select' && /^\d+$/.test(raw) ? Number(raw) : raw)
      editorDrafts[id] = { ...(editorDrafts[id] || {}), [field]: value }
    }
  })

  overlay.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      overlay.remove()
      onClosed?.()
    }
  })

  document.body.append(overlay)
  render()
  Promise.all([settingsApi.load(), appApi.initConfig().catch(() => null)]).then(([value, config]) => {
    state = value
    initConfig = config
    render()
  }).catch(() => {})

  return {
    close() {
      overlay.remove()
      onClosed?.()
    },
  }
}
