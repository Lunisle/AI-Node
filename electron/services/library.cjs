'use strict'

const fs = require('node:fs/promises')
const path = require('node:path')
const { createRecordStore, RecordError } = require('./record-store.cjs')

const SKILLS_FILE = 'skills.json'
const EXTENSIONS_FILE = 'extensions.json'
const SCHEMA_VERSION = 1

const LIMITS = {
  maxSkills: 50,
  maxNameChars: 60,
  maxDescriptionChars: 200,
  maxContentChars: 8000,
  maxLibraryBytes: 512 * 1024,
}

const SKILL_ID_RE = /^[a-z0-9][a-z0-9.-]{2,63}$/
const SLUG_RE = /^[a-z0-9][a-z0-9-]*$/
const VERSION_RE = /^\d+\.\d+\.\d+$/
const SOURCES = new Set(['builtin', 'local', 'ai', 'library'])

function fail(reason, message) {
  return new RecordError(reason, message)
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function emptyValue() {
  return { schemaVersion: SCHEMA_VERSION, disabledBuiltinIds: [], items: [] }
}

function compareVersion(a, b) {
  const pa = a.split('.').map(Number)
  const pb = b.split('.').map(Number)
  for (let i = 0; i < 3; i += 1) {
    if (pa[i] !== pb[i]) return pa[i] - pb[i]
  }
  return 0
}

function bumpPatch(version) {
  if (!VERSION_RE.test(version || '')) return '1.0.1'
  const [major, minor, patch] = version.split('.').map(Number)
  return `${major}.${minor}.${patch + 1}`
}

function slugify(text) {
  const ascii = String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32)
  if (ascii.length >= 3 && SLUG_RE.test(ascii)) return ascii
  return `skill-${Date.now().toString(36)}`
}

function normalizeText(value, maxChars, field) {
  if (typeof value !== 'string') throw fail('INVALID_INPUT', `${field}必须是字符串`)
  const text = value.trim()
  if (!text) throw fail('INVALID_INPUT', `${field}不能为空`)
  if (text.length > maxChars) {
    throw fail('INVALID_INPUT', `${field}最多 ${maxChars} 个字符，当前 ${text.length}`)
  }
  return text
}

/**
 * 全局库（应用级，跨工作区）：技能正文的唯一权威。
 *
 * 内置技能在 `electron/builtin/skills.json` + `skills/*.md`，读时合并、不复制进
 * 用户库；用户库只存自建技能与“停用了哪些内置技能”。工作区记录只存 id，
 * 由 workspace.cjs 负责。
 */
class Library {
  constructor(options = {}) {
    const dir = options.dir
    if (typeof dir !== 'string' || !path.isAbsolute(dir)) {
      throw fail('INVALID_INPUT', '全局库必须是绝对路径')
    }
    this.dir = path.resolve(dir)
    this.builtinDir = options.builtinDir || path.join(__dirname, '..', 'builtin')
    this.store = createRecordStore(this.dir, { label: '全局技能库' })
    // 由 main 注入：删除技能前检查当前工作区是否引用了它。
    this.isReferenced = typeof options.isReferenced === 'function' ? options.isReferenced : null
    this.builtinCache = null
    this.builtinCacheAt = 0
  }

  async loadBuiltin() {
    const now = Date.now()
    if (this.builtinCache && now - this.builtinCacheAt < 5000) return this.builtinCache
    const indexPath = path.join(this.builtinDir, 'skills.json')
    let index
    try {
      index = JSON.parse(await fs.readFile(indexPath, 'utf8'))
    } catch (error) {
      if (error.code === 'ENOENT') {
        this.builtinCache = []
        this.builtinCacheAt = now
        return this.builtinCache
      }
      throw error
    }
    const entries = Array.isArray(index?.skills) ? index.skills : []
    const skills = []
    for (const entry of entries) {
      if (!isPlainObject(entry) || !SKILL_ID_RE.test(String(entry.id || ''))) continue
      if (!entry.id.startsWith('builtin.')) continue
      try {
        const content = await fs.readFile(path.join(this.builtinDir, 'skills', entry.file), 'utf8')
        skills.push({
          id: entry.id,
          name: String(entry.name || entry.id).slice(0, LIMITS.maxNameChars),
          description: String(entry.description || '').slice(0, LIMITS.maxDescriptionChars),
          content: content.trim(),
          version: VERSION_RE.test(entry.version || '') ? entry.version : '1.0.0',
          builtin: true,
          source: 'builtin',
          createdAt: null,
          updatedAt: null,
        })
      } catch {
        // 内置文件缺失时跳过，不让整个库不可用。
      }
    }
    this.builtinCache = skills
    this.builtinCacheAt = now
    return skills
  }

  async readValue() {
    const record = await this.store.read(SKILLS_FILE)
    if (!record) return { value: emptyValue(), revision: 0 }
    const value = record.value
    if (!isPlainObject(value)) throw fail('CONFLICT', '全局技能库格式不正确')
    const schemaVersion = Number(value.schemaVersion) || 0
    if (schemaVersion > SCHEMA_VERSION) {
      throw fail('UNSUPPORTED', `全局技能库版本 ${schemaVersion} 高于当前应用支持的 ${SCHEMA_VERSION}`)
    }
    const disabled = Array.isArray(value.disabledBuiltinIds)
      ? value.disabledBuiltinIds.filter((id) => typeof id === 'string')
      : []
    const items = Array.isArray(value.items) ? value.items.filter(isPlainObject) : []
    return {
      value: { schemaVersion: SCHEMA_VERSION, disabledBuiltinIds: disabled, items },
      revision: record.version,
    }
  }

  async listSkills() {
    const { value, revision } = await this.readValue()
    const builtin = await this.loadBuiltin()
    const disabled = new Set(value.disabledBuiltinIds)
    const merged = [
      ...builtin.map((skill) => ({ ...skill, enabledGlobally: !disabled.has(skill.id) })),
      ...value.items.map((skill) => this.normalizeStoredSkill(skill)),
    ]
    return {
      skills: merged,
      revision,
      limits: { ...LIMITS },
    }
  }

  normalizeStoredSkill(skill) {
    return {
      id: String(skill.id || ''),
      name: String(skill.name || ''),
      description: String(skill.description || ''),
      content: String(skill.content || ''),
      version: VERSION_RE.test(skill.version || '') ? skill.version : '1.0.0',
      builtin: false,
      enabledGlobally: skill.enabledGlobally !== false,
      source: SOURCES.has(skill.source) && skill.source !== 'builtin' ? skill.source : 'local',
      createdAt: skill.createdAt || null,
      updatedAt: skill.updatedAt || null,
    }
  }

  async saveSkill(input) {
    if (!isPlainObject(input)) throw fail('INVALID_INPUT', '技能内容缺失')
    const { value, revision } = await this.readValue()
    const now = new Date().toISOString()
    const name = normalizeText(input.name, LIMITS.maxNameChars, '技能名称')
    const description = normalizeText(input.description, LIMITS.maxDescriptionChars, '技能简介')
    const content = normalizeText(input.content, LIMITS.maxContentChars, '技能正文')

    const id = String(input.id || '').trim()
    const isNew = !id
    const targetId = isNew ? `user.${slugify(name)}` : id
    if (!SKILL_ID_RE.test(targetId)) {
      throw fail('INVALID_INPUT', '技能 id 只能用小写字母、数字、点和短横线（3–64 位）')
    }
    if (targetId.startsWith('builtin.')) {
      throw fail('PERMISSION_DENIED', '内置技能不能改正文，可以停用或另存为自建技能')
    }
    if (!targetId.startsWith('user.')) {
      throw fail('INVALID_INPUT', '自建技能 id 必须以 user. 开头')
    }

    const index = value.items.findIndex((item) => item.id === targetId)
    if (!isNew && index < 0) throw fail('NOT_FOUND', '技能不存在')
    if (isNew && index >= 0) throw fail('CONFLICT', '同名技能已存在，请换个名字')

    const current = index >= 0 ? value.items[index] : null
    const nextVersion = current
      ? (current.content === content ? current.version : bumpPatch(current.version))
      : '1.0.0'
    const entry = {
      id: targetId,
      name,
      description,
      content,
      version: VERSION_RE.test(String(input.version || '')) && input.version && !current
        ? input.version
        : nextVersion,
      builtin: false,
      enabledGlobally: current ? current.enabledGlobally !== false : input.enabledGlobally !== false,
      source: SOURCES.has(input.source) && input.source !== 'builtin' ? input.source : 'local',
      createdAt: current?.createdAt || now,
      updatedAt: now,
    }

    const items = current
      ? value.items.map((item, i) => (i === index ? entry : item))
      : [...value.items, entry]
    if (items.length > LIMITS.maxSkills) {
      throw fail('INVALID_INPUT', `技能数量已达上限 ${LIMITS.maxSkills}，请先删除不用的技能`)
    }
    const nextValue = { ...value, items }
    const bytes = Buffer.byteLength(JSON.stringify(nextValue), 'utf8')
    if (bytes > LIMITS.maxLibraryBytes) {
      throw fail('INVALID_INPUT', `技能库超过 ${Math.round(LIMITS.maxLibraryBytes / 1024)} KB，请删减正文`)
    }

    const written = await this.store.write(SKILLS_FILE, nextValue, { expectedVersion: revision })
    return { skill: this.normalizeStoredSkill(entry), revision: written.version }
  }

  async deleteSkill(id) {
    const target = String(id || '')
    if (!SKILL_ID_RE.test(target)) throw fail('INVALID_INPUT', '技能 id 不合法')
    if (target.startsWith('builtin.')) {
      throw fail('PERMISSION_DENIED', '内置技能不能删除，只能停用')
    }
    const { value, revision } = await this.readValue()
    const index = value.items.findIndex((item) => item.id === target)
    if (index < 0) throw fail('NOT_FOUND', '技能不存在')

    let referencedBy = []
    if (this.isReferenced) {
      try {
        referencedBy = (await this.isReferenced(target)) || []
      } catch {
        referencedBy = []
      }
    }

    const items = value.items.filter((item) => item.id !== target)
    const written = await this.store.write(SKILLS_FILE, { ...value, items }, { expectedVersion: revision })
    return { id: target, deleted: true, referencedBy, revision: written.version }
  }

  async setSkillGlobal(id, enabled) {
    const target = String(id || '')
    if (!SKILL_ID_RE.test(target)) throw fail('INVALID_INPUT', '技能 id 不合法')
    const { value, revision } = await this.readValue()
    const builtin = await this.loadBuiltin()
    const isBuiltin = builtin.some((skill) => skill.id === target)
    if (!isBuiltin) {
      const index = value.items.findIndex((item) => item.id === target)
      if (index < 0) throw fail('NOT_FOUND', '技能不存在')
      const items = value.items.map((item, i) => (i === index ? { ...item, enabledGlobally: Boolean(enabled) } : item))
      const written = await this.store.write(SKILLS_FILE, { ...value, items }, { expectedVersion: revision })
      return { id: target, enabled: Boolean(enabled), revision: written.version }
    }

    const disabled = new Set(value.disabledBuiltinIds)
    if (enabled) disabled.delete(target)
    else disabled.add(target)
    const nextValue = { ...value, disabledBuiltinIds: [...disabled] }
    const written = await this.store.write(SKILLS_FILE, nextValue, { expectedVersion: revision })
    return { id: target, enabled: Boolean(enabled), revision: written.version }
  }

  /** 按 id 取出技能（含正文），供注入与快照使用。 */
  async skillsByIds(ids = []) {
    const { skills } = await this.listSkills()
    const map = new Map(skills.map((skill) => [skill.id, skill]))
    return ids.map((id) => map.get(id)).filter(Boolean)
  }
}

module.exports = {
  Library,
  SKILLS_FILE,
  EXTENSIONS_FILE,
  SCHEMA_VERSION,
  LIMITS,
  bumpPatch,
  compareVersion,
  slugify,
}
