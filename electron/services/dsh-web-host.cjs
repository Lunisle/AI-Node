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
const { resolveRuntime } = require('./ai-runtime.cjs')

function startDir(settingsRef) {
  const dir = settingsRef?.get?.().workspace
  return dir && fs.existsSync(dir) ? dir : process.cwd()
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
  constructor({ settings, envHome, userData }) {
    this.settings = settings
    this.envHome = envHome
    this.userData = userData
    this.child = null
    this.status = { state: 'stopped', url: '', message: '', code: '' }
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
      this.emit({ state: 'starting', message: '正在启动 AI 服务', url: '', code: '' })
      const runtime = resolveRuntime(this.userData)
      const entry = process.env.AINOTE_DSH || runtime.dsh
      if (!entry || !fs.existsSync(entry)) {
        const error = new Error('未找到 AI 组件（DSH 运行时），请先安装 AI 组件包')
        error.reason = 'AI_MISSING'
        throw error
      }
      const node = process.env.AINOTE_NODE || (runtime.node && fs.existsSync(runtime.node) ? runtime.node : '')
      const env = {
        ...process.env,
        DSH_HOME: this.envHome,
        AINOTE_APP: '1',
      }
      if (!env.ELECTRON_RUN_AS_NODE) env.ELECTRON_RUN_AS_NODE = '1'
      this.child = spawn(node || process.execPath, [entry, 'web', '--port', '0', '--no-open'], {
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
        if (wasReady) this.emit({ state: 'failed', message: `AI 服务已退出（代码 ${code}）`, url: '', code: '' })
        else this.emit({ state: 'failed', message: stderr.trim().split('\n').pop() || `AI 服务启动失败（代码 ${code}）`, url: '', code: '' })
      })

      for (let i = 0; i < 100; i += 1) {
        await delay(150)
        if (this.status.url && (await probe(new URL(this.status.url).port))) {
          this.emit({ state: 'ready', message: 'AI 服务已就绪', code: '' })
          return this.status
        }
        if (!this.child) throw new Error('AI 服务在就绪前退出')
      }
      throw new Error('AI 服务启动超时')
    } catch (error) {
      this.child = null
      this.emit({ state: 'failed', message: error.message || String(error), url: '', code: error?.reason || '' })
      throw error
    }
  }

  readStdout(text) {
    const match = text.match(/https?:\/\/127\.0\.0\.1:\d+\/?[^\s]*/)
    if (match) this.emit({ url: match[0].replace(/\/$/, '') })
  }

  stop() {
    if (!this.child) {
      this.emit({ state: 'stopped', url: '', message: '', code: '' })
      return
    }
    const child = this.child
    this.child = null
    try {
      child.kill()
    } finally {
      this.emit({ state: 'stopped', url: '', message: '', code: '' })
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
