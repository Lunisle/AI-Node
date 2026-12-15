'use strict'

const fs = require('node:fs')
const fsp = require('node:fs/promises')
const path = require('node:path')

/**
 * DeepSeek API Key 的最小凭据库。
 *
 * - 应用内保存的 Key 用 Electron safeStorage（Windows DPAPI）加密后落盘；
 * - 环境变量只作为回退，不会写回文件；
 * - 任何情况下都不把明文 Key 返回给渲染进程。
 */
class CredentialStore {
  constructor({ filePath, safeStorage, env = process.env } = {}) {
    this.filePath = filePath
    this.safeStorage = safeStorage || null
    this.env = env
  }

  get envKey() {
    const value = this.env.AINOTE_API_KEY || this.env.DEEPSEEK_API_KEY || ''
    return typeof value === 'string' ? value.trim() : ''
  }

  available() {
    try {
      return Boolean(this.safeStorage && this.safeStorage.isEncryptionAvailable())
    } catch {
      return false
    }
  }

  readStored() {
    if (!this.filePath || !fs.existsSync(this.filePath)) return ''
    try {
      const raw = JSON.parse(fs.readFileSync(this.filePath, 'utf8'))
      if (!raw || raw.version !== 1 || typeof raw.cipher !== 'string') return ''
      const buffer = Buffer.from(raw.cipher, 'base64')
      return this.safeStorage.decryptString(buffer).trim()
    } catch {
      return ''
    }
  }

  read() {
    return this.readStored() || this.envKey
  }

  state() {
    const stored = this.readStored()
    const env = this.envKey
    const source = stored ? 'app' : env ? 'env' : 'none'
    const key = stored || env
    return {
      configured: Boolean(key),
      source,
      hint: key ? key.slice(-4) : '',
      available: this.available(),
    }
  }

  async save(key) {
    const value = typeof key === 'string' ? key.trim() : ''
    if (value.length < 10) throw Object.assign(new Error('API Key 长度不正确'), { reason: 'INVALID_INPUT' })
    if (!this.available()) {
      throw Object.assign(new Error('当前系统不支持安全存储，不能保存 API Key'), {
        reason: 'PERMISSION_DENIED',
      })
    }
    const cipher = this.safeStorage.encryptString(value).toString('base64')
    await fsp.mkdir(path.dirname(this.filePath), { recursive: true })
    const temp = `${this.filePath}.${process.pid}.tmp`
    await fsp.writeFile(temp, JSON.stringify({ version: 1, cipher, updatedAt: new Date().toISOString() }), 'utf8')
    await fsp.rename(temp, this.filePath)
    return this.state()
  }

  async clear() {
    await fsp.rm(this.filePath, { force: true }).catch(() => {})
    return this.state()
  }
}

function createCredentialStore(options) {
  return new CredentialStore(options)
}

module.exports = { CredentialStore, createCredentialStore }
