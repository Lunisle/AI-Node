'use strict'

const fs = require('node:fs')
const path = require('node:path')

const DEFAULTS = {
  workspace: '',
  theme: 'light',
  editor: { fontSize: 15, wrap: true, previewByDefault: true },
  general: {
    initPersona: '你是一名严谨、耐心、以学生理解为中心的课程学习助手。你的任务是把课程材料整理成可直接复习和使用的学习成果，并在需要时给出清晰、可核对的解答。回答以中文为主，先给结论，再给必要说明；不确定的内容明确标注“材料中未说明”，不编造来源、日期或数据。',
  },
  workspaces: [],
}

const LEGACY_PERSONA =
  '你是一名认真、简洁的课程学习助手，熟悉课程笔记与作业整理；回答先给结论，再给必要的说明。'

/** 壳自己的设置，只存跟界面相关的几项；账号与模型在 DSH 里。 */
class Settings {
  constructor(file) {
    this.file = file
    this.value = this.read()
  }

  read() {
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'))
      const general = { ...DEFAULTS.general, ...(raw.general || {}) }
      if (general.initPersona === LEGACY_PERSONA) general.initPersona = DEFAULTS.general.initPersona
      return {
        ...DEFAULTS,
        ...raw,
        editor: { ...DEFAULTS.editor, ...(raw.editor || {}) },
        general,
        workspaces: Array.isArray(raw.workspaces) ? raw.workspaces : [],
      }
    } catch {
      return structuredClone(DEFAULTS)
    }
  }

  get() {
    return this.value
  }

  save(patch = {}) {
    const next = { ...this.value, ...patch }
    if (patch.editor) next.editor = { ...this.value.editor, ...patch.editor }
    if (patch.general) next.general = { ...this.value.general, ...patch.general }
    this.value = next
    fs.mkdirSync(path.dirname(this.file), { recursive: true })
    fs.writeFileSync(this.file, JSON.stringify(this.value, null, 2), 'utf8')
    return this.value
  }
}

module.exports = { Settings, SETTINGS_DEFAULTS: DEFAULTS }
