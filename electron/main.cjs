'use strict'

const fs = require('node:fs')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const {
  app, BrowserWindow, Menu, net, protocol, shell, ipcMain, dialog, screen, clipboard,
} = require('electron')
const { registerWorkspaceIpc } = require('./services/ipc-workspace.cjs')
const { registerLibraryIpc } = require('./services/ipc-library.cjs')
const { registerPromptsIpc } = require('./services/ipc-prompts.cjs')
const { Library } = require('./services/library.cjs')
const { DshWebHost } = require('./services/dsh-web-host.cjs')
const { runtimeInfo, findPackCandidates, installPack } = require('./services/ai-runtime.cjs')
const { DshWorkspaceSync, removeWorkspaceFromDsh, removeWorkspaceSessions, listWorkspacePaths } = require('./services/dsh-workspace-sync.cjs')
const { Settings } = require('./services/settings.cjs')
const { Editors } = require('./services/editors.cjs')
const { listDshSkills } = require('./services/dsh-skills.cjs')
const { AssignmentStore } = require('./services/assignments.cjs')

const APP_ID = 'com.ainote.app'
const DIST = path.join(__dirname, '..', 'dist')
const ICON = path.join(__dirname, 'icon.ico')
const DEV_URL = process.env.AINOTE_DEV_URL || ''
const DEVTOOLS = process.argv.includes('--devtools')

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'app',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
    },
  },
])

let mainWindow = null
let workspaceService = null
let dshHost = null
let settings = null
let editors = null
let editorsRoot = ''

// 主进程异常时把堆栈落到文件，便于排查（Electron 默认弹窗会挡住日志）。
function logFatal(error) {
  try {
    const file = path.join(__dirname, '..', 'main-error.log')
    fs.appendFileSync(file, `[${new Date().toISOString()}] ${error?.stack || error}\n`)
  } catch {
    // 落盘失败时无处可写，只能放弃
  }
  app.exit(1)
}
process.on('uncaughtException', logFatal)
process.on('unhandledRejection', logFatal)
// 启动时恢复的工作区，等页面加载完再推给界面
let pendingWorkspace = null
let sync = null

function registerAppProtocol() {
  protocol.handle('app', (request) => {
    const url = new URL(request.url)
    let pathname = decodeURIComponent(url.pathname)
    if (pathname === '/' || pathname === '') pathname = '/index.html'
    // 配置目录里的编辑器模块（自定义编辑器可按 app://local/editors/<id>/index.js 动态导入）
    if (pathname.startsWith('/editors/') && editorsRoot) {
      const rel = pathname.slice('/editors/'.length)
      const target = path.normalize(path.join(editorsRoot, rel))
      const prefix = editorsRoot.endsWith(path.sep) ? editorsRoot : editorsRoot + path.sep
      if (target !== editorsRoot && target.startsWith(prefix)) {
        const ext = path.extname(target).toLowerCase()
        const mime = ext === '.js' || ext === '.mjs'
          ? 'text/javascript'
          : ext === '.json' ? 'application/json' : ext === '.css' ? 'text/css' : 'application/octet-stream'
        try {
          return new Response(fs.readFileSync(target), { headers: { 'content-type': mime } })
        } catch {
          return new Response('Not found', { status: 404 })
        }
      }
    }
    const filePath = path.normalize(path.join(DIST, pathname))
    const prefix = DIST.endsWith(path.sep) ? DIST : DIST + path.sep
    if (filePath !== DIST && !filePath.startsWith(prefix)) {
      return new Response('Not found', { status: 404 })
    }
    return net.fetch(pathToFileURL(filePath).toString())
  })
}

function createWindow() {
  // 窗口不能超出屏幕可用区：高分屏缩放下 1440 逻辑宽可能比屏幕还宽，右侧会被裁掉。
  const { width: availWidth, height: availHeight } = screen.getPrimaryDisplay().workAreaSize
  const minWidth = Math.min(1100, availWidth)
  const minHeight = Math.min(700, availHeight)
  // 启动时直接使用最小允许尺寸
  const width = minWidth
  const height = minHeight
  const window = new BrowserWindow({
    width,
    height,
    minWidth,
    minHeight,
    center: true,
    show: false,
    frame: true,
    titleBarStyle: 'default',
    thickFrame: true,
    roundedCorners: true,
    backgroundColor: '#f7f9fc',
    title: '模块化 AI 笔记助手',
    icon: fs.existsSync(ICON) ? ICON : undefined,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webviewTag: true,
      spellcheck: false,
    },
  })

  // 只有本机的 DSH 服务能作为 webview 打开。
  window.webContents.on('will-attach-webview', (event, webPreferences, params) => {
    if (!/^http:\/\/127\.0\.0\.1(:\d+)?(\/|$)/.test(params.src || '')) {
      event.preventDefault()
      return
    }
    delete webPreferences.preload
  })

  window.once('ready-to-show', () => {
    window.show()
    if (DEVTOOLS) window.webContents.openDevTools({ mode: 'detach' })
  })

  window.webContents.on('did-finish-load', () => {
    if (pendingWorkspace) {
      window.webContents.send('workspace:opened', pendingWorkspace)
      pendingWorkspace = null
    }
  })

  window.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url)
    return { action: 'deny' }
  })

  window.webContents.on('will-navigate', (event, url) => {
    let allowed = false
    try {
      const target = new URL(url)
      if (target.protocol === 'app:' && target.host === 'local') allowed = true
      if (DEV_URL && target.origin === new URL(DEV_URL).origin) allowed = true
    } catch {
      allowed = false
    }
    if (!allowed) event.preventDefault()
  })

  if (DEV_URL) window.loadURL(DEV_URL)
  else if (fs.existsSync(path.join(DIST, 'index.html'))) window.loadURL('app://local/index.html')
  else window.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent('<h2>请先运行 npm run build</h2>'))

  return window
}

function ok(data) {
  return { ok: true, data }
}

function fail(error) {
  return { ok: false, reason: error?.reason || 'INTERNAL', message: error?.message || String(error) }
}

/**
 * 配置文件目录：设置里「通用 / 工作区 / 技能 / 编辑区」用到的文件都放这里。
 * 旧版本散在 userData 根下的文件首次启动时搬进来，技能目录通过 junction 让 DSH 继续可见。
 */
function prepareConfigLayout(userData) {
  const configDir = path.join(userData, 'config')
  const dshHome = path.join(userData, 'dsh-home')
  const configSkills = path.join(configDir, 'skills')
  const configEditors = path.join(configDir, 'editors')
  fs.mkdirSync(configDir, { recursive: true })
  fs.mkdirSync(configSkills, { recursive: true })
  fs.mkdirSync(configEditors, { recursive: true })
  for (const name of ['settings.json', 'editors.json']) {
    const legacy = path.join(userData, name)
    const target = path.join(configDir, name)
    if (fs.existsSync(legacy) && !fs.existsSync(target)) {
      try {
        fs.renameSync(legacy, target)
      } catch {
        // 迁移失败就继续用老位置，不阻塞启动
      }
    }
  }
  fs.mkdirSync(dshHome, { recursive: true })
  const legacySkills = path.join(dshHome, 'skills')
  let legacyIsLink = false
  try {
    legacyIsLink = fs.lstatSync(legacySkills).isSymbolicLink()
  } catch {
    legacyIsLink = false
  }
  if (!legacyIsLink && fs.existsSync(legacySkills)) {
    for (const entry of fs.readdirSync(legacySkills)) {
      const from = path.join(legacySkills, entry)
      const to = path.join(configSkills, entry)
      if (!fs.existsSync(to)) {
        try {
          fs.renameSync(from, to)
        } catch {
          // 单个条目迁移失败就跳过
        }
      }
    }
    try {
      fs.rmSync(legacySkills, { recursive: true, force: true })
    } catch {
      // 清理旧目录失败忽略
    }
  }
  if (!fs.existsSync(legacySkills)) {
    try {
      fs.symlinkSync(configSkills, legacySkills, 'junction')
    } catch {
      // 建不了 junction 时设置页仍按配置目录读取
    }
  }
  // 内置技能以 DSH 技能目录结构随包提供（electron/builtin/skills/<id>/SKILL.md），
  // 首次运行复制进配置目录；已存在的同名技能不覆盖，用户可自行修改。
  const builtinSkillsDir = path.join(__dirname, 'builtin', 'skills')
  try {
    for (const entry of fs.readdirSync(builtinSkillsDir, { withFileTypes: true })) {
      if (entry.name.startsWith('.')) continue
      const from = path.join(builtinSkillsDir, entry.name)
      const to = path.join(configSkills, entry.name)
      if (fs.existsSync(to)) continue
      try {
        fs.cpSync(from, to, { recursive: true })
      } catch {
        // 单个内置技能复制失败不阻塞启动
      }
    }
  } catch {
    // 没有内置技能目录时忽略
  }
  // 提示词与作业页数据也归到配置目录，旧位置存在时迁过来
  for (const name of ['prompts', 'assignments']) {
    const legacy = path.join(userData, name)
    const target = path.join(configDir, name)
    if (fs.existsSync(legacy) && !fs.existsSync(target)) {
      try {
        fs.renameSync(legacy, target)
      } catch {
        // 迁移失败就继续用老位置，不阻塞启动
      }
    }
  }
  const initPromptFile = path.join(configDir, 'init-prompt.txt')
  if (!fs.existsSync(initPromptFile)) {
    try {
      fs.copyFileSync(path.join(__dirname, 'builtin', 'init-prompt.txt'), initPromptFile)
    } catch {
      // 内置文件缺失时由调用方兜底
    }
  }
  // 内置编辑器：首次运行复制进配置目录的 editors/，之后由用户管理（启用/停用/移除/自定义）。
  // 复制过一次后写标记，用户删除某个编辑器后不会在下次启动时被复活。
  const editorsSeedMarker = path.join(configEditors, '.seeded')
  if (!fs.existsSync(editorsSeedMarker)) {
    try {
      const source = path.join(app.getAppPath(), 'editors')
      for (const entry of fs.readdirSync(source, { withFileTypes: true })) {
        if (!entry.isDirectory() || entry.name.startsWith('.')) continue
        const to = path.join(configEditors, entry.name)
        if (fs.existsSync(to)) continue
        fs.cpSync(path.join(source, entry.name), to, { recursive: true })
      }
      fs.writeFileSync(editorsSeedMarker, '1', 'utf8')
    } catch {
      // 没有内置编辑器源码时忽略，编辑器表为空
    }
  }
  return { configDir, dshHome, configSkills, configEditors, initPromptFile }
}

const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.focus()
  })

  app.whenReady().then(async () => {
    app.setAppUserModelId(APP_ID)
    Menu.setApplicationMenu(null)
    registerAppProtocol()

    const layout = prepareConfigLayout(app.getPath('userData'))
    editorsRoot = layout.configEditors
    settings = new Settings(path.join(layout.configDir, 'settings.json'))
    editors = new Editors({
      dir: layout.configEditors,
      stateFile: path.join(layout.configDir, 'editors.json'),
    })
    ipcMain.handle('editors:list', async () => ok(editors.list()))
    ipcMain.handle('editors:setEnabled', async (_event, payload) => {
      try {
        const result = editors.setEnabled(payload?.id, Boolean(payload?.enabled))
        syncSupportedFiles()
        return ok(result)
      } catch (error) {
        return fail(error)
      }
    })
    ipcMain.handle('editors:updateParams', async (_event, payload) => {
      try {
        const result = editors.updateParams(payload?.id, payload?.params || {})
        syncSupportedFiles()
        return ok(result)
      } catch (error) {
        return fail(error)
      }
    })
    ipcMain.handle('editors:remove', async (_event, payload) => {
      try {
        const result = editors.remove(payload?.id)
        syncSupportedFiles()
        return ok(result)
      } catch (error) {
        return fail(error)
      }
    })
    const supportedFilesPath = path.join(layout.configDir, 'supported-files.json')
    function syncSupportedFiles() {
      const table = editors.list()
      const files = []
      for (const editor of table.editors) {
        if (!editor.enabled) continue
        for (const ext of editor.types || []) {
          files.push({ type: String(ext).replace(/^\./, ''), editor: editor.name })
        }
      }
      const text = JSON.stringify({ version: 1, files }, null, 2)
      let old = ''
      try {
        old = fs.readFileSync(supportedFilesPath, 'utf8')
      } catch {
        old = ''
      }
      if (old !== text) fs.writeFileSync(supportedFilesPath, text, 'utf8')
      return { path: supportedFilesPath, files }
    }
    syncSupportedFiles()
    ipcMain.handle('app:initConfig', async () => {
      const sync = syncSupportedFiles()
      let fixedPrompt = ''
      try {
        fixedPrompt = fs.readFileSync(layout.initPromptFile, 'utf8')
      } catch {
        fixedPrompt = ''
      }
      return ok({
        fixedPrompt,
        fixedPromptPath: layout.initPromptFile,
        supportedFilesPath: sync.path,
        supportedFiles: sync.files,
      })
    })
    dshHost = new DshWebHost({
      settings,
      envHome: layout.dshHome,
      userData: app.getPath('userData'),
    })
    {
      const known = listWorkspacePaths(dshHost.envHome)
      const list = Array.isArray(settings.get().workspaces) ? [...settings.get().workspaces] : []
      for (const item of known) {
        if (!list.some((entry) => entry?.path && path.resolve(entry.path) === path.resolve(item.path))) {
          list.push({ path: item.path, name: item.name, addedAt: new Date().toISOString() })
        }
      }
      settings.save({ workspaces: list })
    }
    dshHost.onChange((status) => {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('dsh:status', status)
      // DSH 就绪后稍等片刻再读：它启动时还会自己恢复会话，
      // 立即读容易先拿到上一个工作区、随后又跳一次。
      if (status?.state === 'ready') {
        setTimeout(() => sync?.pullOnce(true), 1500)
      }
    })

    /**
     * 跟随 DSH 的工作区：只切换壳这一侧（文件树/编辑区），不重启 DSH，
     * 避免"壳切 → DSH 重启 → 又改变工作区"的回环。
     */
    /** 把工作区记进“设置-工作区”的工作区目录（去重，最新在前）。 */
    const rememberWorkspace = (info) => {
      if (!info?.path) return
      const list = Array.isArray(settings.get().workspaces) ? [...settings.get().workspaces] : []
      const normalized = path.resolve(info.path)
      const index = list.findIndex((item) => item?.path && path.resolve(item.path) === normalized)
      const entry = {
        path: normalized,
        name: info.name || path.basename(normalized) || normalized,
        addedAt: new Date().toISOString(),
      }
      if (index >= 0) list[index] = { ...list[index], ...entry, addedAt: list[index].addedAt || entry.addedAt }
      else list.unshift(entry)
      settings.save({ workspaces: list })
    }

    const followWorkspace = async (target) => {
      if (!target || !workspaceService || !fs.existsSync(target)) return
      rememberWorkspace({ path: target, name: path.basename(target) })
      if (workspaceService.root === target) return
      try {
        pendingWorkspace = await workspaceService.open(target, { init: true })
        settings.save({ workspace: target })
        rememberWorkspace(pendingWorkspace)
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('workspace:opened', pendingWorkspace)
        }
        console.log('[main] follow dsh workspace ->', target)
      } catch (error) {
        console.error('[main] follow dsh workspace failed:', error?.message || error)
      }
    }

    sync = new DshWorkspaceSync({
      homeDir: dshHost.envHome,
      onWorkspace: (target) => { void followWorkspace(target) },
    })
    sync.start()

    ipcMain.handle('settings:load', async () => ok(settings.get()))
    ipcMain.handle('settings:save', async (_event, patch) => {
      return ok(settings.save(patch || {}))
    })
    ipcMain.handle('settings:pickWorkspace', async () => {
      const window = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null
      const options = { title: '选择工作区文件夹', properties: ['openDirectory'] }
      const result = window
        ? await dialog.showOpenDialog(window, options)
        : await dialog.showOpenDialog(options)
      if (result.canceled || !result.filePaths[0]) return ok({ canceled: true })
      return ok({ canceled: false, path: result.filePaths[0] })
    })

    ipcMain.handle('dsh:start', async () => {
      try {
        return ok(await dshHost.start())
      } catch (error) {
        return fail(error)
      }
    })
    ipcMain.handle('dsh:stop', async () => ok(dshHost.stop() || { state: 'stopped' }))
    ipcMain.handle('dsh:state', async () => ok(dshHost.status))
    ipcMain.handle('dsh:runtime', async () => ok(runtimeInfo(app.getPath('userData'))))
    ipcMain.handle('dsh:pickPack', async () => {
      const window = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null
      const options = {
        title: '选择 AI 组件包',
        properties: ['openFile'],
        filters: [{ name: 'AI 组件包（*.7z）', extensions: ['7z'] }],
      }
      const result = window
        ? await dialog.showOpenDialog(window, options)
        : await dialog.showOpenDialog(options)
      if (result.canceled || !result.filePaths[0]) return ok({ canceled: true })
      return ok({ canceled: false, path: result.filePaths[0] })
    })
    ipcMain.handle('dsh:installPack', async (_event, payload) => {
      try {
        const userData = app.getPath('userData')
        // 兼容三种传参：纯路径字符串、{ path }，以及旧版双重包装 { path: { path } }
        const raw = typeof payload === 'string'
          ? payload
          : typeof payload?.path === 'string'
            ? payload.path
            : typeof payload?.path?.path === 'string'
              ? payload.path.path
              : ''
        const chosen = raw || (findPackCandidates(userData)[0]?.path || '')
        if (!chosen) {
          return { ok: false, reason: 'NO_PACK', message: '没有找到 AI 组件包，请先选择组件包文件' }
        }
        const installed = await installPack(chosen, userData)
        dshHost.restart().catch(() => {})
        return ok(installed)
      } catch (error) {
        return fail(error)
      }
    })
    ipcMain.handle('dsh:skills', async () => ok(listDshSkills(layout.dshHome, layout.configSkills)))

    ipcMain.handle('app:openConfigDir', async () => {
      const dir = layout.configDir
      const error = await shell.openPath(dir)
      return error ? { ok: false, reason: 'OPEN_FAILED', message: error } : ok({ path: dir })
    })
    // 只在文件管理器里定位当前工作区里的文件，不执行、不打开。
    ipcMain.handle('app:showInFolder', async (_event, payload) => {
      const raw = typeof payload?.path === 'string' ? payload.path.trim() : ''
      if (!raw) return { ok: false, reason: 'INVALID_INPUT', message: '缺少文件路径' }
      const root = workspaceService?.current?.path
      if (!root) return { ok: false, reason: 'NO_WORKSPACE', message: '请先打开工作区' }
      const target = path.resolve(root, raw)
      const relative = path.relative(root, target)
      if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
        return { ok: false, reason: 'FORBIDDEN', message: '只能定位当前工作区里的文件' }
      }
      shell.showItemInFolder(target)
      return ok({ path: target })
    })

    const library = new Library({
      dir: path.join(app.getPath('userData'), 'library'),
      builtinDir: path.join(__dirname, 'builtin'),
      isReferenced: async (id) => {
        if (!workspaceService?.current) return []
        const { enabled } = await workspaceService.readSkillRecord()
        return enabled.some((item) => item.id === id) ? [workspaceService.current.path] : []
      },
    })
    registerLibraryIpc({ ipcMain, library })
    registerPromptsIpc(path.join(layout.configDir, 'prompts'))
    const assignments = new AssignmentStore({
      dir: path.join(layout.configDir, 'assignments'),
      builtinDir: path.join(__dirname, 'builtin'),
    })
    assignments.ensure()
    assignments.onChange = () => {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('assignments:changed')
    }
    assignments.startWatching()
    ipcMain.handle('assignments:list', async () => ok(assignments.refresh()))
    ipcMain.handle('assignments:create', async (_event, payload) => {
      try {
        const item = assignments.create(payload?.patch || {})
        return item ? ok(item) : { ok: false, reason: 'INVALID_INPUT', message: '作业名称不能为空' }
      } catch (error) {
        return fail(error)
      }
    })
    ipcMain.handle('assignments:info', async () => ok(assignments.info()))
    ipcMain.handle('assignments:update', async (_event, payload) => {
      try {
        const item = assignments.update(payload?.id, payload?.patch || {})
        return item ? ok(item) : { ok: false, reason: 'NOT_FOUND', message: '作业不存在' }
      } catch (error) {
        return fail(error)
      }
    })
    ipcMain.handle('assignments:status', async (_event, payload) => {
      try {
        const item = assignments.setStatus(payload?.id, payload?.status)
        return item ? ok(item) : { ok: false, reason: 'NOT_FOUND', message: '作业不存在或状态无效' }
      } catch (error) {
        return fail(error)
      }
    })
    ipcMain.handle('assignments:remove', async (_event, payload) => {
      try {
        return assignments.remove(String(payload?.id || '')) ? ok(true) : { ok: false, reason: 'NOT_FOUND', message: '作业不存在' }
      } catch (error) {
        return fail(error)
      }
    })
    ipcMain.handle('workspace:current', () => ({ ok: true, data: pendingWorkspace }))

    workspaceService = registerWorkspaceIpc({
      ipcMain,
      getWindow: () => (mainWindow && !mainWindow.isDestroyed() ? mainWindow : null),
      getLibrary: () => library,
      onOpened: (data) => {
        settings.save({ workspace: data.path })
        rememberWorkspace(data)
        // 工作区以 DSH 为准：壳切换文件夹时不再重启 DSH，避免双方互相覆盖。
      },
    })

    ipcMain.handle('workspace:remove', async (_event, payload) => {
      try {
        const target = path.resolve(String(payload?.path || ''))
        if (!target || path.dirname(target) === target) {
          return { ok: false, reason: 'INVALID_INPUT', message: '无效的工作区路径' }
        }
        const list = Array.isArray(settings.get().workspaces) ? settings.get().workspaces : []
        const found = list.find((item) => item?.path && path.resolve(item.path) === target)
        if (!found) return { ok: false, reason: 'NOT_FOUND', message: '工作区不在列表中' }
        if (workspaceService?.root === target) {
          await workspaceService.close().catch(() => {})
          pendingWorkspace = null
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('workspace:closed', { path: target })
          }
        }
        // 先停掉 DSH：它在运行时内存里持有工作区表，退出时可能把旧表写回磁盘。
        const dshWasRunning = Boolean(dshHost && ['ready', 'starting'].includes(dshHost.status?.state))
        if (dshWasRunning) await dshHost.stopAndWait()
        fs.rmSync(target, { recursive: true, force: true })
        const next = list.filter((item) => !item?.path || path.resolve(item.path) !== target)
        settings.save({ workspaces: next, workspace: settings.get().workspace === target ? '' : settings.get().workspace })
        removeWorkspaceFromDsh(dshHost?.envHome, target)
        removeWorkspaceSessions(dshHost?.envHome, target)
        // 文件改完后重启 DSH，让它按新的工作区表重新加载，右侧 AI 区同步。
        if (dshWasRunning) dshHost.start().catch(() => {})
        return ok(settings.get().workspaces)
      } catch (error) {
        return fail(error)
      }
    })

    ipcMain.handle('app:copyText', async (_event, payload) => {
      const text = typeof payload?.text === 'string' ? payload.text : ''
      if (!text) return { ok: false, reason: 'INVALID_INPUT', message: '没有可复制的内容' }
      clipboard.writeText(text)
      return ok({ copied: true })
    })

    ipcMain.handle('app:pickFiles', async () => {
      try {
        const result = await dialog.showOpenDialog(mainWindow, {
          title: '选择文件',
          properties: ['openFile', 'multiSelections'],
        })
        if (result.canceled) return ok([])
        return ok(result.filePaths)
      } catch (error) {
        return fail(error)
      }
    })

    const saved = settings.get().workspace
    if (saved && fs.existsSync(saved)) {
      // 启动时恢复上次的工作区只读取，不初始化；真正的初始化交给跟随 DSH 时做。
      pendingWorkspace = await workspaceService.open(saved, { init: false }).catch(() => null)
    }
    dshHost.start().catch(() => {})
    mainWindow = createWindow()

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) mainWindow = createWindow()
    })
  })
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

app.on('before-quit', () => {
  dshHost?.stop()
})
