'use strict'

const crypto = require('node:crypto')
const fs = require('node:fs/promises')
const path = require('node:path')
const { spawn } = require('node:child_process')
const { createRecordStore, RecordError } = require('./record-store.cjs')

const EXTENSIONS_FILE = 'extensions.json'
const SCHEMA_VERSION = 1
const MANIFEST_NAME = 'extension.json'

const LIMITS = {
  maxExtensions: 30,
  maxNameChars: 60,
  maxDescriptionChars: 200,
  maxTools: 20,
  maxPermissions: 6,
  maxCapabilities: 10,
  maxPackageBytes: 20 * 1024 * 1024,
  maxFiles: 400,
}

/** 本期允许声明的权限。 */
const KNOWN_PERMISSIONS = new Set(['materials.read', 'workspace.read', 'workspace.write'])
/** 词表里存在、但本期不开放的权限：可导入，启用时拒绝。 */
const DISABLED_PERMISSIONS = new Set(['network.outbound', 'process.spawn'])

const RUNTIMES = new Set(['node', 'none'])
const CAPABILITY_KEYS = ['read', 'view', 'edit', 'generate', 'export']
const EXT_ID_RE = /^[a-z0-9][a-z0-9-]*(\.[a-z0-9][a-z0-9-]*)+$/
const TOOL_NAME_RE = /^[a-z][a-z0-9_]{2,40}$/
const VERSION_RE = /^\d+\.\d+\.\d+$/
const SOURCES = new Set(['local', 'ai', 'library'])

/** 连续失败到这个次数就自动停用，避免每次对话都去启动一个坏掉的宿主。 */
const MAX_HEALTH_FAILURES = 3
const PROBE_TIMEOUT_MS = 5000
const HOST_RELATIVE_PATH = path.join('..', 'mcp', 'extension-host.mjs')

function emptyHealth() {
  return { status: 'unknown', failures: 0, lastError: '', lastCheckedAt: null }
}

/** 健康状态只认三档：unknown（没检查过）、ok、unhealthy（连续 3 次起不来）。 */
function normalizeHealth(value) {
  const raw = isPlainObject(value) ? value : {}
  const failures = Math.min(MAX_HEALTH_FAILURES, Math.max(0, Number(raw.failures) || 0))
  let status = raw.status === 'ok' || raw.status === 'unhealthy' ? raw.status : 'unknown'
  if (failures >= MAX_HEALTH_FAILURES) status = 'unhealthy'
  else if (status === 'unhealthy') status = 'unknown'
  return {
    status,
    failures,
    lastError: typeof raw.lastError === 'string' ? raw.lastError.slice(0, 300) : '',
    lastCheckedAt: typeof raw.lastCheckedAt === 'string' ? raw.lastCheckedAt : null,
  }
}

/**
 * 启动一次宿主进程，走 initialize + tools/list，确认拓展能被加载、声明的工具在。
 * 只用于健康检查，不执行任何工具。
 */
function probeHost({ nodePath, hostPath, packagePath, grants, timeoutMs = PROBE_TIMEOUT_MS }) {
  return new Promise((resolve) => {
    let child
    try {
      child = spawn(nodePath, [hostPath, '--root', packagePath, '--grants', JSON.stringify(grants || [])], {
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      })
    } catch (error) {
      resolve({ ok: false, error: error.message || '宿主进程启动失败' })
      return
    }

    let buffer = ''
    let settled = false
    const timer = setTimeout(() => finish({ ok: false, error: '健康检查超时' }), timeoutMs)

    function finish(result) {
      if (settled) return
      settled = true
      clearTimeout(timer)
      try { child.kill() } catch { /* 已退出 */ }
      resolve(result)
    }

    function send(message) {
      try {
        child.stdin.write(`${JSON.stringify(message)}\n`)
      } catch {
        finish({ ok: false, error: '无法向宿主写入请求' })
      }
    }

    child.stdout.on('data', (chunk) => {
      buffer += chunk
      let index = buffer.indexOf('\n')
      while (index >= 0) {
        const line = buffer.slice(0, index).trim()
        buffer = buffer.slice(index + 1)
        index = buffer.indexOf('\n')
        if (!line) continue
        let message
        try { message = JSON.parse(line) } catch { continue }
        if (message.id === 1 && message.result) {
          send({ jsonrpc: '2.0', method: 'notifications/initialized' })
          send({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} })
        } else if (message.id === 1 && message.error) {
          finish({ ok: false, error: message.error.message || '宿主拒绝 initialize' })
        } else if (message.id === 2 && message.result) {
          const tools = (message.result.tools || []).map((tool) => tool.name)
          finish({ ok: true, tools })
        } else if (message.id === 2 && message.error) {
          finish({ ok: false, error: message.error.message || '宿主拒绝 tools/list' })
        }
      }
    })
    child.on('error', (error) => finish({ ok: false, error: error.message || '宿主进程出错' }))
    child.on('exit', (code) => finish({ ok: false, error: `宿主进程退出（code ${code}）` }))

    send({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'ainote-health', version: '0.0.0' } },
    })
  })
}

function fail(reason, message) {
  return new RecordError(reason, message)
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function compareVersion(a, b) {
  const pa = String(a).split('.').map(Number)
  const pb = String(b).split('.').map(Number)
  for (let i = 0; i < 3; i += 1) {
    const left = pa[i] || 0
    const right = pb[i] || 0
    if (left !== right) return left - right
  }
  return 0
}

/** 只支持 `*`、精确版本、`^x.y.z`、`>=x.y.z`、`>=x.y.z <a.b.c` 这几种写法。 */
function satisfies(version, range) {
  const text = String(range || '').trim()
  if (!text || text === '*') return true
  if (!VERSION_RE.test(String(version || ''))) return false
  const parts = text.split(/\s+/)
  let ok = true
  for (const part of parts) {
    if (part.startsWith('^')) {
      const base = part.slice(1)
      if (!VERSION_RE.test(base)) return false
      const [major] = base.split('.').map(Number)
      ok = ok && compareVersion(version, base) >= 0 && version.split('.').map(Number)[0] === major
    } else if (part.startsWith('>=')) {
      const base = part.slice(2)
      if (!VERSION_RE.test(base)) return false
      ok = ok && compareVersion(version, base) >= 0
    } else if (part.startsWith('<')) {
      const base = part.slice(1)
      if (!VERSION_RE.test(base)) return false
      ok = ok && compareVersion(version, base) < 0
    } else if (VERSION_RE.test(part)) {
      ok = ok && compareVersion(version, part) === 0
    } else {
      return false
    }
  }
  return ok
}

function emptyValue() {
  return { schemaVersion: SCHEMA_VERSION, items: [] }
}

async function walkFiles(dir, options = {}) {
  const out = []
  const limit = options.maxFiles || LIMITS.maxFiles
  async function visit(current, prefix) {
    let entries
    try {
      entries = await fs.readdir(current, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (entry.name === 'node_modules' || entry.name === '.git' || entry.name.startsWith('.')) continue
      const absolute = path.join(current, entry.name)
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name
      if (entry.isDirectory()) {
        await visit(absolute, relative)
      } else if (entry.isFile()) {
        if (out.length >= limit) throw fail('INVALID_INPUT', `拓展包文件数超过 ${limit} 个`)
        const stat = await fs.stat(absolute)
        out.push({ absolute, relative, size: stat.size })
      }
    }
  }
  await visit(dir, '')
  return out.sort((a, b) => (a.relative < b.relative ? -1 : 1))
}

async function hashPackage(dir) {
  const files = await walkFiles(dir)
  const hash = crypto.createHash('sha256')
  for (const file of files) {
    const content = await fs.readFile(file.absolute)
    hash.update(file.relative)
    hash.update('\u0000')
    hash.update(String(content.length))
    hash.update('\u0000')
    hash.update(content)
  }
  return `sha256:${hash.digest('hex')}`
}

function validateManifest(raw, { appVersion = '', dshVersion = '' } = {}) {
  const errors = []
  if (!isPlainObject(raw)) throw fail('INVALID_INPUT', '拓展清单必须是 JSON 对象')

  if (Number(raw.schemaVersion) !== SCHEMA_VERSION) {
    errors.push(`schemaVersion 必须是 ${SCHEMA_VERSION}`)
  }
  const id = String(raw.id || '')
  if (!EXT_ID_RE.test(id) || id.length > 63) {
    errors.push('id 必须是「至少两段的小写反向域名」，如 ainote.pdf-extractor')
  }
  const name = String(raw.name || '').trim()
  if (!name || name.length > LIMITS.maxNameChars) errors.push(`name 必须是 1–${LIMITS.maxNameChars} 个字符`)
  const version = String(raw.version || '')
  if (!VERSION_RE.test(version)) errors.push('version 必须是 x.y.z')
  const description = String(raw.description || '').trim()
  if (!description || description.length > LIMITS.maxDescriptionChars) {
    errors.push(`description 必须是 1–${LIMITS.maxDescriptionChars} 个字符`)
  }

  const runtime = String(raw.runtime || '')
  if (!RUNTIMES.has(runtime)) errors.push('runtime 必须是 node 或 none')

  const entry = raw.entry === undefined ? null : String(raw.entry)
  if (runtime === 'node') {
    if (!entry) errors.push('runtime 为 node 时必须声明 entry')
    else if (!/\.(js|mjs|cjs)$/i.test(entry)) errors.push('entry 必须是 .js/.mjs/.cjs')
    else if (entry.split(/[\\/]/).includes('..') || path.isAbsolute(entry)) errors.push('entry 必须是包内相对路径')
  } else if (entry) {
    errors.push('runtime 为 none 时不应声明 entry')
  }

  const permissions = Array.isArray(raw.permissions) ? raw.permissions.map(String) : []
  if (!Array.isArray(raw.permissions) && raw.permissions !== undefined) errors.push('permissions 必须是数组')
  if (permissions.length > LIMITS.maxPermissions) errors.push(`permissions 最多 ${LIMITS.maxPermissions} 项`)
  for (const permission of permissions) {
    if (!KNOWN_PERMISSIONS.has(permission) && !DISABLED_PERMISSIONS.has(permission)) {
      errors.push(`未知权限：${permission}`)
    }
  }

  const capabilities = Array.isArray(raw.capabilities) ? raw.capabilities : []
  if (!Array.isArray(raw.capabilities) && raw.capabilities !== undefined) errors.push('capabilities 必须是数组')
  if (capabilities.length > LIMITS.maxCapabilities) errors.push(`capabilities 最多 ${LIMITS.maxCapabilities} 项`)
  const normalizedCapabilities = []
  for (const item of capabilities) {
    if (!isPlainObject(item)) {
      errors.push('capabilities 的每一项必须是对象')
      continue
    }
    const format = String(item.format || '').trim()
    if (!format || format.length > 20) errors.push('capabilities[].format 必须是 1–20 个字符')
    const normalized = { format }
    for (const key of CAPABILITY_KEYS) normalized[key] = item[key] === true
    normalizedCapabilities.push(normalized)
  }

  const tools = Array.isArray(raw.tools) ? raw.tools : []
  if (!Array.isArray(raw.tools) && raw.tools !== undefined) errors.push('tools 必须是数组')
  if (tools.length > LIMITS.maxTools) errors.push(`tools 最多 ${LIMITS.maxTools} 个`)
  if (runtime === 'none' && tools.length) errors.push('runtime 为 none 时不能声明 tools')
  const seenTools = new Set()
  const normalizedTools = []
  for (const tool of tools) {
    if (!isPlainObject(tool)) {
      errors.push('tools 的每一项必须是对象')
      continue
    }
    const toolName = String(tool.name || '')
    if (!TOOL_NAME_RE.test(toolName)) errors.push(`工具名不合法：${toolName || '(空)'}`)
    else if (seenTools.has(toolName)) errors.push(`工具名重复：${toolName}`)
    seenTools.add(toolName)
    const descriptionText = String(tool.description || '').trim()
    if (!descriptionText || descriptionText.length > 200) errors.push(`工具 ${toolName} 的描述必须是 1–200 个字符`)
    const inputSchema = tool.inputSchema === undefined ? { type: 'object', properties: {} } : tool.inputSchema
    if (!isPlainObject(inputSchema)) errors.push(`工具 ${toolName} 的 inputSchema 必须是对象`)
    normalizedTools.push({ name: toolName, description: descriptionText, inputSchema })
  }

  const compatibility = isPlainObject(raw.compatibility) ? raw.compatibility : {}
  const appRange = String(compatibility.app || '')
  const dshRange = String(compatibility.dsh || '')
  if (appRange && appVersion && !satisfies(appVersion, appRange)) {
    errors.push(`当前应用版本 ${appVersion} 不满足 compatibility.app（${appRange}）`)
  }
  if (dshRange && dshVersion && !satisfies(dshVersion, dshRange)) {
    errors.push(`当前 DSH 版本 ${dshVersion} 不满足 compatibility.dsh（${dshRange}）`)
  }

  if (errors.length) {
    const error = fail('INVALID_INPUT', `拓展清单不合法：${errors[0]}`)
    error.errors = errors
    throw error
  }

  return {
    schemaVersion: SCHEMA_VERSION,
    id,
    name,
    version,
    description,
    runtime,
    entry,
    permissions,
    capabilities: normalizedCapabilities,
    tools: normalizedTools,
    compatibility: { app: appRange || null, dsh: dshRange || null },
  }
}

/** 拓展的对外工具名：`ext_<slug>_<short>`。 */
function slugOf(id) {
  const last = String(id || '').split('.').pop() || 'ext'
  return last.replace(/[^a-z0-9]/g, '').slice(0, 20) || 'ext'
}

function toolNameOf(id, shortName) {
  return `ext_${slugOf(id)}_${shortName}`
}

/**
 * 拓展全局库：只负责「装了什么」。
 *
 * 启用状态在 workspace 的 `.ainote/data/extensions.json`（逐工作区、默认全关），
 * 与技能库同一套思路。
 */
class ExtensionLibrary {
  constructor(options = {}) {
    const dir = options.dir
    if (typeof dir !== 'string' || !path.isAbsolute(dir)) {
      throw fail('INVALID_INPUT', '拓展库必须是绝对路径')
    }
    this.dir = path.resolve(dir)
    this.packagesDir = path.join(this.dir, 'extensions')
    this.store = createRecordStore(this.dir, { label: '拓展库' })
    this.appVersion = String(options.appVersion || '0.0.0')
    this.dshVersion = String(options.dshVersion || '')
    this.isReferenced = typeof options.isReferenced === 'function' ? options.isReferenced : null
    this.nodePath = String(options.nodePath || process.execPath)
    this.hostPath = String(options.hostPath || path.join(__dirname, HOST_RELATIVE_PATH))
  }

  async readValue() {
    const record = await this.store.read(EXTENSIONS_FILE)
    if (!record) return { value: emptyValue(), revision: 0 }
    const value = record.value
    if (!isPlainObject(value)) throw fail('CONFLICT', '拓展库格式不正确')
    const schemaVersion = Number(value.schemaVersion) || 0
    if (schemaVersion > SCHEMA_VERSION) {
      throw fail('UNSUPPORTED', `拓展库版本 ${schemaVersion} 高于当前应用支持的 ${SCHEMA_VERSION}`)
    }
    const items = Array.isArray(value.items) ? value.items.filter(isPlainObject) : []
    return { value: { schemaVersion: SCHEMA_VERSION, items }, revision: record.version }
  }

  async list() {
    const { value, revision } = await this.readValue()
    const extensions = []
    for (const item of value.items) {
      const normalized = this.normalizeItem(item)
      normalized.available = await this.isAvailable(normalized)
      normalized.unsupportedPermissions = normalized.permissions.filter((p) => DISABLED_PERMISSIONS.has(p))
      extensions.push(normalized)
    }
    return {
      extensions,
      revision,
      limits: { ...LIMITS },
      permissions: {
        known: [...KNOWN_PERMISSIONS],
        disabled: [...DISABLED_PERMISSIONS],
      },
    }
  }

  normalizeItem(item) {
    const manifest = isPlainObject(item.manifest) ? item.manifest : {}
    return {
      id: String(item.id || manifest.id || ''),
      name: String(item.name || manifest.name || ''),
      version: String(item.version || manifest.version || ''),
      description: String(item.description || manifest.description || ''),
      path: String(item.path || ''),
      hash: String(item.hash || ''),
      enabledGlobally: item.enabledGlobally !== false,
      source: SOURCES.has(item.source) ? item.source : 'local',
      installedAt: item.installedAt || null,
      manifest,
      permissions: Array.isArray(manifest.permissions) ? manifest.permissions : [],
      capabilities: Array.isArray(manifest.capabilities) ? manifest.capabilities : [],
      tools: Array.isArray(manifest.tools) ? manifest.tools : [],
      runtime: manifest.runtime || 'none',
      compatibility: manifest.compatibility || {},
      health: normalizeHealth(item.health),
    }
  }

  async isAvailable(item) {
    if (!item.path) return false
    try {
      const stat = await fs.stat(path.join(item.path, MANIFEST_NAME))
      if (!stat.isFile()) return false
      if (!item.hash) return true
      const current = await hashPackage(item.path)
      return current === item.hash
    } catch {
      return false
    }
  }

  async get(id) {
    const { extensions } = await this.list()
    return extensions.find((item) => item.id === id) || null
  }

  /** 从本地目录导入：校验清单 → 复制到拓展库 → 记一条。 */
  async importDirectory(sourceDir) {
    const from = path.resolve(String(sourceDir || ''))
    let stat
    try {
      stat = await fs.stat(from)
    } catch {
      throw fail('NOT_FOUND', '拓展目录不存在')
    }
    if (!stat.isDirectory()) throw fail('INVALID_INPUT', '请选择拓展目录（内含 extension.json）')

    let raw
    try {
      raw = JSON.parse(await fs.readFile(path.join(from, MANIFEST_NAME), 'utf8'))
    } catch (error) {
      if (error.code === 'ENOENT') throw fail('INVALID_INPUT', '目录里没有 extension.json')
      throw fail('INVALID_INPUT', 'extension.json 不是合法 JSON')
    }

    const manifest = validateManifest(raw, { appVersion: this.appVersion, dshVersion: this.dshVersion })

    if (manifest.runtime === 'node' && manifest.entry) {
      try {
        const entryStat = await fs.stat(path.join(from, manifest.entry))
        if (!entryStat.isFile()) throw new Error('not a file')
      } catch {
        throw fail('INVALID_INPUT', `entry 指向的文件不存在：${manifest.entry}`)
      }
    }

    const files = await walkFiles(from)
    const totalBytes = files.reduce((sum, file) => sum + file.size, 0)
    if (totalBytes > LIMITS.maxPackageBytes) {
      throw fail('INVALID_INPUT', `拓展包超过 ${Math.round(LIMITS.maxPackageBytes / 1024 / 1024)} MB`)
    }

    const { value, revision } = await this.readValue()
    if (value.items.length >= LIMITS.maxExtensions && !value.items.some((item) => item.id === manifest.id)) {
      throw fail('INVALID_INPUT', `最多安装 ${LIMITS.maxExtensions} 个拓展`)
    }

    const target = path.join(this.packagesDir, manifest.id, manifest.version)
    await fs.mkdir(path.dirname(target), { recursive: true })
    // 先删旧版本，避免残留文件影响哈希。
    await fs.rm(target, { recursive: true, force: true })
    await fs.cp(from, target, {
      recursive: true,
      filter: (file) => !file.includes('node_modules') && !file.includes(`${path.sep}.git`),
    })

    const hash = await hashPackage(target)
    const now = new Date().toISOString()
    const next = {
      id: manifest.id,
      name: manifest.name,
      version: manifest.version,
      description: manifest.description,
      path: target,
      hash,
      manifest,
      enabledGlobally: true,
      source: 'local',
      installedAt: now,
      health: emptyHealth(),
    }

    const items = value.items.filter((item) => item.id !== manifest.id)
    items.push(next)
    await this.store.write(EXTENSIONS_FILE, { schemaVersion: SCHEMA_VERSION, items }, { expectedVersion: revision })

    return { extension: { ...next, available: true }, unsupportedPermissions: manifest.permissions.filter((p) => DISABLED_PERMISSIONS.has(p)) }
  }

  async remove(id) {
    const key = String(id || '')
    const { value, revision } = await this.readValue()
    const item = value.items.find((entry) => entry.id === key)
    if (!item) throw fail('NOT_FOUND', '拓展不存在')
    const referencedBy = this.isReferenced ? await this.isReferenced(key) : []
    const items = value.items.filter((entry) => entry.id !== key)
    await this.store.write(EXTENSIONS_FILE, { schemaVersion: SCHEMA_VERSION, items }, { expectedVersion: revision })

    const packageDir = path.join(this.packagesDir, key)
    await fs.rm(packageDir, { recursive: true, force: true })
    return { id: key, deleted: true, referencedBy, revision: revision + 1 }
  }

  async setGlobal(id, enabled) {
    const key = String(id || '')
    const { value, revision } = await this.readValue()
    const item = value.items.find((entry) => entry.id === key)
    if (!item) throw fail('NOT_FOUND', '拓展不存在')
    item.enabledGlobally = Boolean(enabled)
    await this.store.write(
      EXTENSIONS_FILE,
      { schemaVersion: SCHEMA_VERSION, items: value.items },
      { expectedVersion: revision },
    )
    return { id: key, enabledGlobally: item.enabledGlobally }
  }

  /**
   * 健康检查：启动一次宿主进程，确认能 initialize 并列出清单里声明的工具。
   * 成功清零失败计数；失败累加，连续 MAX_HEALTH_FAILURES 次后标为 unhealthy，
   * 之后挂载会话时会跳过它（界面显示「已自动停用」，可手动重新检查恢复）。
   */
  async probe(id) {
    const key = String(id || '')
    const { value, revision } = await this.readValue()
    const item = value.items.find((entry) => entry.id === key)
    if (!item) throw fail('NOT_FOUND', '拓展不存在')
    const normalized = this.normalizeItem(item)
    if (normalized.runtime !== 'node' || !normalized.path) {
      throw fail('INVALID_INPUT', '只有 node 运行时的拓展需要健康检查')
    }

    const previous = normalizeHealth(item.health)
    const result = await probeHost({
      nodePath: this.nodePath,
      hostPath: this.hostPath,
      packagePath: normalized.path,
      grants: Array.isArray(normalized.manifest?.permissions) ? normalized.manifest.permissions : [],
    })

    const declared = (normalized.tools || []).map((tool) => String(tool.name))
    const missing = result.ok ? declared.filter((name) => !result.tools.includes(name)) : []
    const ok = result.ok === true && missing.length === 0
    const now = new Date().toISOString()
    const failures = ok ? 0 : previous.failures + 1
    item.health = ok
      ? { status: 'ok', failures: 0, lastError: '', lastCheckedAt: now }
      : {
        status: failures >= MAX_HEALTH_FAILURES ? 'unhealthy' : 'unknown',
        failures,
        lastError: result.error || (missing.length ? `宿主没有提供清单里的工具：${missing.join('、')}` : '健康检查失败'),
        lastCheckedAt: now,
      }

    await this.store.write(
      EXTENSIONS_FILE,
      { schemaVersion: SCHEMA_VERSION, items: value.items },
      { expectedVersion: revision },
    )
    return { id: key, ok, tools: result.ok ? result.tools : [], error: item.health.lastError, health: { ...item.health } }
  }

  /** 手动恢复：把失败计数清零，下一次挂载重新检查。 */
  async resetHealth(id) {
    const key = String(id || '')
    const { value, revision } = await this.readValue()
    const item = value.items.find((entry) => entry.id === key)
    if (!item) throw fail('NOT_FOUND', '拓展不存在')
    item.health = emptyHealth()
    await this.store.write(
      EXTENSIONS_FILE,
      { schemaVersion: SCHEMA_VERSION, items: value.items },
      { expectedVersion: revision },
    )
    return { id: key, health: { ...item.health } }
  }
}

module.exports = {
  ExtensionLibrary,
  validateManifest,
  toolNameOf,
  slugOf,
  satisfies,
  hashPackage,
  walkFiles,
  probeHost,
  normalizeHealth,
  MAX_HEALTH_FAILURES,
  KNOWN_PERMISSIONS,
  DISABLED_PERMISSIONS,
  QUERY_LIMITS: LIMITS,
  EXTENSIONS_FILE,
  MANIFEST_NAME,
}
