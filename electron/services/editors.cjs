'use strict'

const fs = require('node:fs')
const path = require('node:path')

/**
 * 编辑器注册表。
 *
 * 磁盘上的 editors/<id>/ 是“装好的编辑器”：目录里有 editor.json（清单）和 index.js（入口）。
 * 壳维护两样东西：
 *   1. 启停状态（停用 = 从表中移除，不再参与文件类型映射；文件保留在磁盘）；
 *   2. 每个编辑器的参数值（按清单里的 settings 项校验类型/默认值）。
 * 文件类型 → 编辑器的映射由清单的 types 推导；同一类型被多个启用编辑器声明时，先装先得。
 */
class Editors {
  constructor({ dir, stateFile }) {
    this.dir = dir
    this.stateFile = stateFile
    this.state = this.readState()
  }

  readState() {
    const empty = { disabled: [], params: {} }
    try {
      const raw = JSON.parse(fs.readFileSync(this.stateFile, 'utf8'))
      return {
        disabled: Array.isArray(raw.disabled) ? raw.disabled.filter((id) => typeof id === 'string') : [],
        params: raw.params && typeof raw.params === 'object' ? raw.params : {},
      }
    } catch {
      return empty
    }
  }

  writeState() {
    fs.mkdirSync(path.dirname(this.stateFile), { recursive: true })
    fs.writeFileSync(this.stateFile, JSON.stringify(this.state, null, 2), 'utf8')
  }

  /** 读取单个编辑器目录的清单；不合法返回 null。 */
  readManifest(id) {
    const manifestPath = path.join(this.dir, id, 'editor.json')
    try {
      const raw = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
      if (!raw || raw.id !== id || typeof raw.name !== 'string') return null
      const types = Array.isArray(raw.types)
        ? raw.types.filter((item) => typeof item === 'string' && item.trim()).map((item) => item.trim().toLowerCase())
        : []
      const settings = Array.isArray(raw.settings) ? raw.settings.filter((item) => item && typeof item.key === 'string') : []
      return {
        id,
        name: raw.name,
        version: typeof raw.version === 'string' ? raw.version : '',
        description: typeof raw.description === 'string' ? raw.description : '',
        types,
        settings,
      }
    } catch {
      return null
    }
  }

  /** 扫描磁盘，返回所有合法清单（按 id 排序）。 */
  scan() {
    let names = []
    try {
      names = fs.readdirSync(this.dir, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name)
        .sort()
    } catch {
      names = []
    }
    return names.map((id) => this.readManifest(id)).filter(Boolean)
  }

  /** 合并默认值与已保存值；只保留清单声明过的键，并校验类型。 */
  resolveParams(manifest) {
    const saved = this.state.params[manifest.id] || {}
    const value = {}
    for (const item of manifest.settings) {
      if (item.key in saved) value[item.key] = saved[item.key]
      else if (item.default !== undefined) value[item.key] = item.default
    }
    return value
  }

  /** 壳给渲染进程的编辑器表 + 文件类型映射（只含启用的编辑器）。 */
  list() {
    const installed = this.scan()
    const disabled = new Set(this.state.disabled)
    const editors = installed.map((manifest) => ({
      ...manifest,
      enabled: !disabled.has(manifest.id),
      params: this.resolveParams(manifest),
    }))
    const mapping = {}
    for (const editor of editors) {
      if (!editor.enabled) continue
      for (const type of editor.types) {
        if (!(type in mapping)) mapping[type] = editor.id
      }
    }
    return { dir: this.dir, editors, mapping }
  }

  setEnabled(id, enabled) {
    if (!this.scan().some((item) => item.id === id)) throw new Error('编辑器未安装：' + id)
    const next = new Set(this.state.disabled)
    if (enabled) next.delete(id)
    else next.add(id)
    this.state.disabled = [...next]
    this.writeState()
    return this.list()
  }

  updateParams(id, patch = {}) {
    const manifest = this.scan().find((item) => item.id === id)
    if (!manifest) throw new Error('编辑器未安装：' + id)
    const current = this.resolveParams(manifest)
    const next = { ...current }
    for (const item of manifest.settings) {
      if (!(item.key in patch)) continue
      const raw = patch[item.key]
      if (item.type === 'select') {
        const allowed = (item.options || []).map((option) => (typeof option === 'object' ? option.value : option))
        if (!allowed.includes(raw)) continue
      } else if (item.type === 'toggle') {
        if (typeof raw !== 'boolean') continue
      }
      next[item.key] = raw
    }
    this.state.params[id] = next
    this.writeState()
    return this.list()
  }

  /** 移除 = 从磁盘删除整个编辑器文件夹（开发期以源码仓库为备份）。 */
  remove(id) {
    const target = path.resolve(this.dir, id)
    const root = path.resolve(this.dir)
    if (path.dirname(target) !== root || id === '' || id === '.' || id === '..') {
      throw new Error('非法的编辑器 id')
    }
    const manifest = this.readManifest(id)
    if (!manifest) throw new Error('编辑器未安装：' + id)
    fs.rmSync(target, { recursive: true, force: true })
    this.state.disabled = this.state.disabled.filter((item) => item !== id)
    delete this.state.params[id]
    this.writeState()
    return this.list()
  }
}

module.exports = { Editors }
