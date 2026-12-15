'use strict'

const fs = require('node:fs')
const path = require('node:path')

// electron-builder 的 extraResources 会跳过 node_modules；DSH 运行时整个都在
// node_modules 里，所以在打包后直接复制到 resources/vendor/dsh。
module.exports = async function afterPack(context) {
  const projectDir = context.packager.projectDir
  const resources = path.join(context.appOutDir, 'resources')
  const source = path.join(projectDir, 'vendor', 'dsh')
  if (!fs.existsSync(source)) {
    console.warn('[after-pack] 未找到 vendor/dsh，跳过；打包后的 AI 功能不可用')
    return
  }
  const target = path.join(resources, 'vendor', 'dsh')
  fs.rmSync(target, { recursive: true, force: true })
  fs.cpSync(source, target, { recursive: true, force: true })
}
