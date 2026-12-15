'use strict'

const fs = require('node:fs')
const path = require('node:path')

/**
 * 读取并监听 DSH 自己维护的"当前工作区"。
 *
 * DSH 里能看到的"工作区"有两个来源，优先级从高到低：
 *   1. 最新一次会话记录的 cwd：
 *      <DSH_HOME>/storages/session_projcache/sessions/*.json → record.identity.cwd
 *      界面右上角/输入框上方显示的就是它，用户真正在用的是它。
 *   2. 工作区表里 updatedAt 最新的一条：
 *      <DSH_HOME>/storages/workspace.json → tables.workspaces[id].path
 *   3. global.defaultWorkspaceId（只是新建会话的默认值，最后兜底）。
 *
 * 壳只做两件事：启动后读一次；相关文件被 DSH 重写时再读一次（去抖）。
 */
class DshWorkspaceSync {
  constructor({ homeDir, onWorkspace, debounce = 300 }) {
    this.homeDir = homeDir
    this.onWorkspace = onWorkspace
    this.debounce = debounce
    this.watchers = []
    this.timer = null
    this.lastPath = ''
    this.lastSelected = null
    this.stopped = true
  }

  get file() {
    return path.join(this.homeDir, 'storages', 'workspace.json')
  }

  get sessionsDir() {
    return path.join(this.homeDir, 'storages', 'session_projcache', 'sessions')
  }

  /** 最新会话记录里的 cwd；没有会话时返回 null。 */
  readLatestSessionCwd() {
    try {
      const files = fs
        .readdirSync(this.sessionsDir)
        .filter((name) => name.endsWith('.json'))
        .map((name) => {
          const full = path.join(this.sessionsDir, name)
          const stat = fs.statSync(full)
          return { full, at: stat.mtimeMs }
        })
        .sort((a, b) => b.at - a.at)

      for (const item of files) {
        try {
          const data = JSON.parse(fs.readFileSync(item.full, 'utf8'))
          const cwd = data?.record?.identity?.cwd
          if (typeof cwd === 'string' && cwd) {
            this.lastSelected = { source: 'session', id: path.basename(item.full, '.json'), title: '', at: item.at }
            return path.resolve(cwd)
          }
        } catch {
          // 单条记录损坏就跳过，继续看下一条
        }
      }
      return null
    } catch {
      return null
    }
  }

  /** 工作区表里 updatedAt 最新的一条；没有则回退 defaultWorkspaceId。 */
  readWorkspaceTable() {
    try {
      const data = JSON.parse(fs.readFileSync(this.file, 'utf8'))
      const table = data?.tables?.workspaces || {}
      const entries = Object.entries(table).filter(([, value]) => typeof value?.path === 'string' && value.path)
      if (entries.length === 0) return null

      const latest = entries
        .map(([id, value]) => ({ id, value, at: Date.parse(value.updatedAt || value.createdAt || 0) || 0 }))
        .sort((a, b) => b.at - a.at)[0]

      const fallbackId = data?.global?.defaultWorkspaceId
      const chosen = latest || (table[fallbackId] ? { id: fallbackId, value: table[fallbackId] } : null)
      if (!chosen) return null

      this.lastSelected = { source: 'table', id: chosen.id, title: chosen.value.title || '', at: chosen.at || 0 }
      return path.resolve(chosen.value.path)
    } catch {
      return null
    }
  }

  readSelected() {
    return this.readLatestSessionCwd() || this.readWorkspaceTable()
  }

  /** 读一次，变化时才回调（force 时也只在值不同的时候回调由调用方决定）。 */
  pullOnce(force = false) {
    const target = this.readSelected()
    if (!target) return null
    if (!force && target === this.lastPath) return target
    this.lastPath = target
    console.log('[dsh-sync] selected', this.lastSelected?.source || '-', '->', target)
    try {
      this.onWorkspace(target)
    } catch (error) {
      console.error('[dsh-sync] onWorkspace failed:', error)
    }
    return target
  }

  start() {
    if (!this.stopped) return
    this.stopped = false
    this.lastPath = ''

    for (const dir of [path.dirname(this.file), this.sessionsDir]) {
      try {
        fs.mkdirSync(dir, { recursive: true })
        const watcher = fs.watch(dir, { persistent: false }, (_event, filename) => {
          if (dir === this.sessionsDir) {
            if (!filename || !String(filename).endsWith('.json')) return
          } else if (filename && path.basename(String(filename)) !== 'workspace.json') {
            return
          }
          this.schedule()
        })
        this.watchers.push(watcher)
      } catch (error) {
        console.error('[dsh-sync] watch failed:', dir, error)
      }
    }
  }

  schedule() {
    if (this.timer) clearTimeout(this.timer)
    this.timer = setTimeout(() => {
      this.timer = null
      if (!this.stopped) this.pullOnce()
    }, this.debounce)
  }

  stop() {
    this.stopped = true
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
    for (const watcher of this.watchers) {
      try {
        watcher.close()
      } catch {
        // ignore
      }
    }
    this.watchers = []
  }
}

module.exports = { DshWorkspaceSync }

/**
 * 工作区被移除时，同步从 DSH 自己的工作区表里删掉对应条目（尽力而为）。
 * DSH 运行中可能仍持有内存状态，下次启动以这里写回的磁盘为准。
 */
function removeWorkspaceFromDsh(homeDir, target) {
  if (!homeDir || !target) return false
  const file = path.join(homeDir, 'storages', 'workspace.json')
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'))
    const table = raw?.tables?.workspaces
    if (!table || typeof table !== 'object') return false
    const want = path.resolve(target).toLowerCase()
    let changed = false
    for (const [id, value] of Object.entries(table)) {
      if (value && typeof value.path === 'string' && path.resolve(value.path).toLowerCase() === want) {
        delete table[id]
        changed = true
        if (Array.isArray(raw?.global?.workspaceIds)) {
          raw.global.workspaceIds = raw.global.workspaceIds.filter((item) => item !== id)
        }
        if (raw.global && raw.global.defaultWorkspaceId === id) {
          raw.global.defaultWorkspaceId = Object.keys(table)[0] || null
        }
      }
    }
    if (changed) fs.writeFileSync(file, JSON.stringify(raw, null, 2), 'utf8')
    return changed
  } catch {
    return false
  }
}

module.exports.removeWorkspaceFromDsh = removeWorkspaceFromDsh

/** 删除 DSH 里 cwd 指向该工作区的会话缓存记录，避免壳跟随已删除的工作区。 */
function removeWorkspaceSessions(homeDir, target) {
  if (!homeDir || !target) return 0
  const dir = path.join(homeDir, 'storages', 'session_projcache', 'sessions')
  const want = path.resolve(target).toLowerCase()
  let removed = 0
  try {
    for (const name of fs.readdirSync(dir)) {
      if (!name.endsWith('.json')) continue
      const full = path.join(dir, name)
      try {
        const data = JSON.parse(fs.readFileSync(full, 'utf8'))
        const cwd = data?.record?.identity?.cwd
        if (typeof cwd === 'string' && cwd && path.resolve(cwd).toLowerCase() === want) {
          fs.rmSync(full, { force: true })
          removed += 1
        }
      } catch {
        // 单条记录损坏就跳过
      }
    }
  } catch {
    // 目录不存在
  }
  return removed
}

module.exports.removeWorkspaceSessions = removeWorkspaceSessions

/** DSH 工作区表里登记过的所有工作区路径。 */
function listWorkspacePaths(homeDir) {
  if (!homeDir) return []
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(homeDir, 'storages', 'workspace.json'), 'utf8'))
    const table = raw?.tables?.workspaces
    if (!table || typeof table !== 'object') return []
    return Object.values(table)
      .filter((value) => value && typeof value.path === 'string' && value.path)
      .map((value) => ({ path: path.resolve(value.path), name: value.title || path.basename(value.path) }))
  } catch {
    return []
  }
}

module.exports.listWorkspacePaths = listWorkspacePaths
