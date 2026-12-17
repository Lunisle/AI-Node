'use strict'

/**
 * DSH 网页宿主：用独立进程 `dsh web` 起服务，再让渲染进程的 webview 连过去。
 *
 * 这样做的好处是登录、模型、权限、上下文、缓存这些都在 DSH 自己的一套里，
 * 壳不重复实现；壳只负责开进程、给端口、报告状态。
 */

const { spawn, spawnSync } = require('node:child_process')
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

/** 结束子进程（Windows 上连同子孙一起结束）。 */
function killTree(child, force = true) {
  if (!child || child.exitCode !== null || !child.pid) return
  if (process.platform === 'win32') {
    try {
      spawnSync('taskkill', ['/PID', String(child.pid), '/T', ...(force ? ['/F'] : [])], {
        windowsHide: true,
        stdio: 'ignore',
      })
      return
    } catch {
      // 落到 child.kill
    }
  }
  try {
    child.kill(force ? 'SIGKILL' : 'SIGTERM')
  } catch {
    // 进程可能已经退出
  }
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
    // 每次 start/stop 递增；异步流程只允许自己的 generation 改状态，避免旧的退出/轮询覆盖新状态
    this.generation = 0
  }

  onChange(listener) {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  emit(patch, gen) {
    if (gen !== undefined && gen !== this.generation) return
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
    if (this.status.state === 'ready' && this.child) return Promise.resolve(this.status)
    if (this.ready) return this.ready
    this.generation += 1
    const gen = this.generation
    const promise = this.spawnAndWait(gen).finally(() => {
      if (this.ready === promise) this.ready = null
    })
    this.ready = promise
    return promise
  }

  async spawnAndWait(gen) {
    let child = null
    try {
      this.emit({ state: 'starting', message: '正在启动 AI 服务', url: '', code: '' }, gen)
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
      child = spawn(node || process.execPath, [entry, 'web', '--port', '0', '--no-open'], {
        cwd: startDir(this.settings),
        env,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      this.child = child

      let stderr = ''
      child.stdout.on('data', (chunk) => {
        if (this.child === child) this.readStdout(String(chunk), gen)
      })
      child.stderr.on('data', (chunk) => {
        stderr = (stderr + String(chunk)).slice(-4000)
      })
      child.once('exit', (code) => {
        // 旧进程的退出不能影响新进程的状态
        if (this.child !== child) return
        this.child = null
        if (gen !== this.generation) return
        const wasReady = this.status.state === 'ready'
        if (wasReady) this.emit({ state: 'failed', message: `AI 服务已退出（代码 ${code}）`, url: '', code: '' }, gen)
        else this.emit({ state: 'failed', message: stderr.trim().split('\n').pop() || `AI 服务启动失败（代码 ${code}）`, url: '', code: '' }, gen)
      })

      for (let i = 0; i < 100; i += 1) {
        await delay(150)
        if (gen !== this.generation || this.child !== child) {
          const error = new Error('AI 服务已停止')
          error.silent = true
          throw error
        }
        if (this.status.url && (await probe(new URL(this.status.url).port))) {
          if (gen !== this.generation || this.child !== child) {
            const error = new Error('AI 服务已停止')
            error.silent = true
            throw error
          }
          this.emit({ state: 'ready', message: 'AI 服务已就绪', code: '' }, gen)
          return this.status
        }
      }
      throw new Error('AI 服务启动超时')
    } catch (error) {
      // 启动失败/超时：清掉本次的子进程，只更新仍属于本次的状态
      if (child && this.child === child) {
        killTree(child, true)
        this.child = null
      }
      if (!error?.silent && gen === this.generation) {
        this.emit({ state: 'failed', message: error.message || String(error), url: '', code: error?.reason || '' }, gen)
      }
      throw error
    }
  }

  readStdout(text, gen) {
    const match = text.match(/https?:\/\/127\.0\.0\.1:\d+\/?[^\s]*/)
    if (match) this.emit({ url: match[0].replace(/\/$/, '') }, gen)
  }

  /** 同步停止（退出应用时用）。 */
  stop() {
    this.generation += 1
    const child = this.child
    this.child = null
    if (child) killTree(child, true)
    this.emit({ state: 'stopped', url: '', message: '', code: '' })
    return this.status
  }

  /** 停止并等待子进程真正退出：写工作区表/重启 DSH 前必须先调用。 */
  async stopAndWait(timeoutMs = 4000) {
    this.generation += 1
    const child = this.child
    this.child = null
    this.emit({ state: 'stopped', url: '', message: '', code: '' })
    if (!child || child.exitCode !== null) return this.status
    await new Promise((resolve) => {
      let done = false
      const finish = () => {
        if (done) return
        done = true
        clearTimeout(timer)
        resolve()
      }
      const timer = setTimeout(() => {
        killTree(child, true)
        finish()
      }, timeoutMs)
      child.once('exit', finish)
      killTree(child, true)
    })
    return this.status
  }

  /** 换工作区后必须重启：DSH 的会话 cwd 是启动时决定的。 */
  async restart() {
    await this.stopAndWait()
    return this.start()
  }
}

module.exports = { DshWebHost }
