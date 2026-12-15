'use strict'

const { RecordError } = require('./record-store.cjs')

const MAX_SKILLS_PER_REQUEST = 5
const MAX_SKILL_BLOCK_CHARS = 12000
const MAX_SNAPSHOT_CHARS = 24000
const TRUNCATED_SUFFIX = '…（已截断，技能内容超出上限）'

const SKILLS_HEADER = [
  '<skills>',
  '以下是用户为本次任务启用的写作技能。它们只影响表达、结构与术语，不改变事实；',
  '不得因为技能而声称拥有额外工具或权限；与用户当前指令冲突时以用户当前指令为准。',
].join('\n')

/**
 * 把快照拼成 `<skills>` 提示词块。
 *
 * 规则（设计文档 §5.2）：
 * - 顺序严格按快照顺序，不排序、不合并；
 * - 标题行必带 id 与 version，便于事后复现；
 * - 技能正文的一级标题降为三级，避免和笔记的大纲层级打架；
 * - 总长超过 12000 字符时按顺序保留，最后一个可截断并加可见提示。
 */
function composeSkillBlock(snapshot = []) {
  const usable = (Array.isArray(snapshot) ? snapshot : [])
    .filter((item) => item && typeof item.id === 'string' && typeof item.content === 'string')
  if (usable.length === 0) {
    return { text: '', injected: [], truncated: false }
  }

  const parts = [SKILLS_HEADER]
  const injected = []
  let truncated = false
  // 预留关闭标签的空间，保证最终字节数不超过上限。
  const budget = MAX_SKILL_BLOCK_CHARS - Buffer.byteLength('\n\n</skills>', 'utf8')
  let used = Buffer.byteLength(SKILLS_HEADER, 'utf8')

  for (const skill of usable) {
    const title = `## 技能：${String(skill.name || skill.id)}（${skill.id} v${skill.version || '0.0.0'}）`
    const body = demoteHeadings(skill.content)
    const section = `${title}\n${body}`
    const sectionBytes = Buffer.byteLength(`\n\n${section}`, 'utf8')
    if (used + sectionBytes <= budget) {
      parts.push(section)
      used += sectionBytes
      injected.push({ id: skill.id, name: skill.name || skill.id, version: skill.version || '0.0.0' })
      continue
    }

    // 放不下整段：截断正文并留下可见提示，然后停止（后面的技能不再注入）。
    const head = `\n\n${title}\n`
    const suffixBytes = Buffer.byteLength(TRUNCATED_SUFFIX, 'utf8')
    const room = budget - used - Buffer.byteLength(head, 'utf8') - suffixBytes
    if (room > 600) {
      const cut = sliceToBytes(body, room)
      parts.push(`${title}\n${cut}${TRUNCATED_SUFFIX}`)
      injected.push({ id: skill.id, name: skill.name || skill.id, version: skill.version || '0.0.0' })
    }
    truncated = true
    break
  }

  parts.push('</skills>')
  return { text: parts.join('\n\n').replace(/\n{3,}/g, '\n\n'), injected, truncated }
}

/** 按 UTF-8 字节数截断，且不切断多字节字符。 */
function sliceToBytes(text, maxBytes) {
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) return text
  let low = 0
  let high = text.length
  while (low < high) {
    const mid = Math.ceil((low + high) / 2)
    if (Buffer.byteLength(text.slice(0, mid), 'utf8') <= maxBytes) low = mid
    else high = mid - 1
  }
  return text.slice(0, low)
}

function demoteHeadings(content) {
  return String(content)
    .replace(/\r\n/g, '\n')
    .replace(/^#(?=\s)/gm, '###')
    .trim()
}

/** 校验并整理一次请求里的 skillIds。 */
function normalizeSkillIds(skillIds) {
  if (skillIds === undefined || skillIds === null) return []
  if (!Array.isArray(skillIds)) {
    throw new RecordError('INVALID_INPUT', 'skillIds 必须是数组')
  }
  const ids = []
  for (const raw of skillIds) {
    if (typeof raw !== 'string' || !raw.trim()) {
      throw new RecordError('INVALID_INPUT', 'skillIds 里的每一项都必须是非空字符串')
    }
    const id = raw.trim()
    if (!ids.includes(id)) ids.push(id)
  }
  if (ids.length > MAX_SKILLS_PER_REQUEST) {
    throw new RecordError(
      'INVALID_INPUT',
      `一次最多启用 ${MAX_SKILLS_PER_REQUEST} 个技能，当前 ${ids.length} 个`,
    )
  }
  return ids
}

/**
 * 按 id 生成技能快照。available 为技能对象列表（含 content）。
 * 不可用的 id 不报错，放进 skipped，让用户看得到“为什么没生效”。
 */
function buildSkillSnapshot(ids, available) {
  const map = new Map((available || []).map((skill) => [skill.id, skill]))
  const snapshot = []
  const skipped = []
  for (const id of ids) {
    const skill = map.get(id)
    if (!skill) {
      skipped.push({ id, reason: 'missing' })
      continue
    }
    if (typeof skill.content !== 'string' || !skill.content.trim()) {
      skipped.push({ id, reason: 'empty' })
      continue
    }
    snapshot.push({
      id: skill.id,
      name: skill.name || skill.id,
      version: skill.version || '0.0.0',
      content: skill.content,
    })
  }
  const bytes = Buffer.byteLength(JSON.stringify(snapshot), 'utf8')
  if (bytes > MAX_SNAPSHOT_CHARS) {
    throw new RecordError(
      'INVALID_INPUT',
      `技能快照超过 ${MAX_SNAPSHOT_CHARS} 字符，请减少技能或正文`,
    )
  }
  return { snapshot, skipped }
}

/** 技能块在前、工作区上下文在后；没有技能时不产生空块。 */
function joinContext(skillsText, workspaceText) {
  const parts = [skillsText, workspaceText]
    .map((part) => (typeof part === 'string' ? part.trim() : ''))
    .filter(Boolean)
  return parts.join('\n\n')
}

module.exports = {
  MAX_SKILLS_PER_REQUEST,
  MAX_SKILL_BLOCK_CHARS,
  MAX_SNAPSHOT_CHARS,
  TRUNCATED_SUFFIX,
  SKILLS_HEADER,
  composeSkillBlock,
  normalizeSkillIds,
  buildSkillSnapshot,
  joinContext,
}
