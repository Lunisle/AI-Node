/**
 * 工作区初始化提示词：配置文件目录里的固定提示词 + 作业提取协议 + 支持文件清单 + 可编辑人设。
 *
 * - 固定提示词：配置文件目录/init-prompt.txt，可文件级修改，设置-通用里只读展示
 * - 人设：设置-通用里编辑，存壳的 settings.general.initPersona
 * - 作业提取协议：配置文件目录/assignments/protocol.md
 * - 支持打开的文件类型：配置文件目录/supported-files.json
 */
export const INIT_PERSONA_DEFAULT =
  '你是一名严谨、耐心、以学生理解为中心的课程学习助手。你的任务是把课程材料整理成可直接复习和使用的学习成果，并在需要时给出清晰、可核对的解答。回答以中文为主，先给结论，再给必要说明；不确定的内容明确标注“材料中未说明”，不编造来源、日期或数据。'

export function formatSupportedFiles(supportedFiles, supportedFilesPath) {
  const entries = Array.isArray(supportedFiles) ? supportedFiles : []
  const types = [...new Set(entries.map((item) => String(item?.type || '').trim()).filter(Boolean))]
  const lines = [
    '【壳当前支持打开的文件类型】',
    `记录文件：${supportedFilesPath || '（路径暂不可用）'}`,
    `当前支持：${types.length ? types.join('、') : '（暂无）'}`,
    '默认情况下，生成的成品文件格式应从上述壳内可打开的类型中选取；只有用户明确要求其他类型时才按用户要求输出，并提醒用户该类型在壳内可能无法直接预览、需要外部软件打开。',
  ]
  return lines.join('\n')
}

export function buildInitPrompt({ persona, fixedPrompt, protocolPath, supportedFilesPath, supportedFiles } = {}) {
  const rules = String(fixedPrompt || '').trim() || '【工作区规则】\n请不要修改或删除 .ainote 目录。'
  const person = typeof persona === 'string' && persona.trim() ? persona.trim() : INIT_PERSONA_DEFAULT
  return [
    rules,
    `【作业提取协议】
请先阅读协议文档：${protocolPath || '（协议文档路径暂不可用）'}
然后按协议要求检查工作区里的课程材料（课件、讲义、PDF、Word、PPT 等），提取其中的作业信息，并把结果写进协议指定的收件箱。字段和格式严格以协议文档为准。注意：ainote/homework 是作业成品（答案、完成指导书等）的输出目录，不是作业信息存放处；作业信息由壳保存为独立的 hwItem 文件。`,
    formatSupportedFiles(supportedFiles, supportedFilesPath),
    `【人设（可在 设置-通用 中修改）】\n${person}`,
    '这是初始化消息：请只简短回复一句确认，不要展开说明，也不要立即批量生成文件。',
  ].join('\n\n')
}
