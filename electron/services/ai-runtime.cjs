'use strict'

/**
 * AI 组件（DSH 运行时）的安装位置、查找与解压。
 *
 * 双包方案里，壳安装包不带 AI 运行时；AI 组件打包成单独的 7z，
 * 由壳解压到 `<userData>/ai-runtime/vendor/{dsh,node}`，再启动 DSH。
 */

const fs = require('node:fs')
const path = require('node:path')
const { spawn } = require('node:child_process')

const DSH_REL = path.join('vendor', 'dsh', 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js')
const NODE_REL = path.join('vendor', 'node', 'node.exe')

function candidateRoots(userData) {
  const roots = []
  const add = (root) => {
    if (!root) return
    const resolved = path.resolve(root)
    if (!roots.includes(resolved)) roots.push(resolved)
  }
  if (process.env.AINOTE_AI_ROOT) add(process.env.AINOTE_AI_ROOT)
  if (userData) add(path.join(userData, 'ai-runtime'))
  try {
    const { app } = require('electron')
    // 兼容此前“单包、运行时在 resources 下”的已安装版本
    if (app?.isPackaged) add(process.resourcesPath)
  } catch {
    // 非 Electron 环境（单元测试）忽略
  }
  add(path.join(__dirname, '..', '..'))
  return roots
}

/** 找一个真正包含 DSH 入口的运行时根目录；找不到时返回未安装状态。 */
function resolveRuntime(userData) {
  for (const root of candidateRoots(userData)) {
    const dsh = path.join(root, DSH_REL)
    if (!fs.existsSync(dsh)) continue
    const node = path.join(root, NODE_REL)
    return { installed: true, root, dsh, node: fs.existsSync(node) ? node : '' }
  }
  return {
    installed: false,
    root: path.join(path.resolve(userData || process.cwd()), 'ai-runtime'),
    dsh: '',
    node: '',
  }
}

/** 在常见位置找 AI 组件包：程序目录、下载目录、项目 release2、userData。 */
function findPackCandidates(userData) {
  const dirs = []
  const addDir = (dir) => {
    if (!dir) return
    const resolved = path.resolve(dir)
    if (!dirs.includes(resolved)) dirs.push(resolved)
  }
  try {
    const { app } = require('electron')
    if (app) {
      addDir(path.dirname(app.getPath('exe')))
      addDir(app.getPath('downloads'))
      if (!app.isPackaged) addDir(path.join(__dirname, '..', '..', 'release2'))
    }
  } catch {
    // 非 Electron 环境忽略
  }
  addDir(process.cwd())
  if (userData) addDir(userData)
  const found = []
  for (const dir of dirs) {
    let names = []
    try {
      names = fs.readdirSync(dir)
    } catch {
      continue
    }
    for (const name of names) {
      if (!/^ainote-ai-pack.*\.7z$/i.test(name)) continue
      const full = path.join(dir, name)
      try {
        const stat = fs.statSync(full)
        if (stat.isFile() && stat.size > 0 && !found.some((item) => item.path === full)) {
          found.push({ name, path: full, size: stat.size })
        }
      } catch {
        // 单个文件读不到就跳过
      }
    }
  }
  return found
}

function runtimeInfo(userData) {
  const info = resolveRuntime(userData)
  const candidates = findPackCandidates(userData)
  return {
    ...info,
    expectedRoot: path.join(path.resolve(userData || process.cwd()), 'ai-runtime'),
    candidate: candidates[0] || null,
    candidates,
  }
}

function extractPack(packPath, targetDir) {
  return new Promise((resolve, reject) => {
    const tar = process.platform === 'win32'
      ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe')
      : 'tar'
    const child = spawn(tar, ['-xf', packPath, '-C', targetDir], {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stderr = ''
    child.stderr.on('data', (chunk) => {
      stderr = (stderr + String(chunk)).slice(-2000)
    })
    child.once('error', reject)
    child.once('exit', (code) => {
      if (code === 0) {
        resolve()
        return
      }
      reject(new Error(stderr.trim().split('\n').pop() || `解压失败（代码 ${code}）`))
    })
  })
}

/**
 * 解压 AI 组件包到 `<userData>/ai-runtime`。
 * 先解到临时目录并校验，通过后才替换旧运行时，失败不会破坏已有安装。
 */
async function installPack(packPath, userData) {
  const source = path.resolve(String(packPath || ''))
  if (!source || !/\.7z$/i.test(source) || !fs.existsSync(source)) {
    throw new Error('请选择有效的 AI 组件包（*.7z）')
  }
  const base = path.resolve(String(userData || ''))
  if (!base) throw new Error('缺少用户数据目录')
  const dest = path.join(base, 'ai-runtime')
  const temp = path.join(base, 'ai-runtime-installing')
  fs.rmSync(temp, { recursive: true, force: true })
  fs.mkdirSync(temp, { recursive: true })
  try {
    await extractPack(source, temp)
    if (!fs.existsSync(path.join(temp, DSH_REL))) {
      throw new Error('组件包内容不完整：缺少 DSH 运行时')
    }
    fs.rmSync(dest, { recursive: true, force: true })
    fs.renameSync(temp, dest)
  } catch (error) {
    fs.rmSync(temp, { recursive: true, force: true })
    throw error
  }
  const dsh = path.join(dest, DSH_REL)
  if (!fs.existsSync(dsh)) throw new Error('安装后未找到 AI 运行时')
  const node = path.join(dest, NODE_REL)
  return { installed: true, root: dest, dsh, node: fs.existsSync(node) ? node : '' }
}

module.exports = { resolveRuntime, runtimeInfo, findPackCandidates, installPack, DSH_REL, NODE_REL }
