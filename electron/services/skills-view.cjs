'use strict'

/**
 * 技能视图：全局库 × 工作区启用记录。
 *
 * 未打开工作区时用全局启用状态；打开了就只看工作区记录（默认全关）。
 * 记录里引用了、但全局库里没有的 id 标 missing；版本变了标 stale。
 * 独立成模块，是为了在不启动 Electron 的情况下单测这段合并逻辑。
 */
async function buildSkillsView({ library, service }) {
  if (!library) {
    return { opened: false, skills: [], enabled: [], missing: [], stale: [], revision: 0 }
  }

  const { skills } = await library.listSkills()
  const opened = Boolean(service?.current)
  const record = opened
    ? await service.readSkillRecord()
    : { enabled: skills.filter((skill) => skill.enabledGlobally).map((skill) => ({ id: skill.id, version: skill.version })), revision: 0 }
  const enabled = Array.isArray(record?.enabled) ? record.enabled : []
  const revision = Number.isInteger(record?.revision) ? record.revision : 0

  const byId = new Map(skills.map((skill) => [skill.id, skill]))
  const enabledIds = new Set(enabled.map((item) => item.id))
  const missing = enabled.filter((item) => !byId.has(item.id)).map((item) => item.id)
  const stale = enabled
    .filter((item) => byId.has(item.id) && byId.get(item.id).version !== item.version)
    .map((item) => ({ id: item.id, enabledVersion: item.version, currentVersion: byId.get(item.id).version }))

  const view = skills.map((skill) => ({
    ...skill,
    enabled: enabledIds.has(skill.id),
    available: true,
  }))

  for (const id of missing) {
    const item = enabled.find((entry) => entry.id === id)
    view.push({
      id,
      name: id,
      description: '该技能已从全局库删除，工作区记录仍保留',
      content: '',
      version: item?.version || '0.0.0',
      builtin: false,
      source: 'local',
      enabledGlobally: false,
      enabled: true,
      available: false,
      missing: true,
      createdAt: null,
      updatedAt: null,
    })
  }

  return {
    opened,
    skills: view,
    enabled: enabled.map((item) => item.id),
    missing,
    stale,
    revision,
  }
}

module.exports = { buildSkillsView }
