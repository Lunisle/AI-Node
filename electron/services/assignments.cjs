'use strict'

const fs = require('node:fs')
const path = require('node:path')

const FIELDS = ['name', 'subject', 'startDate', 'dueDate', 'content', 'source']
const STATUSES = new Set(['todo', 'pending', 'done'])
const LEGACY_NAME = 'assignments.json'
const ITEM_PATTERN = /^hwItem_(\d+)\.json$/
const PROTOCOL_NAME = 'protocol.md'
const INBOX_NAME = 'inbox'

function normalizeText(value) {
  return typeof value === 'string' ? value.trim() : ''
}

function normalizeEntry(raw) {
  const entry = {
    name: normalizeText(raw?.name),
    subject: normalizeText(raw?.subject),
    startDate: normalizeText(raw?.startDate),
    dueDate: normalizeText(raw?.dueDate),
    content: normalizeText(raw?.content),
    source: normalizeText(raw?.source),
  }
  return entry.name ? entry : null
}

function dedupeKey(item) {
  return [item.name, item.subject, item.startDate, item.dueDate, item.source].join('\u0001')
}

class AssignmentStore {
  constructor({ dir, builtinDir }) {
    this.dir = dir
    this.builtinProtocol = path.join(builtinDir, 'assignments', PROTOCOL_NAME)
    this.legacyFile = path.join(dir, LEGACY_NAME)
    this.protocolFile = path.join(dir, PROTOCOL_NAME)
    this.inboxDir = path.join(dir, INBOX_NAME)
    this.items = []
    this.onChange = null
    this.watcher = null
    this.inboxWatcher = null
    this.timer = null
  }

  ensure() {
    fs.mkdirSync(this.dir, { recursive: true })
    fs.mkdirSync(this.inboxDir, { recursive: true })
    const template = fs.readFileSync(this.builtinProtocol, 'utf8')
    const protocol = template
      .replaceAll('{{INBOX_DIR}}', this.inboxDir)
      .replaceAll('{{ITEMS_DIR}}', this.dir)
      .replaceAll('{{STORE_FILE}}', path.join(this.dir, 'hwItem_01.json'))
    fs.writeFileSync(this.protocolFile, protocol, 'utf8')
    this.migrateLegacy()
    this.load()
    this.ingestInbox()
  }

  info() {
    return {
      protocolPath: this.protocolFile,
      itemsDir: this.dir,
      inboxDir: this.inboxDir,
      protocol: fs.existsSync(this.protocolFile) ? fs.readFileSync(this.protocolFile, 'utf8') : '',
    }
  }

  itemFile(id) {
    return path.join(this.dir, `${id}.json`)
  }

  nextItemId() {
    let max = 0
    let names = []
    try {
      names = fs.readdirSync(this.dir)
    } catch {
      names = []
    }
    for (const name of names) {
      const match = name.match(ITEM_PATTERN)
      if (match) max = Math.max(max, Number(match[1]))
    }
    return `hwItem_${String(max + 1).padStart(2, '0')}`
  }

  migrateLegacy() {
    if (!fs.existsSync(this.legacyFile)) return
    let list = []
    try {
      const data = JSON.parse(fs.readFileSync(this.legacyFile, 'utf8'))
      list = Array.isArray(data?.assignments) ? data.assignments : []
    } catch {
      list = []
    }
    for (const raw of list) {
      if (!raw || typeof raw !== 'object' || !normalizeText(raw.name)) continue
      const id = this.nextItemId()
      const item = {
        name: normalizeText(raw.name),
        subject: normalizeText(raw.subject),
        startDate: normalizeText(raw.startDate),
        dueDate: normalizeText(raw.dueDate),
        content: normalizeText(raw.content),
        source: normalizeText(raw.source),
        status: STATUSES.has(raw.status) ? raw.status : 'pending',
        createdAt: normalizeText(raw.createdAt) || new Date().toISOString(),
        updatedAt: normalizeText(raw.updatedAt) || new Date().toISOString(),
      }
      this.writeItem(id, item)
    }
    fs.rmSync(this.legacyFile, { force: true })
  }

  writeItem(id, item) {
    const file = this.itemFile(id)
    const tmp = `${file}.tmp`
    fs.writeFileSync(tmp, JSON.stringify(item, null, 2), 'utf8')
    fs.renameSync(tmp, file)
  }

  load() {
    let names = []
    try {
      names = fs.readdirSync(this.dir).filter((name) => ITEM_PATTERN.test(name))
    } catch {
      names = []
    }
    this.items = names
      .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))
      .map((name) => {
        try {
          const raw = JSON.parse(fs.readFileSync(path.join(this.dir, name), 'utf8'))
          const nameValue = normalizeText(raw?.name)
          if (!nameValue) return null
          return {
            id: path.basename(name, '.json'),
            name: nameValue,
            subject: normalizeText(raw.subject),
            startDate: normalizeText(raw.startDate),
            dueDate: normalizeText(raw.dueDate),
            content: normalizeText(raw.content),
            source: normalizeText(raw.source),
            status: STATUSES.has(raw.status) ? raw.status : 'pending',
            createdAt: normalizeText(raw.createdAt) || new Date().toISOString(),
            updatedAt: normalizeText(raw.updatedAt) || new Date().toISOString(),
          }
        } catch {
          return null
        }
      })
      .filter(Boolean)
    return this.items
  }

  save() {
    const keep = new Set(this.items.map((item) => `${item.id}.json`))
    for (const item of this.items) {
      const { id, ...data } = item
      this.writeItem(id, data)
    }
    let names = []
    try {
      names = fs.readdirSync(this.dir).filter((name) => ITEM_PATTERN.test(name))
    } catch {
      names = []
    }
    for (const name of names) {
      if (!keep.has(name)) fs.rmSync(path.join(this.dir, name), { force: true })
    }
    this.emit()
  }

  emit() {
    this.onChange?.()
  }

  list() {
    return [...this.items]
  }

  ingestInbox() {
    let changed = false
    let files = []
    try {
      files = fs.readdirSync(this.inboxDir).filter((name) => name.toLowerCase().endsWith('.json'))
    } catch {
      return false
    }
    const existing = new Set(this.items.map(dedupeKey))
    for (const file of files) {
      const full = path.join(this.inboxDir, file)
      let imported = []
      try {
        const data = JSON.parse(fs.readFileSync(full, 'utf8'))
        const rawList = Array.isArray(data) ? data : Array.isArray(data?.assignments) ? data.assignments : []
        const now = new Date().toISOString()
        for (const raw of rawList) {
          const entry = normalizeEntry(raw)
          if (!entry) continue
          const key = dedupeKey(entry)
          if (existing.has(key)) continue
          existing.add(key)
          const id = this.nextItemId()
          imported.push({
            id,
            ...entry,
            status: 'pending',
            createdAt: now,
            updatedAt: now,
          })
          // 占位，避免同批次连续条目拿到同一个编号
          fs.writeFileSync(this.itemFile(id), '{}', 'utf8')
        }
      } catch (error) {
        console.warn('[assignments] 跳过无法解析的收件箱文件:', file, error?.message || error)
        continue
      }
      if (imported.length) {
        this.items.push(...imported)
        changed = true
      }
      try {
        const archive = path.join(this.inboxDir, 'processed')
        fs.mkdirSync(archive, { recursive: true })
        fs.renameSync(full, path.join(archive, `${Date.now()}-${file}`))
      } catch {
        fs.rmSync(full, { force: true })
      }
    }
    if (changed) this.save()
    return changed
  }

  update(id, patch) {
    const item = this.items.find((entry) => entry.id === id)
    if (!item) return null
    const next = { ...item }
    for (const field of FIELDS) {
      if (Object.prototype.hasOwnProperty.call(patch || {}, field)) {
        next[field] = normalizeText(patch[field])
      }
    }
    if (!next.name) {
      const error = new Error('作业名称不能为空')
      error.reason = 'INVALID_INPUT'
      throw error
    }
    Object.assign(item, next)
    item.updatedAt = new Date().toISOString()
    this.save()
    return item
  }

  create(patch) {
    const entry = normalizeEntry(patch)
    if (!entry) return null
    const now = new Date().toISOString()
    const item = {
      id: this.nextItemId(),
      ...entry,
      status: 'pending',
      createdAt: now,
      updatedAt: now,
    }
    this.items.push(item)
    this.save()
    return item
  }

  setStatus(id, status) {
    if (!STATUSES.has(status)) return null
    const item = this.items.find((entry) => entry.id === id)
    if (!item) return null
    item.status = status
    item.updatedAt = new Date().toISOString()
    this.save()
    return item
  }

  remove(id) {
    const index = this.items.findIndex((entry) => entry.id === id)
    if (index < 0) return false
    this.items.splice(index, 1)
    this.save()
    return true
  }

  refresh() {
    const had = this.ingestInbox()
    const snapshot = JSON.stringify(this.items)
    this.load()
    if (!had && JSON.stringify(this.items) !== snapshot) this.emit()
    return this.list()
  }

  startWatching() {
    if (this.watcher) return
    const schedule = () => {
      clearTimeout(this.timer)
      this.timer = setTimeout(() => {
        try {
          this.refresh()
        } catch (error) {
          console.warn('[assignments] 刷新失败:', error?.message || error)
        }
      }, 400)
    }
    try {
      this.watcher = fs.watch(this.dir, { recursive: false }, schedule)
      this.inboxWatcher = fs.watch(this.inboxDir, { recursive: false }, schedule)
    } catch (error) {
      console.warn('[assignments] 监听作业目录失败:', error?.message || error)
    }
  }

  stopWatching() {
    clearTimeout(this.timer)
    try {
      this.watcher?.close()
    } catch {
      // ignore
    }
    try {
      this.inboxWatcher?.close()
    } catch {
      // ignore
    }
    this.watcher = null
    this.inboxWatcher = null
  }
}

module.exports = { AssignmentStore }
