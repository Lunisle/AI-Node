import { basicSetup } from 'codemirror'
import { Compartment, EditorState } from '@codemirror/state'
import { EditorView, keymap } from '@codemirror/view'
import { markdown } from '@codemirror/lang-markdown'
import { redo, redoDepth, undo, undoDepth } from '@codemirror/commands'
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language'
import { tags } from '@lezer/highlight'
import { workspace as workspaceApi } from '../../src/services/api.js'
import { renderMarkdown } from '../../src/services/markdown.js'
import { createEditorToolbar } from '../../src/components/EditorToolbar.js'
import { icon } from '../../src/components/ui/icons.js'

const FORMAT_LABEL = {
  md: 'Markdown',
  markdown: 'Markdown',
  txt: '纯文本',
  text: '纯文本',
  json: 'JSON',
  js: 'JavaScript',
  mjs: 'JavaScript',
  cjs: 'JavaScript',
  ts: 'TypeScript',
  tsx: 'TypeScript',
  jsx: 'JavaScript',
  css: 'CSS',
  html: 'HTML',
  yml: 'YAML',
  yaml: 'YAML',
}

// 深色主题下的语法 token 颜色：底色、正文与预览由 .editor-theme-dark 的 CSS 负责。
const darkHighlight = HighlightStyle.define([
  { tag: tags.heading, color: '#e6edf7', fontWeight: '600' },
  { tag: tags.strong, color: '#f0f4fa', fontWeight: '650' },
  { tag: tags.emphasis, color: '#d7dce5', fontStyle: 'italic' },
  { tag: [tags.link, tags.url], color: '#7aa7ff' },
  { tag: tags.monospace, color: '#f0c37a' },
  { tag: tags.quote, color: '#9aa7b8' },
  { tag: tags.keyword, color: '#c792ea' },
  { tag: [tags.string, tags.special(tags.string)], color: '#a5d6a7' },
  { tag: [tags.number, tags.bool, tags.null], color: '#f78c6c' },
  { tag: [tags.comment, tags.meta], color: '#7f8c9f' },
  { tag: tags.typeName, color: '#82aaff' },
  { tag: tags.variableName, color: '#d7dce5' },
  { tag: [tags.propertyName, tags.attributeName], color: '#89ddff' },
  { tag: [tags.operator, tags.punctuation], color: '#a6b1c2' },
])

function themeExtensions(theme) {
  return theme === 'dark' ? [syntaxHighlighting(darkHighlight)] : []
}

function formatLabel(format) {
  return FORMAT_LABEL[format] || (format ? format.toUpperCase() : '文本')
}

function lineColumn(view) {
  if (!view) return ''
  const head = view.state.selection.main.head
  const line = view.state.doc.lineAt(head)
  return `行 ${line.number}，列 ${head - line.from + 1}`
}

/**
 * 编辑区宿主 + 视图。
 *
 * 宿主负责：打开、版本、未保存状态、保存、冲突、关闭确认。
 * 视图负责：CodeMirror 6 的渲染与按键；视图不直接写文件。
 * 顶部按钮来自 EditorToolbar 的动作表，可通过 setToolbar(ids) 改顺序/可见性。
 */
export function createEditorPane({ ctx, onOpen, onClose }) {
  const params = ctx?.editorParams || {}
  const element = document.createElement('section')
  element.className = 'editor-pane'
  element.style.setProperty('--editor-font-size', `${Number(params.fontSize) || 15}px`)
  element.classList.toggle('editor-theme-dark', params.theme === 'dark')
  element.setAttribute('aria-label', '文件编辑区')

  const header = document.createElement('header')
  header.className = 'editor-toolbar'

  const titleBox = document.createElement('div')
  titleBox.className = 'editor-title'

  const dirtyDot = document.createElement('span')
  dirtyDot.className = 'editor-dirty'
  dirtyDot.title = '有未保存修改'
  dirtyDot.hidden = true

  const title = document.createElement('h2')
  title.className = 'editor-filename'

  const meta = document.createElement('span')
  meta.className = 'editor-filemeta'

  titleBox.append(dirtyDot, title)

  // 顶栏两行：第一行「名称 + ×」和工具条同一行，第二行整行放相对路径。
  const headline = document.createElement('div')
  headline.className = 'editor-headline'
  headline.append(titleBox)

  const right = document.createElement('div')
  right.className = 'editor-toolbar-right'

  const surface = document.createElement('div')
  surface.className = 'editor-surface'

  const status = document.createElement('footer')
  status.className = 'editor-status'
  const statusLeft = document.createElement('span')
  const statusRight = document.createElement('span')
  status.append(statusLeft, statusRight)

  headline.append(right)
  header.append(headline, meta)
  element.append(header, surface, status)

  let doc = null
  let view = null
  let previewWrap = null
  let previewEl = null
  let tocEl = null
  let tocVisible = false
  let tocScrollBound = false
  let previewing = false
  let savedText = ''
  let dirty = false
  let saving = false
  let wrap = params.wrap !== false
  let theme = params.theme === 'dark' ? 'dark' : 'light'
  let readOnly = false
  let destroyed = false
  let message = ''
  const listeners = new Set()

  const wrapCompartment = new Compartment()
  const readonlyCompartment = new Compartment()
  const themeCompartment = new Compartment()

  const closeButton = document.createElement('button')
  closeButton.type = 'button'
  closeButton.className = 'editor-close'
  closeButton.title = '关闭文件'
  closeButton.setAttribute('aria-label', '关闭文件')
  closeButton.innerHTML = icon('close')
  closeButton.addEventListener('click', () => { void close() })
  titleBox.append(closeButton)

  function emit() {
    dirtyDot.hidden = !dirty
    element.classList.toggle('is-dirty', dirty)
    element.classList.toggle('is-readonly', readOnly)
    for (const listener of listeners) {
      try { listener() } catch (error) { console.error(error) }
    }
    renderStatus()
  }

  function renderStatus() {
    if (!doc) {
      statusLeft.textContent = ''
      statusRight.textContent = ''
      return
    }
    const stateText = message || (dirty ? '未保存' : '已保存')
    const modeText = previewing ? ' · 预览' : ''
    statusLeft.textContent = `${formatLabel(doc.format)}${modeText} · ${stateText}${readOnly ? ' · 只读' : ''}`
    statusRight.textContent = lineColumn(view)
  }

  function isMarkdown(docInfo) {
    const format = (docInfo?.format || '').toLowerCase()
    const name = (docInfo?.name || '').toLowerCase()
    return format === 'md' || format === 'markdown' || name.endsWith('.md') || name.endsWith('.markdown')
  }

  function canPreview() {
    return Boolean(doc && view && isMarkdown(doc))
  }

  function refreshPreview() {
    if (!previewEl || !view) return
    const text = view.state.doc.toString()
    previewEl.innerHTML = renderMarkdown(text) || '<p class="md-empty">这个文件还是空的。</p>'
    refreshToc()
  }

  /**
   * 目录由渲染后的 DOM 反推：标题元素是唯一来源，
   * 因此不会与 Markdown 解析规则（代码块、引用里的标题）产生偏差。
   */
  function refreshToc() {
    if (!tocEl || !previewEl) return
    const headings = Array.from(previewEl.querySelectorAll('h1, h2, h3, h4, h5, h6'))
    headings.forEach((element, index) => {
      element.id = `md-h-${index + 1}`
    })
    if (!previewing || !tocVisible || headings.length === 0) {
      tocEl.hidden = true
      previewWrap?.classList.remove('has-toc')
      return
    }
    const minLevel = Math.min(...headings.map((element) => Number(element.tagName.slice(1))))
    tocEl.replaceChildren()
    const caption = document.createElement('p')
    caption.className = 'md-toc-title'
    caption.textContent = '目录'
    tocEl.append(caption)
    for (const heading of headings) {
      const level = Number(heading.tagName.slice(1))
      const button = document.createElement('button')
      button.type = 'button'
      button.className = 'md-toc-item'
      button.dataset.level = String(level)
      button.dataset.target = heading.id
      button.style.paddingLeft = `${8 + (level - minLevel) * 12}px`
      button.textContent = heading.textContent.trim() || '（无标题）'
      button.title = button.textContent
      button.addEventListener('click', () => {
        heading.scrollIntoView({ behavior: 'smooth', block: 'start' })
        setActiveHeading(heading.id)
      })
      tocEl.append(button)
    }
    tocEl.hidden = false
    previewWrap?.classList.add('has-toc')
    bindTocScroll()
    setActiveHeading(headings[0]?.id || '')
  }

  function bindTocScroll() {
    if (tocScrollBound || !previewEl) return
    tocScrollBound = true
    previewEl.addEventListener('scroll', () => {
      const current = Array.from(previewEl.querySelectorAll('h1, h2, h3, h4, h5, h6'))
      let active = current[0]?.id || ''
      for (const heading of current) {
        if (heading.offsetTop - previewEl.scrollTop <= 48) active = heading.id
        else break
      }
      setActiveHeading(active)
    }, { passive: true })
  }

  function setActiveHeading(id) {
    if (!tocEl || !id) return
    for (const item of tocEl.querySelectorAll('.md-toc-item')) {
      item.classList.toggle('is-active', item.dataset.target === id)
    }
  }

  function toggleToc() {
    if (!previewing) {
      ctx.toast?.('请先开启预览模式')
      return
    }
    tocVisible = !tocVisible
    refreshToc()
    emit()
  }

  /**
   * 预览层和编辑器叠在同一块空间里：CodeMirror 自己会注入 `display:flex` 的主题样式，
   * 单靠 CSS 类压不住它，所以这里同时写内联 display，保证预览一开就把编辑器收起来。
   */
  function applyPreviewVisibility() {
    if (view) view.dom.style.display = previewing ? 'none' : ''
    if (previewWrap) previewWrap.hidden = !previewing
  }

  function setPreviewing(next) {
    if (next && !canPreview()) return
    previewing = Boolean(next) && canPreview()
    surface.classList.toggle('is-previewing', previewing)
    applyPreviewVisibility()
    if (previewing) refreshPreview()
    else {
      // 目录依附于预览：预览一关，目录跟着收起并熄灭。
      tocVisible = false
      refreshToc()
    }
    renderStatus()
    emit()
  }

  function togglePreview() {
    if (!canPreview()) {
      ctx.toast?.('只有 Markdown 文件支持预览')
      return
    }
    setPreviewing(!previewing)
  }

  function isWorkspaceWritable() {
    const workspace = ctx.workspace?.get?.().workspace
    return workspace ? workspace.writable !== false : false
  }

  function applyReadOnly(next) {
    readOnly = Boolean(next) || !isWorkspaceWritable()
    if (!view) return
    view.dispatch({
      effects: readonlyCompartment.reconfigure([
        EditorState.readOnly.of(readOnly),
        EditorView.editable.of(!readOnly),
      ]),
    })
    emit()
  }

  function updateFromView(update) {
    if (!doc) return
    if (update.docChanged) {
      dirty = view.state.doc.toString() !== savedText
      message = ''
    }
    if (update.docChanged || update.selectionSet) {
      if (previewing && update.docChanged) refreshPreview()
      renderStatus()
      emit()
    }
  }

  function mount() {
    if (view) {
      view.destroy()
      view = null
    }
    // 清掉上一轮挂载留下的预览容器（代码视图 DOM 已随 view.destroy 移除）
    previewWrap = null
    tocEl = null
    previewEl = null
    surface.replaceChildren()
    if (!doc) return
    const extensions = [
      basicSetup,
      wrapCompartment.of(wrap ? EditorView.lineWrapping : []),
      readonlyCompartment.of([
        EditorState.readOnly.of(readOnly),
        EditorView.editable.of(!readOnly),
      ]),
      themeCompartment.of(themeExtensions(theme)),
      EditorView.updateListener.of(updateFromView),
      keymap.of([
        { key: 'Mod-s', preventDefault: true, run: () => { void save(); return true } },
      ]),
      EditorView.theme({
        '&': { height: '100%' },
        '.cm-scroller': { fontFamily: 'var(--font-mono, ui-monospace, SFMono-Regular, Consolas, monospace)' },
      }),
    ]
    if (doc.format === 'md' || doc.format === 'markdown') extensions.push(markdown())
    const state = EditorState.create({ doc: savedText, extensions })
    view = new EditorView({ state, parent: surface })
    element.classList.toggle('is-wrapping', wrap)
    view.scrollDOM.scrollLeft = 0

    previewWrap = document.createElement('div')
    previewWrap.className = 'md-preview-wrap'
    previewWrap.hidden = true

    tocEl = document.createElement('nav')
    tocEl.className = 'md-toc'
    tocEl.setAttribute('aria-label', '标题目录')
    tocEl.hidden = true

    previewEl = document.createElement('article')
    previewEl.className = 'md-preview'
    previewEl.setAttribute('aria-label', 'Markdown 预览')
    previewWrap.append(tocEl, previewEl)
    surface.append(previewWrap)
    tocScrollBound = false

    surface.classList.toggle('is-previewing', previewing && canPreview())
    applyPreviewVisibility()
    if (previewing && canPreview()) {
      refreshPreview()
    }

    requestAnimationFrame(() => view?.requestMeasure())
    emit()
  }

  /** 相对壳工作区根目录的路径，形如「project > README.md」。 */
  function relativeTrail(path) {
    const root = ctx.workspace?.get?.().workspace?.path || ''
    const normalized = String(path || '').replace(/\\/g, '/')
    if (!root) return normalized
    const base = String(root).replace(/\\/g, '/').replace(/\/+$/, '')
    const rel = normalized.toLowerCase().startsWith(base.toLowerCase() + '/')
      ? normalized.slice(base.length + 1)
      : normalized
    const parts = rel.split('/').filter(Boolean)
    const rootName = base.split('/').filter(Boolean).pop()
    return [rootName, ...parts].filter(Boolean).join(' > ')
  }

  function setHeader() {
    if (!doc) return
    title.textContent = doc.name
    meta.textContent = relativeTrail(doc.path)
    meta.title = doc.path
    if (typeof fitHeader === 'function') fitHeader()
  }

  function clearView() {
    if (view) {
      view.destroy()
      view = null
    }
    previewWrap = null
    previewEl = null
    tocEl = null
    tocScrollBound = false
    surface.replaceChildren()
  }

  async function open(file) {
    if (!file?.path) return false
    if (!confirmDiscard()) return false
    try {
      const data = await workspaceApi.readFile(file.path)
      clearView()
      doc = {
        path: data.path,
        name: data.name,
        format: data.format,
        size: data.size,
        version: data.version,
      }
      savedText = data.text
      dirty = false
      saving = false
      message = ''
      readOnly = !isWorkspaceWritable()
      previewing = params.previewByDefault !== false && (doc.format === 'md' || doc.format === 'markdown')
      // 预览/目录/换行属于编辑器自身状态，切换文件不重置；mount 会按当前值恢复。
      setHeader()
      mount()
      onOpen?.(doc)
      return true
    } catch (error) {
      ctx.toast?.(error?.message || '打开文件失败')
      return false
    }
  }

  function confirmDiscard() {
    if (!dirty) return true
    return window.confirm(`“${doc?.name || '当前文件'}”有未保存的修改，确定放弃吗？`)
  }

  async function save() {
    if (!doc || saving || readOnly || !dirty || !view) return
    const text = view.state.doc.toString()
    const baseVersion = doc.version
    saving = true
    message = ''
    emit()
    try {
      const result = await workspaceApi.saveFile(doc.path, text, baseVersion)
      doc.version = result.version
      doc.size = result.size
      savedText = text
      const currentText = view.state.doc.toString()
      dirty = currentText !== savedText
      message = dirty ? '保存后又有修改' : '已保存'
      ctx.toast?.(`已保存 ${doc.name}`)
    } catch (error) {
      if (error?.reason === 'CONFLICT') {
        message = '文件已被外部修改，未保存'
        ctx.toast?.('文件已被外部修改，未保存')
      } else {
        message = '保存失败'
        ctx.toast?.(error?.message || '保存失败')
      }
    } finally {
      saving = false
      emit()
    }
  }

  async function reload() {
    if (!doc || saving || !view) return
    if (!confirmDiscard()) return
    try {
      const data = await workspaceApi.readFile(doc.path)
      doc.version = data.version
      doc.size = data.size
      savedText = data.text
      dirty = false
      message = '已重新载入'
      mount()
      ctx.toast?.('已重新载入磁盘内容')
    } catch (error) {
      ctx.toast?.(error?.message || '重新载入失败')
    }
  }

  function close() {
    if (!doc) return false
    if (!confirmDiscard()) return false
    reset()
    onClose?.()
    return true
  }

  function reset() {
    clearView()
    doc = null
    savedText = ''
    dirty = false
    saving = false
    message = ''
    surface.classList.remove('is-previewing')
    title.textContent = ''
    meta.textContent = ''
    emit()
  }

  function undoEdit() {
    if (view) undo(view)
  }

  function redoEdit() {
    if (view) redo(view)
  }

  function toggleWrap() {
    wrap = !wrap
    view?.dispatch({ effects: wrapCompartment.reconfigure(wrap ? EditorView.lineWrapping : []) })
    element.classList.toggle('is-wrapping', wrap)
    if (view) view.scrollDOM.scrollLeft = 0
    emit()
  }

  function subscribe(listener) {
    listeners.add(listener)
    return () => listeners.delete(listener)
  }

  /** 应用设置页的新参数（字号 / 配色 / 换行），不重建文档、不丢未保存内容。 */
  function applyParams(next = {}) {
    element.style.setProperty('--editor-font-size', `${Number(next.fontSize) || 15}px`)
    const nextTheme = next.theme === 'dark' ? 'dark' : 'light'
    element.classList.toggle('editor-theme-dark', nextTheme === 'dark')
    if (nextTheme !== theme) {
      theme = nextTheme
      view?.dispatch({ effects: themeCompartment.reconfigure(themeExtensions(theme)) })
    }
    const nextWrap = next.wrap !== false
    if (nextWrap !== wrap) {
      wrap = nextWrap
      view?.dispatch({ effects: wrapCompartment.reconfigure(wrap ? EditorView.lineWrapping : []) })
      element.classList.toggle('is-wrapping', wrap)
      if (view) view.scrollDOM.scrollLeft = 0
    }
    if (view) view.requestMeasure()
    emit()
  }

  const host = {
    canSave: () => Boolean(doc && dirty && !readOnly && !saving && view),
    canUndo: () => Boolean(view && undoDepth(view.state) > 0 && !readOnly),
    canRedo: () => Boolean(view && redoDepth(view.state) > 0 && !readOnly),
    canReload: () => Boolean(doc && !saving && view),
    canPreview,
    isPreviewing: () => previewing,
    canToc: () => canPreview(),
    isTocVisible: () => tocVisible,
    toggleToc,
    isWrapEnabled: () => wrap,
    save: () => { void save() },
    reload: () => { void reload() },
    undo: undoEdit,
    redo: redoEdit,
    toggleWrap,
    togglePreview,
    subscribe,
  }

  const toolbar = createEditorToolbar({ host })
  right.append(toolbar.element)

  // 宽度不够时工具条收起，只留一个提示按钮：顶栏永远 55px，不被撑破。
  const overflow = document.createElement('button')
  overflow.type = 'button'
  overflow.className = 'editor-action editor-overflow'
  overflow.hidden = true
  overflow.setAttribute('aria-label', '当前编辑区宽度不够展开')
  overflow.innerHTML = icon('more')

  overflow.addEventListener('click', () => {
    ctx.toast?.('当前编辑区宽度不够展开')
  })

  right.append(overflow)

  function fitHeader() {
    const compact = header.clientWidth < 560
    header.classList.toggle('is-compact', compact)
    overflow.hidden = !compact
  }

  if (typeof ResizeObserver === 'function') {
    new ResizeObserver(fitHeader).observe(header)
  }
  window.addEventListener('resize', fitHeader)
  fitHeader()

  /**
   * 刷新工作区后调用：未修改时如果磁盘内容变了，重新载入；
   * 有未保存修改时不覆盖用户的编辑。
   */
  async function refreshFromDisk() {
    if (!doc) return
    if (dirty) return
    try {
      const data = await workspaceApi.readFile(doc.path)
      if (data.version === doc.version) return
      doc.version = data.version
      doc.size = data.size
      savedText = data.text
      mount()
      ctx.toast?.('文件已在磁盘更新，已重新载入')
    } catch (error) {
      if (error?.reason === 'NOT_FOUND') {
        reset()
        onClose?.()
        ctx.toast?.('文件已不存在')
      }
    }
  }

  return {
    element,
    open,
    close,
    reset,
    save,
    reload,
    confirmDiscard,
    refreshFromDisk,
    setReadonly: applyReadOnly,
    isDirty: () => dirty,
    getDoc: () => (doc ? { ...doc } : null),
    getText: () => (view ? view.state.doc.toString() : ''),
    setToolbar: (ids) => toolbar.setConfig(ids),
    getToolbar: () => toolbar.getConfig(),
    focus: () => view?.focus(),
    measure: () => view?.requestMeasure(),
    togglePreview,
    applyParams,
    isPreviewing: () => previewing,
    subscribe,
    destroy() {
      destroyed = true
      toolbar.destroy()
      clearView()
      listeners.clear()
    },
  }
}
