'use strict'

/**
 * 生成 AI 组件包：把 vendor/dsh 与 vendor/node 压成 release2/Ainote-AI-Pack-<version>.7z。
 * 压缩级别默认 3（可用环境变量 AINOTE_AI_PACK_LEVEL 覆盖）。
 * 归档内部路径保持 vendor/... 结构，壳解压到 <userData>/ai-runtime 后即可直接使用。
 */

const fs = require('node:fs')
const path = require('node:path')
const { spawnSync } = require('node:child_process')

const root = path.join(__dirname, '..')
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
const level = process.env.AINOTE_AI_PACK_LEVEL || '3'

function find7za() {
  const candidates = []
  if (process.env.SEVEN_ZIP) candidates.push(process.env.SEVEN_ZIP)
  candidates.push(path.join(root, '7za.exe'))
  const cache = path.join(process.env.LOCALAPPDATA || '', 'electron-builder', 'Cache')
  const stack = [cache]
  while (stack.length) {
    const dir = stack.pop()
    let entries = []
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) stack.push(full)
      else if (entry.name.toLowerCase() === '7za.exe') candidates.push(full)
    }
  }
  return candidates.find((file) => fs.existsSync(file)) || ''
}

const seven = find7za()
if (!seven) {
  console.error('[ai-pack] 找不到 7za.exe：请设置 SEVEN_ZIP 或先运行一次 electron-builder 生成缓存。')
  process.exit(1)
}
for (const rel of ['vendor/dsh', 'vendor/node']) {
  if (!fs.existsSync(path.join(root, rel))) {
    console.error(`[ai-pack] 缺少 ${rel}，无法生成 AI 组件包。`)
    process.exit(1)
  }
}

const outDir = path.join(root, 'release2')
fs.mkdirSync(outDir, { recursive: true })
const out = path.join(outDir, `Ainote-AI-Pack-${pkg.version}.7z`)
fs.rmSync(out, { force: true })

console.log(`[ai-pack] 7za: ${seven}`)
console.log(`[ai-pack] 压缩级别 ${level} -> ${out}`)
const started = Date.now()
const result = spawnSync(
  seven,
  ['a', '-t7z', `-mx=${level}`, '-ms=off', '-mf=BCJ', '-y', out, 'vendor\\dsh', 'vendor\\node'],
  { cwd: root, stdio: 'inherit' },
)
if (result.status !== 0) {
  console.error(`[ai-pack] 7za 退出代码 ${result.status}`)
  process.exit(result.status || 1)
}
const mb = (fs.statSync(out).size / 1024 / 1024).toFixed(1)
console.log(`[ai-pack] 完成：${out}（${mb} MB，用时 ${Math.round((Date.now() - started) / 1000)} 秒）`)
