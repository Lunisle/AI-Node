import { createPageHeading } from '../components/PageHeading.js'
import { createDetailPanel } from '../components/DetailPanel.js'
import { assignments as assignmentsApi } from '../services/api.js'
import { openAssignmentDialog } from '../dialogs/AssignmentDialog.js'

export const meta = {
  id: 'assignments',
  label: '作业管理',
  railIcon: 'assignments',
  rightLabel: '调整作业详情宽度',
}

/** 三列固定顺序：待办、待确认、已完成 */
const COLUMNS = [
  { id: 'todo', label: '待办', empty: '暂无待办作业' },
  { id: 'pending', label: '待确认', empty: '暂无待确认作业' },
  { id: 'done', label: '已完成', empty: '暂无已完成作业' },
]

const COLUMN_LABEL = { todo: '待办', pending: '待确认', done: '已完成' }
const STATUS_PILL = { todo: 'is-info', pending: 'is-warn', done: '' }

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]))
}

function dateText(value) {
  return value ? esc(value) : '—'
}

export function create(ctx) {
  let items = []
  let selectedId = null
  let visible = false

  const root = document.createElement('section')
  root.className = 'page-view page-main assignments-page'
  root.setAttribute('aria-label', '作业管理')

  const main = document.createElement('div')
  main.className = 'assignments-main'

  const heading = createPageHeading({
    title: '作业管理',
    actionLabel: '新增作业',
    onAction: () => {
      openAssignmentDialog({
        onSave: async (patch) => {
          await assignmentsApi.create(patch)
          await refresh()
        },
      })
    },
  })

  const metaBar = document.createElement('p')
  metaBar.className = 'page-intro'
  metaBar.textContent = '全局作业库：作业不分科目、不分文档，按状态分为待办、待确认和已完成。新提取的作业先进入“待确认”。'

  const columnsHost = document.createElement('div')
  columnsHost.className = 'columns'
  columnsHost.setAttribute('data-columns', '')

  main.append(heading.element, metaBar, columnsHost)

  const detail = createDetailPanel({
    title: '作业详情',
    onClose: () => deselect(),
  })
  detail.element.classList.add('assignments-detail')
  detail.element.hidden = true

  root.append(main, detail.element)

  function selected() {
    return items.find((item) => item.id === selectedId) || null
  }

  function detailHtml(item) {
    return `
      <div class="detail-sub">
        <span class="subject-chip">${item.subject ? esc(item.subject) : '未填科目'}</span>
        <span class="status-pill ${STATUS_PILL[item.status]}">${COLUMN_LABEL[item.status]}</span>
      </div>
      <h3 class="detail-title">${esc(item.name)}</h3>
      <div class="section-line">基本信息</div>
      <dl class="assignment-facts">
        <dt>作业科目</dt><dd>${item.subject ? esc(item.subject) : '—'}</dd>
        <dt>起始日期</dt><dd>${dateText(item.startDate)}</dd>
        <dt>截至日期</dt><dd>${dateText(item.dueDate)}</dd>
        <dt>来源文件地址</dt><dd>${item.source ? esc(item.source) : '—'}</dd>
      </dl>
      <div class="section-line">作业内容</div>
      <div class="text-box assignment-detail-content">${item.content ? esc(item.content) : '—'}</div>`
  }

  function footerHtml(item) {
    if (item.status === 'pending') {
      return `<button class="button button-danger foot-start" type="button" data-detail-action="remove">删除</button>
        <button class="button button-secondary" type="button" data-detail-action="edit">编辑</button>
        <button class="button button-primary" type="button" data-detail-action="confirm">确认作业</button>`
    }
    if (item.status === 'todo') {
      return `<button class="button button-danger foot-start" type="button" data-detail-action="remove">删除</button>
        <button class="button button-secondary" type="button" data-detail-action="toPending">待确认</button>
        <button class="button button-primary" type="button" data-detail-action="complete">完成</button>`
    }
    return `<button class="button button-danger foot-start" type="button" data-detail-action="remove">删除</button>
      <button class="button button-primary" type="button" data-detail-action="toPending">待确认</button>`
  }

  function renderDetail() {
    const item = selected()
    if (!item) {
      detail.element.hidden = true
      detail.setBody('')
      detail.setFooter('')
      return
    }
    detail.element.hidden = false
    detail.setBody(detailHtml(item))
    detail.setFooter(footerHtml(item))
  }

  function cardHtml(item) {
    const isSelected = item.id === selectedId
    return `<button class="task-card assignment-card${isSelected ? ' is-selected' : ''}" type="button" data-task-id="${esc(item.id)}" aria-pressed="${isSelected}">
      <span class="assignment-row assignment-row-name">
        <span class="assignment-name">${esc(item.name)}</span>
        <span class="subject-chip">${item.subject ? esc(item.subject) : '—'}</span>
      </span>
      <span class="assignment-row assignment-row-date">
        <span class="due-chip">截至：${dateText(item.dueDate)}</span>
      </span>
      <span class="assignment-content">${item.content ? esc(item.content) : '（无作业内容）'}</span>
    </button>`
  }

  function renderColumns() {
    columnsHost.innerHTML = COLUMNS.map((column) => {
      const list = items.filter((item) => item.status === column.id)
      return `<section class="column is-${column.id}" aria-label="${column.label}">
        <header class="col-head">
          <span class="col-name"><i class="col-dot"></i>${column.label}</span>
          <span class="count">${list.length}</span>
        </header>
        <div class="col-body">${list.length ? list.map(cardHtml).join('') : `<p class="col-empty">${column.empty}</p>`}</div>
      </section>`
    }).join('')
  }

  function render() {
    if (selectedId && !items.some((item) => item.id === selectedId)) selectedId = null
    renderColumns()
    renderDetail()
  }

  function select(id) {
    if (!items.some((item) => item.id === id)) return
    selectedId = id
    render()
    columnsHost.querySelector(`[data-task-id="${id}"]`)?.focus()
  }

  function deselect() {
    if (!selectedId) return
    selectedId = null
    render()
  }

  async function refresh() {
    try {
      const list = await assignmentsApi.list()
      items = Array.isArray(list) ? list : []
      render()
    } catch (error) {
      ctx.toast(error?.message || '读取作业失败')
    }
  }

  async function act(id, type) {
    try {
      if (type === 'edit') {
        const item = items.find((entry) => entry.id === id)
        if (!item) return
        openAssignmentDialog({
          item,
          onSave: async (patch) => {
            await assignmentsApi.update(id, patch)
            await refresh()
          },
        })
        return
      }
      if (type === 'confirm') await assignmentsApi.setStatus(id, 'todo')
      else if (type === 'complete') await assignmentsApi.setStatus(id, 'done')
      else if (type === 'toPending') await assignmentsApi.setStatus(id, 'pending')
      else if (type === 'remove') await assignmentsApi.remove(id)
      await refresh()
    } catch (error) {
      ctx.toast(error?.message || '作业操作失败')
    }
  }

  main.addEventListener('click', (event) => {
    const card = event.target.closest('[data-task-id]')
    if (card) {
      select(card.dataset.taskId)
      return
    }
    deselect()
  })

  detail.element.addEventListener('click', (event) => {
    const target = event.target.closest('[data-detail-action]')
    if (!target || !selectedId) return
    void act(selectedId, target.dataset.detailAction)
  })

  assignmentsApi.onChanged(() => {
    void refresh()
  })

  function onEnter() {
    visible = true
    void refresh().then(() => {
      if (!visible) return
      if (selectedId) render()
    })
  }

  return {
    center: root,
    right: detail.element,
    onEnter,
    onLeave() {
      visible = false
      deselect()
    },
  }
}
