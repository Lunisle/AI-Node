import { createActivityRail } from '../components/ActivityRail.js'
import { createExplorerPanel } from '../components/ExplorerPanel.js'
import { createToast } from '../components/ui/toast.js'
import { openSettingsDialog } from '../dialogs/SettingsDialog.js'
import { createPromptPanel } from './promptPanel.js'
import { create as createAssignmentsPage } from '../pages/AssignmentsPage.js'
import { appApi, assignments as assignmentsApi, settings as settingsApi, workspace as workspaceApi } from '../services/api.js'
import { buildInitPrompt } from '../services/initPrompt.js'
import { rememberWorkspace } from '../services/workspaces.js'
import * as WorkspacePage from '../pages/WorkspacePage.js'

/**
 * 应用外壳：左侧导航条 + 一个首页（文件树 / 中列 / AI 区）。
 *
 * 导航条四个入口对应三块区域与两种中列：
 * - 文件树：点亮与展开分离，空间不够时灯不灭、栏自动收起；
 * - AI 聊天：同上，可最大化占满整窗；
 * - 提示词：中列在「编辑区 ⇄ 提示词区」之间切换；
 * - 作业：从右侧滑出独立面板，不占中列。
 *
 * 页面内容由 WorkspacePage 负责；本文件只管布局、宽度、开合状态与工作区流程。
 */

const STORAGE_KEY = 'ainote.home.layout.v1'
const DEFAULTS = { explorer: 240, chat: 320 }
// 只有下限，没有上限：上限由"给编辑区留下最小宽度"动态算出。
const MIN_WIDTH = { explorer: 180, center: 265, chat: 280 }
const AUTO_COLLAPSE_WIDTH = 1180
const COMPACT_WIDTH = 680
const GUTTER_WIDTH = 6

const narrowQuery = window.matchMedia(`(max-width: ${AUTO_COLLAPSE_WIDTH}px)`)
const compactQuery = window.matchMedia(`(max-width: ${COMPACT_WIDTH}px)`)

function bounded(value, min, fallback) {
  return Number.isFinite(value) ? Math.max(min, value) : fallback
}

function loadLayout() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}')
    return {
      explorer: bounded(saved.explorer, MIN_WIDTH.explorer, DEFAULTS.explorer),
      chat: bounded(saved.chat, MIN_WIDTH.chat, DEFAULTS.chat),
      center: saved.center === 'prompts' ? 'prompts' : 'editor',
    }
  } catch {
    return { ...DEFAULTS, center: 'editor' }
  }
}

function saveLayout(state) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state))
  } catch {
    // 存储不可用时只影响下次启动的宽度记忆
  }
}

function createGutter(side, label) {
  const gutter = document.createElement('div')
  gutter.className = `panel-gutter ${side}-gutter`
  gutter.dataset.gutter = side
  gutter.setAttribute('role', 'separator')
  gutter.setAttribute('aria-label', label)
  gutter.setAttribute('aria-orientation', 'vertical')
  gutter.tabIndex = 0
  return gutter
}

export function mountApp(root) {
  if (!root) throw new Error('Missing app root')

  const layoutPrefs = loadLayout()
  const toast = createToast()
  const windows = { explorer: layoutPrefs.explorer, chat: layoutPrefs.chat }

  // 点亮（active）与展开（shown）是两件事：shown 优先看用户意图，再按空间自适应。
  const view = {
    active: 'ai',
    page: 'home',
    center: layoutPrefs.center,
    treeOverride: null,
    aiOverride: null,
    aiMax: false,
    drawerOpen: false,
    compact: compactQuery.matches,
    shown: { explorer: false, ai: false },
  }

  const workspaceState = { workspace: null, file: null, loading: false }
  const listeners = new Set()

  function publishWorkspace(patch) {
    Object.assign(workspaceState, patch)
    for (const listener of listeners) {
      try {
        listener(workspaceState)
      } catch (error) {
        console.error(error)
      }
    }
  }

  function subscribeWorkspace(listener) {
    listeners.add(listener)
    listener(workspaceState)
    return () => listeners.delete(listener)
  }

  root.textContent = ''
  const shell = document.createElement('div')
  shell.className = 'app-shell'

  const layout = document.createElement('div')
  layout.className = 'workspace-layout'

  const explorer = createExplorerPanel({
    onOpenFolder: () => { void openFolder() },
    onOpenFile: (file) => { void openFile(file) },
    onRefresh: () => { void refreshWorkspace() },
    toast: (message) => toast.show(message),
  })
  const explorerGutter = createGutter('explorer', '调整文件树宽度')
  const centerHost = document.createElement('main')
  centerHost.className = 'center-host'
  const rightGutter = createGutter('right', '调整 AI 区宽度')
  const rightHost = document.createElement('aside')
  rightHost.className = 'right-host'

  layout.append(explorer.element, explorerGutter, centerHost, rightGutter, rightHost)

  const ctx = {
    toast: (message) => toast.show(message),
    openSettings: (page) => openSettings(page),
    workspace: {
      get: () => workspaceState,
      subscribe: subscribeWorkspace,
      openFolder,
      openFile,
      refresh: refreshWorkspace,
      closeFile: () => {
        explorer.setSelected(null)
        publishWorkspace({ file: null })
      },
    },
  }

  const page = WorkspacePage.create(ctx)
  const chat = page.chat
  centerHost.append(page.center)

  const prompts = createPromptPanel({
    toast: (message) => toast.show(message),
    inject: (text) => chat.setPrompt(text),
  })
  prompts.element.hidden = true
  centerHost.append(prompts.element)

  rightHost.append(chat.element)

  const assignmentsPage = createAssignmentsPage({ toast, setRightVisible: () => {}, getWorkspace: () => workspaceState.workspace })
  const assignmentsHost = document.createElement('section')
  assignmentsHost.className = 'assignments-host'
  assignmentsHost.hidden = true
  assignmentsHost.append(assignmentsPage.center)

  const drawer = {
    element: assignmentsHost,
    setOpen(open) {
      assignmentsHost.hidden = !open
      if (open) assignmentsPage.onEnter()
    },
    refresh() {},
  }
  layout.append(drawer.element)

  const rail = createActivityRail({
    onSelect: selectEntry,
    onOpenSettings: () => openSettings('general'),
  })

  shell.append(rail.element, layout)
  root.append(shell, toast.element)

  function entryShown(id) {
    if (id === 'explorer') return view.shown.explorer
    if (id === 'ai') return view.shown.ai
    if (id === 'prompts') return view.center === 'prompts'
    return view.page === 'assignments'
  }

  // 统一规则：
  //  1. 作业入口只负责翻页，不改首页布局；
  //  2. 在作业页点其余入口 = 先回首页，再执行该入口；
  //  3. 最大化只拦"首页里的展开动作"，所以作业页 → 首页照常发生，
  //     只是展开被拦下并提示，停在最大化下的首页。
  function selectEntry(id) {
    const onAssignments = view.page === 'assignments'
    view.active = id

    if (id === 'assignments') {
      view.page = onAssignments ? 'home' : 'assignments'
      applyLayout()
      return
    }

    if (onAssignments) view.page = 'home'

    if (view.aiMax) {
      toast.show('请先关闭最大化')
      applyLayout()
      return
    }

    if (id === 'explorer') view.treeOverride = !view.shown.explorer
    else if (id === 'ai') view.aiOverride = !view.shown.ai
    else if (id === 'prompts') view.center = view.center === 'prompts' ? 'editor' : 'prompts'
    applyLayout()
  }

  function autoShown(kind) {
    if (view.compact) return false
    if (kind === 'explorer') return false
    return false
  }

  function resolveShown() {
    view.shown.explorer = view.aiMax
      ? false
      : (view.treeOverride ?? autoShown('explorer'))
    view.shown.ai = view.aiMax ? true : (view.aiOverride ?? autoShown('ai'))
    if (view.aiMax) view.shown.explorer = false
  }

  // 三个区只有最小宽度：窗口不够时先收右侧 AI，再收文件树；编辑区永不隐藏。
  let _avail = 0
  function viewportWidth() {
    return Math.max(0, document.documentElement.clientWidth - (rail?.element?.offsetWidth || 60))
  }

  function fitZones(showTree, showAi) {
    const avail = viewportWidth()
    let tree = showTree
    let ai = showAi
    while (tree && ai && avail < MIN_WIDTH.explorer + MIN_WIDTH.center + MIN_WIDTH.chat + GUTTER_WIDTH * 2) ai = false
    while (tree && avail < MIN_WIDTH.explorer + MIN_WIDTH.center + GUTTER_WIDTH) tree = false
    return { tree, ai, avail }
  }

  function zoneMax(side, tree, ai, avail) {
    const others = (tree ? MIN_WIDTH.explorer + GUTTER_WIDTH : 0) + (ai ? MIN_WIDTH.chat + GUTTER_WIDTH : 0)
    const own = side === 'explorer' ? (tree ? MIN_WIDTH.explorer + GUTTER_WIDTH : 0) : (ai ? MIN_WIDTH.chat + GUTTER_WIDTH : 0)
    return Math.max(side === 'explorer' ? MIN_WIDTH.explorer : MIN_WIDTH.chat, avail - MIN_WIDTH.center - others + own - GUTTER_WIDTH * 0)
  }

  function applyLayout() {
    resolveShown()
    const fitted = fitZones(view.shown.explorer && !view.aiMax, view.shown.ai)
    const showTree = fitted.tree
    const showAi = fitted.ai
    const centerMode = view.center

    layout.classList.toggle('is-tree-hidden', !showTree)
    layout.classList.toggle('is-ai-hidden', !showAi)
    layout.classList.toggle('is-ai-max', view.aiMax)
    layout.classList.toggle('is-compact', view.compact)
    layout.classList.toggle('is-page-assignments', view.page === 'assignments')

    page.center.hidden = centerMode !== 'editor'
    prompts.element.hidden = centerMode !== 'prompts'
    drawer.setOpen(view.page === 'assignments')

    const columns = []
    if (!view.aiMax) {
      const gutters = (showTree ? GUTTER_WIDTH : 0) + (showAi ? GUTTER_WIDTH : 0)
      let tw = showTree ? windows.explorer : 0
      let aw = showAi ? windows.chat : 0
      const slack = () => fitted.avail - tw - aw - gutters - MIN_WIDTH.center
      if (slack() < 0 && showTree) tw = Math.max(MIN_WIDTH.explorer, tw + slack())
      if (slack() < 0 && showAi) aw = Math.max(MIN_WIDTH.chat, aw + slack())
      if (slack() < 0 && showTree) tw = Math.max(0, tw + slack())
      if (showTree) columns.push(`${tw}px`, `${GUTTER_WIDTH}px`)
      columns.push('minmax(0, 1fr)')
      if (showAi) columns.push(`${GUTTER_WIDTH}px`, `${aw}px`)
    } else {
      columns.push('minmax(0, 1fr)')
    }
    layout.style.gridTemplateColumns = view.page === 'assignments' ? '1fr' : columns.join(' ')

    const home = view.page !== 'assignments'
    const maxButton = chat.element.querySelector('[data-action="maximize"]')
    if (maxButton) {
      maxButton.setAttribute('aria-pressed', String(view.aiMax))
      maxButton.title = view.aiMax ? '退出最大化 AI 区（关闭后可使用文件树/提示词/作业）' : '最大化 AI 区'
    }
    rail.setLit({
      explorer: home && showTree,
      ai: home && showAi,
      prompts: home && centerMode === 'prompts',
      assignments: !home,
    })
    rail.setExpanded?.({
      explorer: home && showTree,
      ai: home && showAi,
      prompts: home && centerMode === 'prompts',
      assignments: !home,
    })
    saveLayout({ explorer: windows.explorer, chat: windows.chat, center: view.center })
  }

  function toggleMaximize() {
    view.aiMax = !view.aiMax
    if (!view.aiMax) {
      view.active = 'ai'
      view.aiOverride = true
    }
    applyLayout()
  }

  function applyWorkspace(data) {
    ctx.editor?.reset()
    explorer.setWorkspace(data)
    rememberWorkspace({ path: data.path, name: data.name })
    publishWorkspace({ workspace: data, file: null })
    drawer.refresh()
    if (data.created) void sendWorkspaceInitPrompt(data)
  }

  async function sendWorkspaceInitPrompt() {
    try {
      const [saved, info, config] = await Promise.all([
        settingsApi.load(),
        assignmentsApi.info().catch(() => null),
        appApi.initConfig().catch(() => null),
      ])
      const text = buildInitPrompt({
        persona: saved?.general?.initPersona,
        fixedPrompt: config?.fixedPrompt,
        protocolPath: info?.protocolPath,
        supportedFilesPath: config?.supportedFilesPath,
        supportedFiles: config?.supportedFiles,
      })
      const sent = await chat.sendPrompt(text)
      if (!sent) toast.show('初始化提示词未能发送到 AI，请检查 AI 服务')
    } catch (error) {
      toast.show(error?.message || '初始化提示词发送失败')
    }
  }

  async function openFolder() {
    if (workspaceState.loading) return
    if (ctx.editor && !ctx.editor.confirmDiscard()) return
    publishWorkspace({ loading: true })
    try {
      const data = await workspaceApi.open()
      if (!data || data.canceled) return
      applyWorkspace(data)
      toast.show(`已${data.created ? '创建' : '打开'}工作区 ${data.name}`)
    } catch (error) {
      toast.show(error?.message || '打开工作区失败')
    } finally {
      publishWorkspace({ loading: false })
    }
  }

  async function openWorkspacePath(targetPath) {
    if (!targetPath || workspaceState.loading) return false
    if (ctx.editor && !ctx.editor.confirmDiscard()) return false
    publishWorkspace({ loading: true })
    try {
      const data = await workspaceApi.openPath(targetPath)
      if (!data || data.canceled) return false
      applyWorkspace(data)
      toast.show(`已打开工作区 ${data.name}`)
      return true
    } catch (error) {
      toast.show(error?.message || '打开工作区失败')
      return false
    } finally {
      publishWorkspace({ loading: false })
    }
  }

  async function openFile(file) {
    // 最大化时编辑区不在，避免"点了文件什么也没发生"。
    if (view.aiMax) {
      toast.show('请先关闭最大化')
      return
    }
    if (!file?.path || !ctx.editor) return
    const opened = await ctx.editor.open(file)
    if (!opened) {
      // 打开失败（读盘失败/不支持等）：树上的选中恢复到当前真正打开的文件
      const currentDoc = ctx.editor.getDoc?.()
      explorer.setSelected(currentDoc?.path || null)
      return
    }
    const doc = ctx.editor.getDoc()
    explorer.setSelected(doc.path)
    // 打开的是文件（.md 等）而不是文件夹：提示词区让位，切回编辑区显示该文件。
    if (view.center === 'prompts') view.center = 'editor'
    view.active = 'explorer'
    applyLayout()
    publishWorkspace({ file: doc })
  }

  async function refreshWorkspace() {
    const current = workspaceState.workspace
    if (!current) return
    try {
      const data = await workspaceApi.openPath(current.path)
      explorer.setWorkspace(data, { preserveExpanded: true })
      if (workspaceState.file) explorer.setSelected(workspaceState.file.path)
      publishWorkspace({ workspace: data })
      await ctx.editor?.refreshFromDisk()
      drawer.refresh()
      toast.show('已刷新工作区')
    } catch (error) {
      toast.show(error?.message || '刷新失败')
    }
  }

  function openSettings(category = 'general') {
    openSettingsDialog({
      page: category,
      toast: (message) => toast.show(message),
      onOpenWorkspace: (targetPath) => openWorkspacePath(targetPath),
      onPickWorkspace: () => { void openFolder() },
      getWorkspace: () => workspaceState.workspace,
      onClosed: () => {},
    })
  }

  function attachGutter(gutter, side) {
    gutter.addEventListener('pointerdown', (event) => {
      if (event.button !== 0 || view.compact) return
      if (side === 'explorer' && !view.shown.explorer) return
      if (side === 'right' && !view.shown.ai) return
      event.preventDefault()
      const startX = event.clientX
      const startWidth = side === 'explorer' ? windows.explorer : windows.chat
      gutter.setPointerCapture(event.pointerId)
      gutter.classList.add('is-dragging')
      const move = (moveEvent) => {
        const delta = moveEvent.clientX - startX
        const avail = viewportWidth()
        if (side === 'explorer') {
          const next = startWidth + delta
          // 拖到最小宽度以下 = 视为收起（与再点一次图标等价）。
          if (next < MIN_WIDTH.explorer) { cancelDrag(); return }
          const aiOn = view.shown.ai && !view.aiMax
          const aiWidth = aiOn ? windows.chat + GUTTER_WIDTH : 0
          const max = Math.max(MIN_WIDTH.explorer, avail - MIN_WIDTH.center - aiWidth - GUTTER_WIDTH)
          windows.explorer = Math.min(next, max)
        } else {
          const next = startWidth - delta
          if (next < MIN_WIDTH.chat) { cancelDrag(); return }
          const treeOn = view.shown.explorer && !view.aiMax
          const treeWidth = treeOn ? windows.explorer + GUTTER_WIDTH : 0
          const max = Math.max(MIN_WIDTH.chat, avail - MIN_WIDTH.center - treeWidth - GUTTER_WIDTH)
          windows.chat = Math.min(next, max)
        }
        applyLayout()
      }
      const finish = () => {
        gutter.removeEventListener('pointermove', move)
        gutter.removeEventListener('pointerup', finish)
        gutter.removeEventListener('pointercancel', finish)
        gutter.classList.remove('is-dragging')
      }
      const cancelDrag = () => {
        if (side === 'explorer') view.treeOverride = false
        else view.aiOverride = false
        applyLayout()
        finish()
      }
      gutter.addEventListener('pointermove', move)
      gutter.addEventListener('pointerup', finish)
      gutter.addEventListener('pointercancel', finish)
    })
  }

  attachGutter(explorerGutter, 'explorer')
  attachGutter(rightGutter, 'right')

  chat.element.addEventListener('ainote:toggle-max', () => toggleMaximize())


  compactQuery.addEventListener('change', () => {
    view.compact = compactQuery.matches
    applyLayout()
  })
  window.addEventListener('resize', applyLayout)

  // 主进程恢复上次工作区后，把数据补推给界面；后续手动打开也走同一个入口。
  workspaceApi.onOpened?.((data) => {
    if (data?.path) applyWorkspace(data)
  })
  workspaceApi.onClosed?.((data) => {
    if (!workspaceState.workspace) return
    if (data?.path && workspaceState.workspace.path !== data.path) return
    ctx.editor?.reset()
    explorer.setWorkspace(null)
    publishWorkspace({ workspace: null, file: null })
  })

  // 渲染层刷新（或壳重启后重新载入）时，主动向主进程要一次当前工作区。
  void (async () => {
    const saved = await workspaceApi.current().catch(() => null)
    if (saved?.path && !workspaceState.workspace) applyWorkspace(saved)
  })()

  applyLayout()
}
