const fs = require('node:fs')
const path = require('node:path')
const { app, ipcMain } = require('electron')

/**
 * 提示词模板：一个模板一个 JSON 文件，统一存放在用户目录的 prompts 文件夹。
 *
 * 文件结构：
 *   { "title": "标题", "modules": [ { "type": "fixed" | "fill", "text": "..." } ] }
 *
 * 模块按数组顺序组成模板：fixed 行只读，fill 行在填写模式下可改。
 * 旧版的 { fixed, fill } 字符串结构在读取时自动迁移为两行模块。
 *
 * 首次启动时把内置模板复制进用户目录；之后所有读取、新建、编辑、删除都只看用户目录，
 * 用户可以直接在该文件夹里增删模板文件。
 */

const MARKER = '.seeded'
const SEED_VERSION = '4'
// 旧版内置过这批模板；现在只保留用户改定的唯一内置模板 prompt_02.json。
const LEGACY_BUILTIN_PROMPTS = ['prompt_01.json', 'prompt_03.json', 'prompt_04.json', 'prompt_05.json']
const ID_PATTERN = /^prompt_\d{2,}$/
const FILE_PATTERN = /^prompt_(\d+)\.json$/

function nextId(dir) {
  let max = 0
  let names = []
  try {
    names = fs.readdirSync(dir)
  } catch {
    names = []
  }
  for (const name of names) {
    const match = name.match(FILE_PATTERN)
    if (match) max = Math.max(max, Number(match[1]))
  }
  return `prompt_${String(max + 1).padStart(2, '0')}`
}

function migrateLegacyFiles(dir) {
  let names = []
  try {
    names = fs.readdirSync(dir).filter((name) => name.endsWith('.json') && !FILE_PATTERN.test(name)).sort()
  } catch {
    return
  }
  for (const name of names) {
    const target = path.join(dir, `${nextId(dir)}.json`)
    try {
      fs.renameSync(path.join(dir, name), target)
    } catch {
      // 单个文件迁移失败不影响其余模板
    }
  }
}

function normalizeModules(raw) {
  if (Array.isArray(raw?.modules)) {
    return raw.modules
      .filter((item) => item && typeof item === 'object')
      .map((item) => ({
        type: item.type === 'fill' ? 'fill' : 'fixed',
        text: String(item.text ?? ''),
      }))
  }
  // 旧格式迁移
  const modules = []
  if (raw?.fixed != null) modules.push({ type: 'fixed', text: String(raw.fixed) })
  if (raw?.fill != null) modules.push({ type: 'fill', text: String(raw.fill) })
  return modules
}

function summarize(modules) {
  const source =
    modules.find((item) => item.type === 'fixed' && item.text.trim()) ||
    modules.find((item) => item.text.trim())
  const first = String(source?.text || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find(Boolean) || ''
  const clean = first.replace(/\s+/g, ' ')
  return clean.length > 56 ? `${clean.slice(0, 56)}…` : clean
}

function readTemplateFile(file) {
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (!raw || typeof raw !== 'object') return null
    const title = String(raw.title || '').trim() || path.basename(file, '.json')
    const modules = normalizeModules(raw)
    return {
      id: path.basename(file, '.json'),
      file,
      title,
      modules,
      summary: summarize(modules),
    }
  } catch {
    // 单个文件坏掉不影响其余模板
    return null
  }
}

function readTemplates(dir) {
  let names = []
  try {
    names = fs.readdirSync(dir).filter((name) => name.endsWith('.json'))
  } catch {
    return []
  }
  return names
    .filter((name) => FILE_PATTERN.test(name))
    .map((name) => readTemplateFile(path.join(dir, name)))
    .filter(Boolean)
    .sort((a, b) => a.id.localeCompare(b.id, 'en', { numeric: true }))
}

function registerPromptsIpc(userDirArg) {
  const builtinDir = path.join(__dirname, '..', 'builtin', 'prompts')
  const userDir = userDirArg || path.join(app.getPath('userData'), 'prompts')

  function ensureSeeded() {
    fs.mkdirSync(userDir, { recursive: true })
    const markerFile = path.join(userDir, MARKER)
    let version = ''
    try {
      version = fs.readFileSync(markerFile, 'utf8').trim()
    } catch {
      version = ''
    }
    if (version === SEED_VERSION) return
    migrateLegacyFiles(userDir)
    for (const name of LEGACY_BUILTIN_PROMPTS) {
      try {
        fs.rmSync(path.join(userDir, name), { force: true })
      } catch {
        // 清理旧内置模板失败不影响其余步骤
      }
    }
    let builtin = []
    try {
      builtin = fs.readdirSync(builtinDir).filter((name) => name.endsWith('.json'))
    } catch {
      builtin = []
    }
    for (const name of builtin) {
      const target = path.join(userDir, name)
      if (fs.existsSync(target)) continue
      try {
        fs.copyFileSync(path.join(builtinDir, name), target)
      } catch {
        // 复制失败不阻塞其余模板
      }
    }
    try {
      fs.writeFileSync(markerFile, SEED_VERSION)
    } catch {
      // 标记写失败只影响下次是否重试
    }
  }

  function validId(id) {
    return typeof id === 'string' && ID_PATTERN.test(id)
  }

  ipcMain.handle('prompts:list', async () => {
    try {
      ensureSeeded()
      return { ok: true, data: readTemplates(userDir) }
    } catch (error) {
      return { ok: false, reason: 'PROMPTS_LIST', message: error?.message || '读取提示词失败' }
    }
  })

  ipcMain.handle('prompts:save', async (_event, payload) => {
    try {
      ensureSeeded()
      const title = String(payload?.title ?? '').trim()
      if (!title) return { ok: false, reason: 'PROMPTS_TITLE', message: '标题不能为空' }
      const modules = normalizeModules({ modules: payload?.modules })
      let id = String(payload?.id ?? '').trim()
      if (id && !validId(id)) {
        return { ok: false, reason: 'PROMPTS_ID', message: '模板标识不合法' }
      }
      if (!id) id = nextId(userDir)
      const data = { title, modules }
      fs.mkdirSync(userDir, { recursive: true })
      const file = path.join(userDir, `${id}.json`)
      fs.writeFileSync(file, JSON.stringify(data, null, 2), 'utf8')
      return { ok: true, data: { id, file, ...data, summary: summarize(modules) } }
    } catch (error) {
      return { ok: false, reason: 'PROMPTS_SAVE', message: error?.message || '保存提示词失败' }
    }
  })

  ipcMain.handle('prompts:delete', async (_event, payload) => {
    try {
      const id = String(payload?.id ?? '').trim()
      if (!validId(id)) return { ok: false, reason: 'PROMPTS_ID', message: '模板标识不合法' }
      const file = path.join(userDir, `${id}.json`)
      if (!fs.existsSync(file)) return { ok: false, reason: 'PROMPTS_NOT_FOUND', message: '提示词不存在' }
      fs.rmSync(file)
      return { ok: true, data: { id } }
    } catch (error) {
      return { ok: false, reason: 'PROMPTS_DELETE', message: error?.message || '删除提示词失败' }
    }
  })
}

module.exports = { registerPromptsIpc }
