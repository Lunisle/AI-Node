'use strict'

/**
 * DSH 网页宿主：用独立进程 `dsh web` 起服务，再让渲染进程的 webview 连过去。
 *
 * 这样做的好处是登录、模型、权限、上下文、缓存这些都在 DSH 自己的一套里，
 * 壳不重复实现；壳只负责开进程、给端口、报告状态。
 */

const { spawn } = require('node:child_process')
const fs = require('node:fs')
const net = require('node:net')
const path = require('node:path')

// 开发态：项目根目录；打包后：resources/（afterPack 把 vendor 复制到这里）。
function appRoot() {
  try {
    const { app } = require('electron')
    if (app?.isPackaged) return process.resourcesPath
  } catch {
    // 非 Electron 环境下按源码目录算
  }
  return path.join(__dirname, '..', '..')
}

const VENDOR_NODE = path.join(appRoot(), 'vendor', 'node', 'node.exe')
const VENDOR_DSH = path.join(appRoot(), 'vendor', 'dsh', 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js')

function startDir(settingsRef) {
  const dir = settingsRef?.get?.().workspace
  return dir && fs.existsSync(dir) ? dir : process.cwd()
}

function nodeBinary() {
  if (process.env.AINOTE_NODE) return process.env.AINOTE_NODE
  return fs.existsSync(VENDOR_NODE) ? VENDOR_NODE : process.execPath
}

function dshEntry() {
  if (process.env.AINOTE_DSH) return process.env.AINOTE_DSH
  return VENDOR_DSH
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/** 向指定端口发一次 HTTP 请求，能通就说明服务已经起来了。 */
function probe(port) {
  return new Promise((resolve) => {
    const socket = net.connect({ host: '127.0.0.1', port })
    const timer = setTimeout(() => {
      socket.destroy()
      resolve(false)
    }, 600)
    socket.once('connect', () => {
      clearTimeout(timer)
      socket.destroy()
      resolve(true)
    })
    socket.once('error', () => {
      clearTimeout(timer)
      resolve(false)
    })
  })
}

class DshWebHost {
  constructor({ settings, envHome }) {
    this.settings = settings
    this.envHome = envHome
    this.child = null
    this.status = { state: 'stopped', url: '', message: '' }
    this.listeners = new Set()
    this.ready = null
  }

  onChange(listener) {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  emit(patch) {
    this.status = { ...this.status, ...patch }
    for (const listener of this.listeners) {
      try {
        listener(this.status)
      } catch {
        // 监听者自己的错误不影响宿主。
      }
    }
  }

  /** 起服务；已经起的直接复用，正在起的等同一个 Promise。 */
  start() {
    if (this.status.state === 'ready') return Promise.resolve(this.status)
    if (this.ready) return this.ready
    this.ready = this.spawnAndWait().finally(() => {
      this.ready = null
    })
    return this.ready
  }

  async spawnAndWait() {
    try {
      this.emit({ state: 'starting', message: '正在启动 AI 服务', url: '' })
      const entry = dshEntry()
      if (!fs.existsSync(entry)) throw new Error(`找不到 DSH：${entry}`)
      const env = {
        ...process.env,
        DSH_HOME: this.envHome,
        AINOTE_APP: '1',
      }
      if (!env.ELECTRON_RUN_AS_NODE) env.ELECTRON_RUN_AS_NODE = '1'
      this.child = spawn(nodeBinary(), [entry, 'web', '--port', '0', '--no-open'], {
        cwd: startDir(this.settings),
        env,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      })

      let stderr = ''
      this.child.stdout.on('data', (chunk) => this.readStdout(String(chunk)))
      this.child.stderr.on('data', (chunk) => {
        stderr = (stderr + String(chunk)).slice(-4000)
      })
      this.child.once('exit', (code) => {
        const wasReady = this.status.state === 'ready'
        this.child = null
        if (wasReady) this.emit({ state: 'failed', message: `AI 服务已退出（代码 ${code}）`, url: '' })
        else this.emit({ state: 'failed', message: stderr.trim().split('\n').pop() || `AI 服务启动失败（代码 ${code}）`, url: '' })
      })

      for (let i = 0; i < 100; i += 1) {
        await delay(150)
        if (this.status.url && (await probe(new URL(this.status.url).port))) {
          this.emit({ state: 'ready', message: 'AI 服务已就绪' })
          return this.status
        }
        if (!this.child) throw new Error('AI 服务在就绪前退出')
      }
      throw new Error('AI 服务启动超时')
    } catch (error) {
      this.child = null
      this.emit({ state: 'failed', message: error.message || String(error), url: '' })
      throw error
    }
  }

  readStdout(text) {
    const match = text.match(/https?:\/\/127\.0\.0\.1:\d+\/?[^\s]*/)
    if (match) this.emit({ url: match[0].replace(/\/$/, '') })
  }

  stop() {
    if (!this.child) {
      this.emit({ state: 'stopped', url: '', message: '' })
      return
    }
    const child = this.child
    this.child = null
    try {
      child.kill()
    } finally {
      this.emit({ state: 'stopped', url: '', message: '' })
    }
  }

  /** 换工作区后必须重启：DSH 的会话 cwd 是启动时决定的。 */
  async restart() {
    this.stop()
    await delay(120)
    return this.start()
  }
}

module.exports = { DshWebHost }
