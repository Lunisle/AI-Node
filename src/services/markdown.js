/**
 * 轻量 Markdown 渲染器（无依赖，只输出安全的 HTML 字符串）。
 *
 * 支持：标题（# / ===）、粗斜体、删除线、行内代码、围栏代码块、无序/有序列表（可嵌套）、
 * 任务列表、引用、分隔线、表格、链接、图片占位。
 *
 * 安全边界：
 * - 所有原文先做 HTML 转义，只有本模块生成的标签会进入结果。
 * - 链接只接受 http(s)/mailto/相对锚点；`javascript:` 之类退化成纯文本。
 * - 不加载远程资源：图片渲染为占位文字，不产生 <img>。
 */

const ESCAPE = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }

export function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, (ch) => ESCAPE[ch])
}

function safeUrl(raw) {
  const url = String(raw || '').trim()
  if (!url) return null
  if (/^(https?:\/\/|mailto:|#|\/|\.\/|\.\.\/)/i.test(url)) return url
  return null
}

function inline(text) {
  let out = escapeHtml(text)
  const slots = []

  const stash = (html) => {
    slots.push(html)
    return `\u0000${slots.length - 1}\u0000`
  }

  // 行内代码优先，避免其中的 * _ 被当成强调。
  out = out.replace(/`([^`]+)`/g, (_, code) => stash(`<code>${code}</code>`))

  // 图片：渲染为占位，不加载远程资源。
  out = out.replace(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g, (_, alt, src) => {
    const url = safeUrl(src)
    const label = alt || '图片'
    return stash(
      url
        ? `<a class="md-image" href="${url}" target="_blank" rel="noreferrer noopener">[图片：${label}]</a>`
        : `<span class="md-image">[图片：${label}]</span>`,
    )
  })

  // 链接。
  out = out.replace(/\[([^\]]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g, (_, label, href) => {
    const url = safeUrl(href)
    return url
      ? stash(`<a href="${url}" target="_blank" rel="noreferrer noopener">${label}</a>`)
      : stash(label)
  })

  // 自动链接 <https://…>。
  out = out.replace(/&lt;((?:https?:\/\/)[^&\s]+)&gt;/g, (_, url) =>
    stash(`<a href="${url}" target="_blank" rel="noreferrer noopener">${url}</a>`),
  )

  out = out
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/__([^_]+)__/g, '<strong>$1</strong>')
    .replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>')
    .replace(/(^|[^_])_([^_\n]+)_/g, '$1<em>$2</em>')
    .replace(/~~([^~]+)~~/g, '<del>$1</del>')

  return out.replace(/\u0000(\d+)\u0000/g, (_, index) => slots[Number(index)] ?? '')
}

function splitRow(line) {
  return line
    .replace(/^\s*\|/, '')
    .replace(/\|\s*$/, '')
    .split('|')
    .map((cell) => cell.trim())
}

function isTableSeparator(line) {
  return /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?\s*$/.test(line)
}

function renderTable(rows) {
  const header = splitRow(rows[0])
  const body = rows.slice(1).map(splitRow)
  const head = header.map((cell) => `<th>${inline(cell)}</th>`).join('')
  const bodyRows = body
    .map((cells) => {
      const padded = header.map((_, index) => cells[index] ?? '')
      return `<tr>${padded.map((cell) => `<td>${inline(cell)}</td>`).join('')}</tr>`
    })
    .join('')
  return `<table class="md-table"><thead><tr>${head}</tr></thead><tbody>${bodyRows}</tbody></table>`
}

const LIST_RE = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/
const TASK_RE = /^\[([ xX])\]\s+(.*)$/
const FENCE_RE = /^\s*(```|~~~)\s*([\w+#.-]*)\s*$/
const HEADING_RE = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/
const HR_RE = /^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/
const QUOTE_RE = /^\s{0,3}>\s?(.*)$/

function renderList(lines, start) {
  // 收集同一列表块，按缩进递归。
  const items = []
  let index = start
  const baseIndent = lines[start].match(LIST_RE)[1].length
  while (index < lines.length) {
    const line = lines[index]
    if (!line.trim()) {
      // 空行后若仍是列表项则继续，否则结束。
      const next = lines[index + 1]
      if (next && LIST_RE.test(next) && next.match(LIST_RE)[1].length >= baseIndent) {
        index += 1
        continue
      }
      break
    }
    const match = line.match(LIST_RE)
    if (!match) break
    const indent = match[1].length
    if (indent < baseIndent) break
    if (indent > baseIndent) break
    items.push({ text: match[3], ordered: /\d/.test(match[2]), marker: match[2] })
    index += 1
    // 收集该条目的续行（更深缩进或普通文本行）。
    while (index < lines.length) {
      const next = lines[index]
      if (!next.trim()) break
      if (LIST_RE.test(next)) break
      if (/^\s{0,3}(#{1,6})\s+/.test(next) || FENCE_RE.test(next) || QUOTE_RE.test(next)) break
      items[items.length - 1].text += ` ${next.trim()}`
      index += 1
    }
  }

  const ordered = items[0]?.ordered ?? false
  const tag = ordered ? 'ol' : 'ul'
  const rendered = items.map((item) => {
    const task = item.text.match(TASK_RE)
    if (task) {
      const checked = task[1].toLowerCase() === 'x'
      return `<li class="md-task${checked ? ' is-checked' : ''}"><span class="md-task-box" aria-hidden="true">${checked ? '☑' : '☐'}</span>${inline(task[2])}</li>`
    }
    return `<li>${inline(item.text)}</li>`
  })
  return { html: `<${tag} class="md-list">${rendered.join('')}</${tag}>`, next: index }
}

/**
 * 把 Markdown 文本渲染为 HTML 字符串。
 * @param {string} text
 * @returns {string}
 */
export function renderMarkdown(text) {
  const lines = String(text ?? '').replace(/\r\n?/g, '\n').split('\n')
  const out = []
  let index = 0

  while (index < lines.length) {
    const line = lines[index]

    if (!line.trim()) {
      index += 1
      continue
    }

    // 围栏代码块
    const fence = line.match(FENCE_RE)
    if (fence) {
      const marker = fence[1]
      const lang = fence[2] || ''
      const body = []
      index += 1
      while (index < lines.length && !lines[index].trim().startsWith(marker)) {
        body.push(lines[index])
        index += 1
      }
      index += 1
      const cls = lang ? ` class="language-${escapeHtml(lang)}"` : ''
      out.push(`<pre class="md-code"><code${cls}>${escapeHtml(body.join('\n'))}</code></pre>`)
      continue
    }

    // 分隔线
    if (HR_RE.test(line)) {
      out.push('<hr />')
      index += 1
      continue
    }

    // 标题
    const heading = line.match(HEADING_RE)
    if (heading) {
      const level = heading[1].length
      out.push(`<h${level}>${inline(heading[2])}</h${level}>`)
      index += 1
      continue
    }

    // 引用（连续行合并）
    if (QUOTE_RE.test(line)) {
      const body = []
      while (index < lines.length && QUOTE_RE.test(lines[index])) {
        body.push(lines[index].replace(QUOTE_RE, '$1'))
        index += 1
      }
      out.push(`<blockquote>${renderMarkdown(body.join('\n'))}</blockquote>`)
      continue
    }

    // 表格
    if (line.includes('|') && index + 1 < lines.length && isTableSeparator(lines[index + 1])) {
      const rows = []
      while (index < lines.length && lines[index].includes('|') && lines[index].trim()) {
        rows.push(lines[index])
        index += 1
      }
      out.push(renderTable(rows))
      continue
    }

    // 列表
    if (LIST_RE.test(line)) {
      const { html, next } = renderList(lines, index)
      out.push(html)
      index = next
      continue
    }

    // 段落：连续非空行合并
    const paragraph = []
    while (index < lines.length) {
      const current = lines[index]
      if (!current.trim()) break
      if (
        FENCE_RE.test(current) ||
        HEADING_RE.test(current) ||
        HR_RE.test(current) ||
        QUOTE_RE.test(current) ||
        LIST_RE.test(current) ||
        (current.includes('|') && index + 1 < lines.length && isTableSeparator(lines[index + 1]))
      ) {
        break
      }
      paragraph.push(current.trim())
      index += 1
    }
    out.push(`<p>${inline(paragraph.join('\n')).replace(/\n/g, '<br />')}</p>`)
  }

  return out.join('\n')
}
