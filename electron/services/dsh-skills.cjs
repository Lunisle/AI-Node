'use strict'

const fs = require('node:fs')
const path = require('node:path')

/**
 * 读取 DSH 自己的技能仓库（`<DSH_HOME>/skills`）。
 *
 * 只认 DSH 约定的两种形态：目录包 `<name>/SKILL.md` 和扁平文件 `<name>.md`。
 * 壳不解析技能正文，只取 frontmatter 里的 name / description 用于设置页展示。
 */
function parseFrontmatter(text) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)
  if (!match) return {}
  const result = {}
  for (const line of match[1].split(/\r?\n/)) {
    const index = line.indexOf(':')
    if (index < 0) continue
    const key = line.slice(0, index).trim()
    let value = line.slice(index + 1).trim()
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1)
    }
    result[key] = value
  }
  return result
}

function readSkillEntry(id, file) {
  try {
    const text = fs.readFileSync(file, 'utf8')
    const meta = parseFrontmatter(text)
    return {
      id,
      name: String(meta.name || id),
      description: String(meta.description || ''),
      path: file,
    }
  } catch {
    return null
  }
}

function listDshSkills(dshHome, skillsRoot) {
  const root = skillsRoot || path.join(dshHome, 'skills')
  const skills = []
  let entries = []
  try {
    entries = fs.readdirSync(root, { withFileTypes: true })
  } catch {
    return { root, skills }
  }
  for (const entry of entries) {
    if (entry.name === '.system') continue
    if (entry.isDirectory()) {
      const skill = readSkillEntry(entry.name, path.join(root, entry.name, 'SKILL.md'))
      if (skill) skills.push(skill)
    } else if (entry.isFile() && /\.md$/i.test(entry.name)) {
      const id = entry.name.replace(/\.md$/i, '')
      const skill = readSkillEntry(id, path.join(root, entry.name))
      if (skill) skills.push(skill)
    }
  }
  skills.sort((a, b) => a.name.localeCompare(b.name))
  return { root, skills }
}

module.exports = { listDshSkills }
