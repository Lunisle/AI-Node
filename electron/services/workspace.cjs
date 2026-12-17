'use strict'

const crypto = require('node:crypto')
const fs = require('node:fs/promises')
const path = require('node:path')
const { Storage } = require('./storage.cjs')
const materialIndex = require('./material-index.cjs')
const { NoteStore } = require('./notes.cjs')

const MAX_DEPTH = 5
const MAX_CHILDREN = 400
const MAX_NODES = 8000
const MAX_FILE_BYTES = 2 * 1024 * 1024
const SKIP_NAMES = new Set(['node_modules', '.git'])
const AINOTE_DIR = '.ainote'
const CONTENT_DIR = 'ainote'
const NOTES_DIR = path.join(CONTENT_DIR, 'note')
const ASSIGNMENTS_DIR = path.join(CONTENT_DIR, 'homework')
const MANIFEST_FILE = 'manifest.json'
const WORKSPACE_FILE = 'workspace.json'
const MATERIALS_FILE = 'materials.json'
const SKILLS_FILE = 'skills.json'
const EXTENSIONS_FILE = 'extensions.json'
const MAX_MATERIALS = 50
const MAX_ENABLED_SKILLS = 20
const MAX_ENABLED_EXTENSIONS = 20
const SCHEMA_VERSION = 1

const TEXT_EXTENSIONS = new Set([
  'md', 'markdown', 'txt', 'text', 'json', 'jsonc', 'yaml', 'yml',
  'js', 'mjs', 'cjs', 'ts', 'tsx', 'jsx', 'css', 'scss', 'less',
  'html', 'htm', 'xml', 'svg', 'csv', 'tsv', 'log', 'ini', 'toml',
  'sql', 'py', 'java', 'c', 'h', 'cpp', 'hpp', 'cs', 'go', 'rs',
  'sh', 'bash', 'bat', 'ps1', 'gitignore', 'env',
])

// 新建文件只开放笔记类扩展名，避免 AI 生成流程往工作区里写脚本。
const CREATE_EXTENSIONS = new Set(['md', 'markdown', 'txt'])

class WorkspaceError extends Error {
  constructor(reason, message) {
    super(message || reason)
    this.name = 'WorkspaceError'
    this.reason = reason
  }
}

function formatOf(name) {
  const ext = path.extname(name).slice(1).toLowerCase()
  return ext || 'file'
}

function versionOf(buffer) {
  return `sha1:${crypto.createHash('sha1').update(buffer).digest('hex')}`
}

async function atomicWriteText(target, text) {
  const dir = path.dirname(target)
  const tmp = path.join(dir, `.${path.basename(target)}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`)
  let handle
  try {
    handle = await fs.open(tmp, 'wx')
    await handle.writeFile(text, 'utf8')
    await handle.sync()
  } catch (error) {
    if (handle) await handle.close().catch(() => {})
    await fs.rm(tmp, { force: true }).catch(() => {})
    throw error
  }
  await handle.close()
  try {
    await fs.rename(tmp, target)
  } catch (error) {
    // Windows 上目标已存在时 rename 可能被拒绝；先删目标再改名。
    if (process.platform === 'win32' && ['EEXIST', 'EPERM', 'EACCES'].includes(error.code)) {
      await fs.rm(target, { force: true })
      await fs.rename(tmp, target)
    } else {
      await fs.rm(tmp, { force: true }).catch(() => {})
      throw error
    }
  }
}

function resolveInside(root, relative) {
  const base = path.resolve(root)
  const target = path.resolve(base, relative || '')
  const rel = path.relative(base, target)
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new WorkspaceError('PERMISSION_DENIED', '路径超出了当前文件夹')
  }
  return target
}

async function canWrite(dir) {
  try {
    await fs.access(dir, fs.constants.W_OK)
    return true
  } catch {
    return false
  }
}

/**
 * 在任意目录上幂等地铺开工作区结构。
 *
 * ainote/note 与 ainote/homework 是用户可见的内容目录；.ainote/manifest.json
 * 标记"已初始化"。已经存在的目录不重建、不覆盖，旧结构（笔记/、作业/）不迁移。
 */
async function ensureStructure(root) {
  await fs.mkdir(path.join(root, NOTES_DIR), { recursive: true })
  await fs.mkdir(path.join(root, ASSIGNMENTS_DIR), { recursive: true })

  const ainoteDir = path.join(root, AINOTE_DIR)
  const manifestPath = path.join(ainoteDir, MANIFEST_FILE)
  await fs.mkdir(ainoteDir, { recursive: true })
  let exists = true
  try {
    await fs.access(manifestPath)
  } catch {
    exists = false
  }
  if (exists) return
  await fs.writeFile(
    manifestPath,
    `${JSON.stringify(
      { schemaVersion: 1, name: path.basename(root), initializedAt: new Date().toISOString() },
      null,
      2,
    )}\n`,
    'utf8',
  )
}

function compareNodes(a, b) {
  if (a.kind !== b.kind) return a.kind === 'directory' ? -1 : 1
  return a.name.localeCompare(b.name, 'zh-CN')
}

async function readDirectory(root, relative, depth, budget) {
  const absolute = resolveInside(root, relative)
  let entries
  try {
    entries = await fs.readdir(absolute, { withFileTypes: true })
  } catch (error) {
    if (error.code === 'EACCES' || error.code === 'EPERM' || error.code === 'ENOENT') return []
    throw error
  }

  const nodes = []
  entries.sort((a, b) => {
    if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1
    return a.name.localeCompare(b.name, 'zh-CN')
  })

  for (const entry of entries) {
    if (nodes.length >= MAX_CHILDREN || budget.nodes >= MAX_NODES) {
      budget.truncated = true
      break
    }
    if (entry.name.startsWith('.') || SKIP_NAMES.has(entry.name)) continue
    if (entry.isSymbolicLink()) continue

    const childRelative = relative ? `${relative}/${entry.name}` : entry.name
    if (entry.isDirectory()) {
      budget.nodes += 1
      const children = depth < MAX_DEPTH
        ? await readDirectory(root, childRelative, depth + 1, budget)
        : []
      nodes.push({
        name: entry.name,
        kind: 'directory',
        path: childRelative,
        children,
        truncated: depth >= MAX_DEPTH,
      })
    } else if (entry.isFile()) {
      budget.nodes += 1
      nodes.push({
        name: entry.name,
        kind: 'file',
        path: childRelative,
        format: formatOf(entry.name),
      })
    }
  }

  nodes.sort(compareNodes)
  return nodes
}

async function inspect(dir) {
  if (typeof dir !== 'string' || !dir.trim()) {
    throw new WorkspaceError('INVALID_INPUT', '缺少文件夹路径')
  }
  const root = path.resolve(dir)
  let stat
  try {
    stat = await fs.stat(root)
  } catch {
    throw new WorkspaceError('NOT_FOUND', '文件夹不存在或无法访问')
  }
  if (!stat.isDirectory()) {
    throw new WorkspaceError('INVALID_INPUT', '请选择一个文件夹，而不是文件')
  }

  let names = []
  try {
    names = await fs.readdir(root)
  } catch {
    throw new WorkspaceError('NOT_WRITABLE', '文件夹不可读')
  }
  const hasAinote = names.includes(AINOTE_DIR)
  const empty = names.filter((name) => name !== AINOTE_DIR).length === 0
  // 只有 .ainote/manifest.json 存在才算真正初始化过；仅有 ainote/ 目录不算。
  let initialized = false
  try {
    await fs.access(path.join(root, AINOTE_DIR, MANIFEST_FILE))
    initialized = true
  } catch {
    initialized = false
  }

  const budget = { nodes: 0, truncated: false }
  const tree = await readDirectory(root, '', 0, budget)
  return {
    path: root,
    name: path.basename(root) || root,
    writable: await canWrite(root),
    tree,
    truncated: budget.truncated,
    hasAinote,
    initialized,
    empty,
  }
}

function validateRecord(value) {
  if (!value || typeof value !== 'object') {
    throw new WorkspaceError('CONFLICT', '工作区记录内容为空')
  }
  if (value.schemaVersion !== SCHEMA_VERSION) {
    if (Number.isInteger(value.schemaVersion) && value.schemaVersion > SCHEMA_VERSION) {
      throw new WorkspaceError('UNSUPPORTED', '工作区由更高版本的应用创建，暂不支持打开')
    }
    throw new WorkspaceError('CONFLICT', '工作区记录版本不正确')
  }
  if (typeof value.workspaceId !== 'string' || !value.workspaceId) {
    throw new WorkspaceError('CONFLICT', '工作区记录缺少标识')
  }
  return value
}

async function cleanupInitialization(root, storage) {
  await storage.releaseWriter().catch(() => {})
  for (const name of [NOTES_DIR, ASSIGNMENTS_DIR]) {
    try {
      await fs.rmdir(path.join(root, name))
    } catch {
      // 目录不空或已经被清掉，保留。
    }
  }
  try {
    await fs.rm(path.join(root, AINOTE_DIR), { recursive: true, force: true })
  } catch {
    // 清理失败时把现场留给下一次打开，下一次会报 CONFLICT。
  }
}

class WorkspaceService {
  constructor() {
    this.root = null
    this.info = null
    this.storage = null
    this.notesStore = null
    this.materials = []
    this.materialQueue = Promise.resolve()
    this.indexing = null
    this.onMaterialsIndexed = null
  }

  /**
   * 打开或初始化一个工作区。
   *
   * 打开一个工作区：任意已存在且可写的文件夹都可以，不再要求空目录。
   *
   * init 为 true 时（跟随 DSH 工作区）：首次打开铺开 ainote/note、ainote/homework
   * 与 .ainote/manifest.json，并写入 .ainote/data/workspace.json 的第一条记录。
   * init 为 false 时（用户在壳里手动打开文件夹）：只读取，不创建任何目录或记录，
   * 不是 DSH 工作区就不初始化。
   */
  async open(dir, options = {}) {
    const init = options.init !== false
    const info = await inspect(dir)
    const sameRoot = this.root === info.path
    const storage = sameRoot && this.storage ? this.storage : new Storage(info.path)
    let record = null
    let created = false
    let writable = info.writable

    try {
      record = await storage.read(WORKSPACE_FILE)
    } catch (error) {
      throw error
    }

    if (!record && !init) {
      const keep = await inspect(info.path)
      keep.writable = info.writable
      keep.created = false
      keep.initialized = false
      keep.workspaceId = null
      keep.schemaVersion = null
      keep.createdAt = null
      keep.dataVersion = 0
      const previous = this.storage
      this.root = keep.path
      this.info = keep
      this.storage = storage
      this.notesStore = new NoteStore(storage)
      this.materials = await this.loadMaterials()
      if (previous && previous !== storage) {
        await previous.releaseWriter().catch(() => {})
      }
      return keep
    }

    if (!record) {
      if (!info.writable) {
        throw new WorkspaceError('NOT_WRITABLE', '文件夹不可写，无法初始化工作区')
      }

      await storage.ensureDataDir()
      if (!(await canWrite(storage.dataDir))) {
        throw new WorkspaceError('NOT_WRITABLE', '文件夹内部记录目录不可写，无法初始化工作区')
      }

      await storage.acquireWriter('workspace')
      await ensureStructure(info.path)
      record = await storage.write(
        WORKSPACE_FILE,
        {
          schemaVersion: SCHEMA_VERSION,
          workspaceId: crypto.randomUUID(),
          name: info.name,
          createdAt: new Date().toISOString(),
        },
        { expectedVersion: 0 },
      )
      created = true
    } else {
      const value = validateRecord(record.value)
      writable = info.writable && (await canWrite(storage.dataDir))
      if (writable) {
        await storage.acquireWriter('workspace')
      }
    }

    const value = validateRecord(record.value)
    const refreshed = await inspect(info.path)
    refreshed.writable = writable
    refreshed.created = created
    refreshed.initialized = true
    refreshed.workspaceId = value.workspaceId
    refreshed.schemaVersion = value.schemaVersion
    refreshed.createdAt = value.createdAt || null
    refreshed.dataVersion = record.version

    const previous = this.storage
    this.root = refreshed.path
    this.info = refreshed
    this.storage = storage
    this.notesStore = new NoteStore(storage)
    this.materials = await this.loadMaterials()
    if (refreshed.writable && this.materials.length > 0) {
      // 打开工作区时后台补索引：不阻塞 UI，结果通过 onMaterialsIndexed 通知。
      void this.scheduleIndexing()
    }
    if (previous && previous !== storage) {
      await previous.releaseWriter().catch(() => {})
    }
    return refreshed
  }

  async loadMaterials() {
    if (!this.storage) return []
    let record
    try {
      record = await this.storage.read(MATERIALS_FILE)
    } catch {
      return []
    }
    if (!record || !Array.isArray(record.value)) return []
    const list = []
    for (const item of record.value) {
      if (!item || typeof item.path !== 'string') continue
      let available = false
      try {
        const stat = await fs.stat(item.path)
        available = item.kind === 'dir' ? stat.isDirectory() : stat.isFile()
      } catch {
        available = false
      }
      const meta = available ? await materialIndex.readIndex(this.root, item.id) : null
      list.push({
        id: item.id,
        name: item.name,
        path: item.path,
        kind: item.kind === 'dir' ? 'dir' : 'file',
        addedAt: item.addedAt || null,
        available,
        // 以下来自索引，没有索引时为 null/默认值，UI 据此显示"待解析"
        mediaKind: meta?.kind || null,
        kindLabel: meta?.kindLabel || null,
        pages: Number.isInteger(meta?.pages) ? meta.pages : null,
        chars: Number.isInteger(meta?.chars) ? meta.chars : null,
        hasTextLayer: meta?.hasTextLayer === true,
        indexNote: meta?.note || '',
        indexed: Boolean(meta),
      })
    }
    return list
  }

  /**
   * 给所有可用材料建立/刷新文本索引（docx/pptx/pdf/文本），图片只记元信息。
   * 单个材料失败不会中断，结果里返回失败清单。
   */
  async syncMaterials(options = {}) {
    const target = options.materials || this.materials
    const list = (target || []).filter((item) => item && item.path)
    if (list.length === 0) return { indexed: [], skipped: [], failed: [] }
    const result = await materialIndex.syncAll(this.root, list, options)
    if (this.info?.writable) this.materials = await this.loadMaterials()
    return result
  }

  /** 后台跑一次索引，同一时刻只跑一个。 */
  scheduleIndexing() {
    if (this.indexing) return this.indexing
    this.indexing = this.syncMaterials()
      .then((result) => {
        if (result.indexed.length > 0 || result.failed.length > 0) {
          try {
            this.onMaterialsIndexed?.(result, this.listMaterials())
          } catch {
            /* 通知失败不影响索引结果 */
          }
        }
        return result
      })
      .catch(() => null)
      .finally(() => {
        this.indexing = null
      })
    return this.indexing
  }

  /** 索引材料时更新的材料元信息（UI 用来增量刷新一行）。 */
  materialMeta(id) {
    const item = this.materials.find((entry) => entry.id === id)
    return item ? { ...item } : null
  }

  listMaterials() {
    return this.materials.map((item) => ({ ...item }))
  }

  materialGrants() {
    return this.materials
      .filter((item) => item.available)
      .map((item) => materialIndex.grantOf(this.root, item))
  }

  async addMaterials(paths) {
    const task = this.materialQueue.then(() => this.addMaterialsNow(paths))
    this.materialQueue = task.catch(() => {})
    return task
  }

  async addMaterialsNow(paths) {
    if (!this.root || !this.storage) {
      throw new WorkspaceError('NOT_FOUND', '尚未打开工作区')
    }
    if (!this.info?.writable) {
      throw new WorkspaceError('NOT_WRITABLE', '当前工作区是只读的，不能添加材料')
    }
    if (!Array.isArray(paths) || paths.length === 0) {
      throw new WorkspaceError('INVALID_INPUT', '请选择要添加的材料')
    }
    const list = [...this.materials]
    const added = []
    let skipped = 0
    for (const input of paths.slice(0, MAX_MATERIALS)) {
      if (typeof input !== 'string' || !path.isAbsolute(input)) {
        skipped += 1
        continue
      }
      let real
      let stat
      try {
        real = await fs.realpath(input)
        stat = await fs.stat(real)
      } catch {
        skipped += 1
        continue
      }
      if (list.length >= MAX_MATERIALS || list.some((item) => item.path === real)) {
        skipped += 1
        continue
      }
      const item = {
        id: crypto.randomUUID(),
        name: path.basename(real),
        path: real,
        kind: stat.isDirectory() ? 'dir' : 'file',
        addedAt: new Date().toISOString(),
      }
      list.push(item)
      added.push(item)
    }
    if (added.length === 0) {
      return { added: [], skipped, materials: this.listMaterials() }
    }
    const record = await this.storage.read(MATERIALS_FILE).catch(() => null)
    await this.storage.write(
      MATERIALS_FILE,
      list.map(({ id, name, path: filePath, kind, addedAt }) => ({ id, name, path: filePath, kind, addedAt })),
      { expectedVersion: record?.version || 0 },
    )
    this.materials = await this.loadMaterials()
    const addedIds = new Set(added.map((entry) => entry.id))
    if (addedIds.size > 0) {
      await this.syncMaterials({ materials: this.materials.filter((item) => addedIds.has(item.id)) })
    }
    return { added: this.materials.filter((item) => added.some((entry) => entry.id === item.id)), skipped, materials: this.listMaterials() }
  }

  async removeMaterial(id) {
    const task = this.materialQueue.then(() => this.removeMaterialNow(id))
    this.materialQueue = task.catch(() => {})
    return task
  }

  async removeMaterialNow(id) {
    if (!this.storage) throw new WorkspaceError('NOT_FOUND', '尚未打开工作区')
    if (!this.info?.writable) {
      throw new WorkspaceError('NOT_WRITABLE', '当前工作区是只读的，不能移除材料')
    }
    const list = this.materials.filter((item) => item.id !== id)
    if (list.length === this.materials.length) {
      throw new WorkspaceError('NOT_FOUND', '没有找到这份材料')
    }
    const record = await this.storage.read(MATERIALS_FILE).catch(() => null)
    await this.storage.write(
      MATERIALS_FILE,
      list.map(({ id: itemId, name, path: filePath, kind, addedAt }) => ({ id: itemId, name, path: filePath, kind, addedAt })),
      { expectedVersion: record?.version || 0 },
    )
    await materialIndex.removeIndex(this.root, id)
    this.materials = await this.loadMaterials()
    return this.listMaterials()
  }

  get current() {
    return this.info
  }

  async readFile(relative) {
    if (!this.root) {
      throw new WorkspaceError('NOT_FOUND', '尚未打开工作区')
    }
    if (typeof relative !== 'string' || !relative.trim()) {
      throw new WorkspaceError('INVALID_INPUT', '缺少文件路径')
    }
    const normalized = relative.replace(/\\/g, '/')
    if (normalized === AINOTE_DIR || normalized.startsWith(`${AINOTE_DIR}/`)) {
      throw new WorkspaceError('PERMISSION_DENIED', '.ainote 是内部目录，不对外预览')
    }

    const target = resolveInside(this.root, normalized)

    let realRoot
    let realTarget
    try {
      realRoot = await fs.realpath(this.root)
      realTarget = await fs.realpath(target)
    } catch {
      throw new WorkspaceError('NOT_FOUND', '文件不存在')
    }
    const realRelative = path.relative(realRoot, realTarget)
    if (
      realRelative.startsWith('..')
      || path.isAbsolute(realRelative)
      || realRelative === AINOTE_DIR
      || realRelative.startsWith(`${AINOTE_DIR}${path.sep}`)
    ) {
      throw new WorkspaceError('PERMISSION_DENIED', '文件不在当前工作区可预览范围内')
    }

    const stat = await fs.stat(realTarget)
    if (!stat.isFile()) {
      throw new WorkspaceError('INVALID_INPUT', '只能打开文件')
    }
    if (stat.size > MAX_FILE_BYTES) {
      throw new WorkspaceError('UNSUPPORTED', '文件超过 2 MB，暂不支持预览')
    }

    const format = formatOf(realTarget)
    if (!TEXT_EXTENSIONS.has(format)) {
      throw new WorkspaceError('UNSUPPORTED', `暂不支持预览 .${format} 文件`)
    }

    const buffer = await fs.readFile(realTarget)
    if (buffer.includes(0)) {
      throw new WorkspaceError('UNSUPPORTED', '这是二进制文件，暂不支持预览')
    }

    let text = buffer.toString('utf8')
    if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1)

    return {
      path: normalized,
      name: path.basename(realTarget),
      format,
      size: stat.size,
      mtimeMs: stat.mtimeMs,
      version: versionOf(buffer),
      text,
    }
  }

  /**
   * 保存文本文件。baseVersion 是打开时 readFile 返回的内容版本；
   * 磁盘内容变了就返回 CONFLICT，不覆盖外部修改。
   */
  async saveFile(relative, text, baseVersion) {
    if (!this.root) {
      throw new WorkspaceError('NOT_FOUND', '尚未打开工作区')
    }
    if (!this.info?.writable) {
      throw new WorkspaceError('NOT_WRITABLE', '当前工作区是只读的')
    }
    if (typeof relative !== 'string' || !relative.trim()) {
      throw new WorkspaceError('INVALID_INPUT', '缺少文件路径')
    }
    if (typeof text !== 'string') {
      throw new WorkspaceError('INVALID_INPUT', '文件内容必须是文本')
    }
    if (typeof baseVersion !== 'string' || !baseVersion) {
      throw new WorkspaceError('INVALID_INPUT', '缺少打开时的文件版本')
    }
    if (Buffer.byteLength(text, 'utf8') > MAX_FILE_BYTES) {
      throw new WorkspaceError('UNSUPPORTED', '文件超过 2 MB，暂不支持保存')
    }

    const normalized = relative.replace(/\\/g, '/')
    if (normalized === AINOTE_DIR || normalized.startsWith(`${AINOTE_DIR}/`)) {
      throw new WorkspaceError('PERMISSION_DENIED', '.ainote 是内部目录，不允许写入')
    }

    const target = resolveInside(this.root, normalized)
    let realRoot
    let realTarget
    try {
      realRoot = await fs.realpath(this.root)
      realTarget = await fs.realpath(target)
    } catch {
      throw new WorkspaceError('NOT_FOUND', '文件不存在')
    }
    const realRelative = path.relative(realRoot, realTarget)
    if (
      realRelative.startsWith('..')
      || path.isAbsolute(realRelative)
      || realRelative === AINOTE_DIR
      || realRelative.startsWith(`${AINOTE_DIR}${path.sep}`)
    ) {
      throw new WorkspaceError('PERMISSION_DENIED', '文件不在当前工作区内')
    }

    const stat = await fs.stat(realTarget)
    if (!stat.isFile()) {
      throw new WorkspaceError('INVALID_INPUT', '只能保存文件')
    }
    if (!TEXT_EXTENSIONS.has(formatOf(realTarget))) {
      throw new WorkspaceError('UNSUPPORTED', `暂不支持保存 .${formatOf(realTarget)} 文件`)
    }

    const current = await fs.readFile(realTarget)
    if (baseVersion && versionOf(current) !== baseVersion) {
      throw new WorkspaceError('CONFLICT', '文件已被外部修改，未保存')
    }
    if (current.includes(0)) {
      throw new WorkspaceError('UNSUPPORTED', '这是二进制文件，不能保存')
    }

    await atomicWriteText(realTarget, text)
    const next = await fs.readFile(realTarget)
    const nextStat = await fs.stat(realTarget)
    return {
      path: normalized,
      name: path.basename(realTarget),
      format: formatOf(realTarget),
      size: nextStat.size,
      mtimeMs: nextStat.mtimeMs,
      version: versionOf(next),
      text: next.toString('utf8'),
    }
  }

  /**
   * 新建笔记文件。只允许 笔记/ 与 作业/ 下的 .md/.markdown/.txt；
   * 不覆盖已有文件（EEXIST 转 CONFLICT），返回与 readFile 相同的记录。
   */
  async createFile(relative, text = '') {
    if (!this.storage || !this.root) {
      throw new WorkspaceError('NOT_FOUND', '尚未打开工作区')
    }
    if (!this.info?.writable) {
      throw new WorkspaceError('NOT_WRITABLE', '当前工作区是只读的')
    }
    if (typeof relative !== 'string' || !relative.trim()) {
      throw new WorkspaceError('INVALID_INPUT', '缺少文件路径')
    }
    if (typeof text !== 'string') {
      throw new WorkspaceError('INVALID_INPUT', '文件内容必须是文本')
    }
    if (Buffer.byteLength(text, 'utf8') > MAX_FILE_BYTES) {
      throw new WorkspaceError('UNSUPPORTED', '文件超过 2 MB，暂不支持写入')
    }

    const normalized = relative.replace(/\\/g, '/').trim()
    const segments = normalized.split('/').filter(Boolean)
    if (segments.length === 0 || segments.some((part) => part === '.' || part === '..')) {
      throw new WorkspaceError('INVALID_INPUT', '文件路径不合法')
    }
    const top = segments.slice(0, 2).join('/')
    if (top !== NOTES_DIR.replace(/\\/g, '/') && top !== ASSIGNMENTS_DIR.replace(/\\/g, '/')) {
      throw new WorkspaceError('INVALID_INPUT', `新文件只能建在 ${NOTES_DIR}/ 或 ${ASSIGNMENTS_DIR}/ 下`)
    }
    if (segments.length === 1) {
      throw new WorkspaceError('INVALID_INPUT', '缺少文件名')
    }
    const format = formatOf(segments[segments.length - 1])
    if (!CREATE_EXTENSIONS.has(format)) {
      throw new WorkspaceError('UNSUPPORTED', '新建文件只支持 .md、.markdown、.txt')
    }

    const target = resolveInside(this.root, normalized)
    const parent = path.dirname(target)
    await fs.mkdir(parent, { recursive: true })

    const realRoot = await fs.realpath(this.root)
    const realParent = await fs.realpath(parent)
    const parentRelative = path.relative(realRoot, realParent)
    if (
      parentRelative.startsWith('..')
      || path.isAbsolute(parentRelative)
      || parentRelative === AINOTE_DIR
      || parentRelative.startsWith(`${AINOTE_DIR}${path.sep}`)
    ) {
      throw new WorkspaceError('PERMISSION_DENIED', '不能在这个位置新建文件')
    }

    try {
      await fs.writeFile(target, text, { encoding: 'utf8', flag: 'wx' })
    } catch (error) {
      if (error.code === 'EEXIST') {
        throw new WorkspaceError('CONFLICT', '同名文件已存在，未覆盖')
      }
      throw error
    }

    return this.readFile(normalized)
  }

  /** 本工作区启用了哪些技能：只存 id 与启用时的版本，不复制正文。 */
  async readSkillRecord() {
    if (!this.storage) return { enabled: [], revision: 0 }
    const record = await this.storage.read(SKILLS_FILE)
    if (!record) return { enabled: [], revision: 0 }
    const value = record.value
    const list = Array.isArray(value?.enabled) ? value.enabled : []
    const enabled = list
      .filter((item) => item && typeof item.id === 'string')
      .map((item) => ({
        id: item.id,
        version: typeof item.version === 'string' ? item.version : '0.0.0',
        enabledAt: typeof item.enabledAt === 'string' ? item.enabledAt : null,
      }))
    return { enabled, revision: record.version }
  }

  requireWritable() {
    if (!this.storage) throw new WorkspaceError('NOT_FOUND', '尚未打开工作区')
    if (!this.info || this.info.writable === false) {
      throw new WorkspaceError('NOT_WRITABLE', '当前工作区只读，无法修改启用记录')
    }
  }

  async skillEnable(id, version) {
    this.requireWritable()
    if (typeof id !== 'string' || !id.trim()) {
      throw new WorkspaceError('INVALID_INPUT', '缺少技能 id')
    }
    const target = id.trim()
    const { enabled: current, revision } = await this.readSkillRecord()
    if (!current.some((item) => item.id === target)) {
      if (current.length >= MAX_ENABLED_SKILLS) {
        throw new WorkspaceError('INVALID_INPUT', `本工作区最多启用 ${MAX_ENABLED_SKILLS} 个技能`)
      }
      current.push({
        id: target,
        version: typeof version === 'string' && version ? version : '0.0.0',
        enabledAt: new Date().toISOString(),
      })
      await this.storage.write(SKILLS_FILE, { schemaVersion: SCHEMA_VERSION, enabled: current }, { expectedVersion: revision })
    }
    return { enabled: current, id: target }
  }

  async skillDisable(id) {
    this.requireWritable()
    const target = String(id || '').trim()
    if (!target) throw new WorkspaceError('INVALID_INPUT', '缺少技能 id')
    const { enabled: current, revision } = await this.readSkillRecord()
    if (current.some((item) => item.id === target)) {
      const next = current.filter((item) => item.id !== target)
      await this.storage.write(SKILLS_FILE, { schemaVersion: SCHEMA_VERSION, enabled: next }, { expectedVersion: revision })
      return { enabled: next, id: target }
    }
    return { enabled: current, id: target }
  }

  /** 本工作区启用了哪些拓展：记录 id、版本与逐工作区授予的权限。 */
  async readExtensionRecord() {
    if (!this.storage) return { enabled: [], revision: 0 }
    const record = await this.storage.read(EXTENSIONS_FILE)
    if (!record) return { enabled: [], revision: 0 }
    const list = Array.isArray(record.value?.enabled) ? record.value.enabled : []
    const enabled = list
      .filter((item) => item && typeof item.id === 'string')
      .map((item) => ({
        id: item.id,
        version: typeof item.version === 'string' ? item.version : '0.0.0',
        enabledAt: typeof item.enabledAt === 'string' ? item.enabledAt : null,
        grants: Array.isArray(item.grants) ? item.grants.filter((p) => typeof p === 'string') : [],
      }))
    return { enabled, revision: record.version }
  }

  async extensionEnable(id, version, grants = []) {
    this.requireWritable()
    if (typeof id !== 'string' || !id.trim()) {
      throw new WorkspaceError('INVALID_INPUT', '缺少拓展 id')
    }
    const target = id.trim()
    if (!Array.isArray(grants)) throw new WorkspaceError('INVALID_INPUT', '权限必须是数组')
    const grantList = [...new Set(grants.filter((item) => typeof item === 'string' && item.trim()).map((item) => item.trim()))]

    const { enabled: current, revision } = await this.readExtensionRecord()
    const existing = current.find((item) => item.id === target)
    if (existing) {
      // 再次启用只更新授权与版本，不动启用时间。
      existing.grants = grantList
      existing.version = typeof version === 'string' && version ? version : existing.version
      await this.storage.write(EXTENSIONS_FILE, { schemaVersion: SCHEMA_VERSION, enabled: current }, { expectedVersion: revision })
      return { enabled: current, id: target }
    }
    if (current.length >= MAX_ENABLED_EXTENSIONS) {
      throw new WorkspaceError('INVALID_INPUT', `本工作区最多启用 ${MAX_ENABLED_EXTENSIONS} 个拓展`)
    }
    current.push({
      id: target,
      version: typeof version === 'string' && version ? version : '0.0.0',
      enabledAt: new Date().toISOString(),
      grants: grantList,
    })
    await this.storage.write(EXTENSIONS_FILE, { schemaVersion: SCHEMA_VERSION, enabled: current }, { expectedVersion: revision })
    return { enabled: current, id: target }
  }

  async extensionDisable(id) {
    this.requireWritable()
    const target = String(id || '').trim()
    if (!target) throw new WorkspaceError('INVALID_INPUT', '缺少拓展 id')
    const { enabled: current, revision } = await this.readExtensionRecord()
    if (current.some((item) => item.id === target)) {
      const next = current.filter((item) => item.id !== target)
      await this.storage.write(EXTENSIONS_FILE, { schemaVersion: SCHEMA_VERSION, enabled: next }, { expectedVersion: revision })
      return { enabled: next, id: target }
    }
    return { enabled: current, id: target }
  }

  async close() {
    const storage = this.storage
    this.root = null
    this.info = null
    this.storage = null
    this.notesStore = null
    if (storage) await storage.releaseWriter().catch(() => {})
  }
}

module.exports = {
  WorkspaceService,
  WorkspaceError,
  inspect,
  resolveInside,
  MAX_FILE_BYTES,
  AINOTE_DIR,
  NOTES_DIR,
  ASSIGNMENTS_DIR,
  CREATE_EXTENSIONS,
  WORKSPACE_FILE,
  SCHEMA_VERSION,
}
