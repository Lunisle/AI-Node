'use strict'

const crypto = require('node:crypto')

const NOTES_FILE = 'notes.json'
const SCHEMA_VERSION = 1
const MAX_TASKS = 200
const MAX_CHAPTERS = 30
const MAX_SUBJECT_CHARS = 120
const MAX_TITLE_CHARS = 120
const MAX_SKILLS = 5
const MAX_SNAPSHOT_CHARS = 24000
const SPLIT_MODES = new Set(['single', 'chapter', 'auto'])
const STATUSES = new Set(['drafting', 'confirming', 'writing', 'done', 'partial', 'failed', 'canceled'])

// 状态机：只允许这些前进/回退，避免 UI 把任务改成任意状态。
// done → writing 只用于「单章换个说法重写」：重写完成后会再次 finish 回 done。
const TRANSITIONS = {
  drafting: ['confirming', 'failed', 'canceled'],
  confirming: ['writing', 'drafting', 'canceled'],
  writing: ['done', 'partial', 'failed', 'canceled'],
  done: ['writing'],
  partial: ['writing', 'done', 'canceled'],
  failed: ['writing', 'canceled'],
  canceled: [],
}

const CHAPTER_STATUSES = new Set(['pending', 'writing', 'done', 'failed', 'skipped'])

class NoteError extends Error {
  constructor(reason, message) {
    super(message || reason)
    this.name = 'NoteError'
    this.reason = reason
  }
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function textOf(value) {
  return typeof value === 'string' ? value.trim() : ''
}

function optionalText(value, max) {
  if (value === undefined || value === null) return null
  if (typeof value !== 'string') throw new NoteError('INVALID_INPUT', '字段必须是文本')
  const trimmed = value.trim()
  if (!trimmed) return null
  if (trimmed.length > max) throw new NoteError('INVALID_INPUT', `超过 ${max} 个字符`)
  return trimmed
}

function normalizeSkillSnapshot(snapshot) {
  if (snapshot === undefined || snapshot === null) return []
  if (!Array.isArray(snapshot)) throw new NoteError('INVALID_INPUT', '技能快照必须是数组')
  if (snapshot.length > MAX_SKILLS) {
    throw new NoteError('INVALID_INPUT', `技能快照最多 ${MAX_SKILLS} 条`)
  }
  const entries = snapshot.map((item) => {
    if (!isPlainObject(item) || !textOf(item.id)) {
      throw new NoteError('INVALID_INPUT', '技能快照缺少 id')
    }
    return {
      id: textOf(item.id),
      name: textOf(item.name) || textOf(item.id),
      version: textOf(item.version) || '0.0.0',
      content: typeof item.content === 'string' ? item.content : '',
    }
  })
  const total = entries.reduce((sum, item) => sum + item.content.length + item.name.length + 40, 0)
  if (total > MAX_SNAPSHOT_CHARS) {
    throw new NoteError('INVALID_INPUT', `技能快照超过 ${MAX_SNAPSHOT_CHARS} 字符，请减少启用的技能`)
  }
  return entries
}

function normalizeMaterials(materials) {
  if (materials === undefined || materials === null) return []
  if (!Array.isArray(materials)) throw new NoteError('INVALID_INPUT', '材料必须是数组')
  return materials.slice(0, 50).map((item) => {
    if (!isPlainObject(item) || !textOf(item.id)) {
      throw new NoteError('INVALID_INPUT', '材料缺少 id')
    }
    return { id: textOf(item.id), name: textOf(item.name) || textOf(item.id) }
  })
}

function normalizeIds(ids, limit, label) {
  if (ids === undefined || ids === null) return []
  if (!Array.isArray(ids)) throw new NoteError('INVALID_INPUT', `${label}必须是数组`)
  const list = []
  for (const id of ids) {
    const text = textOf(id)
    if (!text) continue
    if (!list.includes(text)) list.push(text)
  }
  if (list.length > limit) throw new NoteError('INVALID_INPUT', `${label}最多 ${limit} 项`)
  return list
}

function normalizeOutline(outline, previous = []) {
  if (!Array.isArray(outline)) throw new NoteError('INVALID_INPUT', '大纲必须是数组')
  if (outline.length === 0) throw new NoteError('INVALID_INPUT', '大纲至少需要一章')
  if (outline.length > MAX_CHAPTERS) {
    throw new NoteError('INVALID_INPUT', `大纲最多 ${MAX_CHAPTERS} 章`)
  }
  const doneByTitle = new Map(previous.filter((item) => item.status === 'done').map((item) => [item.title, item]))
  return outline.map((item, position) => {
    const title = textOf(isPlainObject(item) ? item.title : item)
    if (!title) throw new NoteError('INVALID_INPUT', `第 ${position + 1} 章缺少标题`)
    if (title.length > MAX_TITLE_CHARS) {
      throw new NoteError('INVALID_INPUT', `第 ${position + 1} 章标题超过 ${MAX_TITLE_CHARS} 个字符`)
    }
    const previousChapter = doneByTitle.get(title)
    return {
      index: position + 1,
      title,
      status: previousChapter ? 'done' : 'pending',
      path: previousChapter?.path || null,
      version: previousChapter?.version || null,
    }
  })
}

function nowIso() {
  return new Date().toISOString()
}

function newTask(input) {
  const subject = textOf(input?.subject)
  if (!subject) throw new NoteError('INVALID_INPUT', '请填写笔记主题')
  if (subject.length > MAX_SUBJECT_CHARS) {
    throw new NoteError('INVALID_INPUT', `主题超过 ${MAX_SUBJECT_CHARS} 个字符`)
  }
  const splitMode = textOf(input?.splitMode) || 'chapter'
  if (!SPLIT_MODES.has(splitMode)) {
    throw new NoteError('INVALID_INPUT', '拆分方式不合法')
  }
  const stamp = nowIso()
  return {
    id: crypto.randomUUID(),
    subject,
    splitMode,
    status: 'drafting',
    skillIds: normalizeIds(input?.skillIds, MAX_SKILLS, '技能'),
    skillSnapshot: normalizeSkillSnapshot(input?.skillSnapshot),
    extensionIds: normalizeIds(input?.extensionIds, 20, '拓展'),
    materials: normalizeMaterials(input?.materials),
    outline: [],
    confirmedAt: null,
    canceledAt: null,
    error: null,
    createdAt: stamp,
    updatedAt: stamp,
  }
}

function normalizeTask(value) {
  if (!isPlainObject(value) || !textOf(value.id) || !STATUSES.has(value.status)) return null
  const outline = Array.isArray(value.outline)
    ? value.outline
        .filter((item) => isPlainObject(item) && textOf(item.title))
        .map((item, position) => ({
          index: position + 1,
          title: textOf(item.title).slice(0, MAX_TITLE_CHARS),
          status: CHAPTER_STATUSES.has(item.status) ? item.status : 'pending',
          path: typeof item.path === 'string' ? item.path : null,
          version: typeof item.version === 'string' ? item.version : null,
        }))
    : []
  return {
    id: textOf(value.id),
    subject: textOf(value.subject).slice(0, MAX_SUBJECT_CHARS) || '未命名笔记',
    splitMode: SPLIT_MODES.has(value.splitMode) ? value.splitMode : 'chapter',
    status: value.status,
    skillIds: Array.isArray(value.skillIds) ? value.skillIds.filter((id) => typeof id === 'string') : [],
    skillSnapshot: Array.isArray(value.skillSnapshot)
      ? value.skillSnapshot.filter(isPlainObject).map((item) => ({
          id: textOf(item.id),
          name: textOf(item.name),
          version: textOf(item.version) || '0.0.0',
          content: typeof item.content === 'string' ? item.content : '',
        }))
      : [],
    extensionIds: Array.isArray(value.extensionIds)
      ? value.extensionIds.filter((id) => typeof id === 'string')
      : [],
    materials: Array.isArray(value.materials)
      ? value.materials.filter(isPlainObject).map((item) => ({
          id: textOf(item.id),
          name: textOf(item.name) || textOf(item.id),
        }))
      : [],
    outline,
    confirmedAt: typeof value.confirmedAt === 'string' ? value.confirmedAt : null,
    canceledAt: typeof value.canceledAt === 'string' ? value.canceledAt : null,
    error: typeof value.error === 'string' ? value.error : null,
    createdAt: typeof value.createdAt === 'string' ? value.createdAt : nowIso(),
    updatedAt: typeof value.updatedAt === 'string' ? value.updatedAt : nowIso(),
  }
}

function assertTransition(from, to) {
  if (!STATUSES.has(to)) throw new NoteError('INVALID_INPUT', `未知的任务状态：${to}`)
  if (from === to) return
  const allowed = TRANSITIONS[from] || []
  if (!allowed.includes(to)) {
    throw new NoteError('CONFLICT', `任务状态不能从 ${from} 变成 ${to}`)
  }
}

/**
 * 任务记录：存在 <工作区>/.ainote/data/notes.json。
 * 只记录"要写什么、写到哪、每章结果"，正文本身在 笔记/ 下的文件里。
 */
class NoteStore {
  constructor(storage) {
    this.storage = storage
    this.queue = Promise.resolve()
  }

  requireStorage() {
    if (!this.storage) throw new NoteError('NOT_FOUND', '尚未打开工作区')
  }

  async read() {
    this.requireStorage()
    const record = await this.storage.read(NOTES_FILE)
    if (!record) return { tasks: [], revision: 0 }
    const value = record.value
    if (value?.schemaVersion > SCHEMA_VERSION) {
      throw new NoteError('UNSUPPORTED', '任务记录版本过高，请升级应用')
    }
    const tasks = Array.isArray(value?.tasks)
      ? value.tasks.map(normalizeTask).filter(Boolean)
      : []
    return { tasks, revision: record.version }
  }

  async list() {
    const { tasks } = await this.read()
    return tasks.slice().sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))
  }

  async get(id) {
    const { tasks } = await this.read()
    return tasks.find((task) => task.id === id) || null
  }

  enqueue(work) {
    const task = this.queue.then(work)
    this.queue = task.catch(() => {})
    return task
  }

  async saveTask(mutator) {
    return this.enqueue(async () => {
      const { tasks, revision } = await this.read()
      const next = tasks.slice()
      const result = mutator(next)
      if (next.length > MAX_TASKS) {
        throw new NoteError('INVALID_INPUT', `最多保留 ${MAX_TASKS} 条任务，请先删除旧任务`)
      }
      await this.storage.write(
        NOTES_FILE,
        { schemaVersion: SCHEMA_VERSION, tasks: next },
        { expectedVersion: revision },
      )
      return result
    })
  }

  async create(input) {
    const task = newTask(input)
    return this.saveTask((tasks) => {
      tasks.unshift(task)
      return task
    })
  }

  async update(id, patch) {
    return this.saveTask((tasks) => {
      const index = tasks.findIndex((item) => item.id === id)
      if (index < 0) throw new NoteError('NOT_FOUND', '没有找到这条任务')
      const current = tasks[index]
      const next = { ...current }
      if (patch.status && patch.status !== current.status) {
        assertTransition(current.status, patch.status)
        next.status = patch.status
        if (patch.status === 'canceled') next.canceledAt = nowIso()
      }
      if (patch.outline !== undefined) {
        next.outline = normalizeOutline(patch.outline, current.outline)
      }
      if (patch.error !== undefined) next.error = optionalText(patch.error, 500)
      if (patch.skillIds !== undefined) next.skillIds = normalizeIds(patch.skillIds, MAX_SKILLS, '技能')
      if (patch.skillSnapshot !== undefined) next.skillSnapshot = normalizeSkillSnapshot(patch.skillSnapshot)
      if (patch.confirmedAt !== undefined) next.confirmedAt = optionalText(patch.confirmedAt, 40)
      next.updatedAt = nowIso()
      tasks[index] = next
      return next
    })
  }

  async setOutline(id, outline) {
    const task = await this.update(id, { outline, status: 'confirming' })
    return task
  }

  async confirm(id, { skillSnapshot } = {}) {
    const current = await this.get(id)
    if (!current) throw new NoteError('NOT_FOUND', '没有找到这条任务')
    if (current.outline.length === 0) throw new NoteError('INVALID_INPUT', '还没有大纲，不能开始生成')
    const stamp = nowIso()
    return this.update(id, {
      status: 'writing',
      confirmedAt: stamp,
      skillSnapshot: skillSnapshot === undefined ? current.skillSnapshot : skillSnapshot,
    })
  }

  async chapter(id, index, patch) {
    return this.saveTask((tasks) => {
      const position = tasks.findIndex((item) => item.id === id)
      if (position < 0) throw new NoteError('NOT_FOUND', '没有找到这条任务')
      const task = tasks[position]
      if (task.status !== 'writing' && task.status !== 'partial') {
        throw new NoteError('CONFLICT', '任务当前不在写作状态')
      }
      const chapterIndex = task.outline.findIndex((item) => item.index === Number(index))
      if (chapterIndex < 0) throw new NoteError('NOT_FOUND', '没有找到这一章')
      const status = textOf(patch?.status) || 'done'
      if (!CHAPTER_STATUSES.has(status)) throw new NoteError('INVALID_INPUT', '章节状态不合法')
      const next = { ...task, outline: task.outline.slice() }
      next.outline[chapterIndex] = {
        ...next.outline[chapterIndex],
        status,
        path: typeof patch?.path === 'string' ? patch.path : next.outline[chapterIndex].path,
        version: typeof patch?.version === 'string' ? patch.version : next.outline[chapterIndex].version,
      }
      next.updatedAt = nowIso()
      tasks[position] = next
      return next
    })
  }

  /** 依据章节结果收尾：全成功 done、部分成功 partial、全失败 failed。 */
  async finish(id) {
    const current = await this.get(id)
    if (!current) throw new NoteError('NOT_FOUND', '没有找到这条任务')
    const done = current.outline.filter((item) => item.status === 'done').length
    const failed = current.outline.filter((item) => item.status === 'failed').length
    const status = done === current.outline.length && done > 0 ? 'done' : done > 0 ? 'partial' : 'failed'
    if (current.status !== status) {
      return this.update(id, { status })
    }
    return current
  }

  async remove(id) {
    return this.saveTask((tasks) => {
      const index = tasks.findIndex((item) => item.id === id)
      if (index < 0) throw new NoteError('NOT_FOUND', '没有找到这条任务')
      const [removed] = tasks.splice(index, 1)
      return removed
    })
  }
}

module.exports = {
  NoteStore,
  NoteError,
  NOTES_FILE,
  STATUSES,
  TRANSITIONS,
  MAX_CHAPTERS,
  MAX_TASKS,
}
