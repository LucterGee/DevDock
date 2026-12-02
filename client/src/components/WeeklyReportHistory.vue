<script setup lang="ts">
import { computed, ref } from 'vue'
import MarkdownIt from 'markdown-it'
import { History, Pencil, Search, Trash2, X } from 'lucide-vue-next'
import { socket } from '../utils/socket'
import { useEscapeKey } from '../utils/useEscapeKey'

type HistoryReport = {
  id: string
  createdAt: string
  startDate?: string
  endDate?: string
  title: string
  meta?: { authorNames: string[]; commitCount: number; repositories: string[] }
}
type HistoryDetail = HistoryReport & { markdown: string }

const props = defineProps<{ reports: HistoryReport[] }>()
const emit = defineEmits<{ close: []; load: [report: HistoryDetail]; changed: [] }>()

useEscapeKey(() => emit('close'))

const emitRequest = <T,>(event: string, payload: unknown = {}) => new Promise<T>((resolve, reject) => {
  socket.emit(event, payload, (response: any) => {
    if (response?.success === false) reject(new Error(response.error?.message || response.error || '操作失败'))
    else resolve(response?.data as T)
  })
})

const md = new MarkdownIt({ linkify: true })
const rendered = computed(() => (detail.value?.markdown ? md.render(detail.value.markdown) : ''))

const keyword = ref('')
const selectedId = ref('')
const detail = ref<HistoryDetail | null>(null)
const renaming = ref(false)
const renameDraft = ref('')
const busy = ref(false)

const filtered = computed(() => {
  const key = keyword.value.trim().toLowerCase()
  if (!key) return props.reports
  return props.reports.filter((report) => [
    report.title,
    report.startDate,
    report.endDate,
    report.createdAt,
    ...(report.meta?.repositories || [])
  ].some((field) => String(field || '').toLowerCase().includes(key)))
})

const select = async (report: HistoryReport) => {
  selectedId.value = report.id
  renaming.value = false
  detail.value = null
  try {
    detail.value = await emitRequest<HistoryDetail>('weekly-report:history:get', { id: report.id })
  } catch (error: any) { window.$toast?.warning?.(error.message) }
}

const startRename = () => {
  if (!detail.value) return
  renameDraft.value = detail.value.title
  renaming.value = true
}

// 后端 saveReport 是整体覆盖，重命名必须带上原有正文与区间
const commitRename = async () => {
  if (!detail.value || busy.value) return
  const title = renameDraft.value.trim()
  if (!title || title === detail.value.title) { renaming.value = false; return }
  busy.value = true
  try {
    const saved = await emitRequest<HistoryDetail>('weekly-report:history:save', { report: { ...detail.value, title } })
    detail.value = saved
    renaming.value = false
    emit('changed')
  } catch (error: any) { window.$toast?.warning?.(error.message) }
  finally { busy.value = false }
}

const remove = async () => {
  if (!detail.value || busy.value) return
  const ok = await window.$confirm(`确定删除「${detail.value.title}」？`, '删除历史汇报', {
    type: 'warning',
    confirmText: '删除'
  })
  if (!ok) return
  busy.value = true
  try {
    await emitRequest('weekly-report:history:remove', { id: detail.value.id })
    selectedId.value = ''
    detail.value = null
    emit('changed')
  } catch (error: any) { window.$toast?.warning?.(error.message) }
  finally { busy.value = false }
}
</script>

<template>
  <div class="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm" @mousedown.self="emit('close')">
    <div class="flex h-[70vh] w-full max-w-4xl flex-col overflow-hidden rounded-lg border border-gray-700 bg-gray-800 shadow-2xl">
      <div class="flex items-center justify-between border-b border-gray-700 p-4">
        <h3 class="flex items-center gap-2 text-sm font-semibold text-gray-100">
          <History class="h-4 w-4 text-blue-400" />历史汇报
        </h3>
        <button class="px-2 text-gray-400 transition hover:text-gray-100" @click="emit('close')"><X class="h-4 w-4" /></button>
      </div>

      <div class="flex min-h-0 flex-1">
        <div class="flex w-72 shrink-0 flex-col border-r border-gray-700">
          <div class="flex items-center gap-2 border-b border-gray-700 p-3">
            <Search class="h-3.5 w-3.5 shrink-0 text-gray-500" />
            <input
              v-model="keyword"
              class="min-w-0 flex-1 bg-transparent text-xs text-gray-100 placeholder:text-gray-500 focus:outline-none"
              placeholder="搜索标题、日期或仓库"
            />
          </div>
          <div class="min-h-0 flex-1 overflow-y-auto overscroll-contain">
            <div
              v-for="report in filtered"
              :key="report.id"
              class="cursor-pointer border-b border-gray-700/60 px-3 py-2 transition hover:bg-gray-700/40"
              :class="report.id === selectedId ? 'bg-gray-700/60' : ''"
              @click="select(report)"
            >
              <div class="truncate text-xs text-gray-100" :title="report.title">{{ report.title }}</div>
              <div class="mt-0.5 flex items-center gap-2 text-[10px] text-gray-500">
                <span>{{ report.createdAt.slice(0, 10) }}</span>
                <span v-if="report.meta?.commitCount">{{ report.meta.commitCount }} 条提交</span>
              </div>
            </div>
          </div>
        </div>

        <div class="flex min-w-0 flex-1 flex-col">
          <template v-if="detail">
            <div class="flex items-center gap-2 border-b border-gray-700 p-3">
              <input
                v-if="renaming"
                v-model="renameDraft"
                class="min-w-0 flex-1 rounded border border-gray-600 bg-gray-900 px-2 py-1 text-xs text-gray-100"
                @keydown.enter="commitRename"
                @keydown.esc="renaming = false"
              />
              <span v-else class="min-w-0 flex-1 truncate text-xs font-medium text-gray-100" :title="detail.title">{{ detail.title }}</span>
              <button class="shrink-0 rounded p-1 text-gray-500 transition hover:bg-gray-700 hover:text-gray-100" title="重命名" @click="startRename"><Pencil class="h-3.5 w-3.5" /></button>
              <button class="shrink-0 rounded p-1 text-gray-500 transition hover:bg-gray-700 hover:text-red-400" title="删除" @click="remove"><Trash2 class="h-3.5 w-3.5" /></button>
              <button class="shrink-0 rounded bg-blue-600 px-3 py-1 text-xs font-medium text-white transition hover:bg-blue-500" @click="emit('load', detail)">载入</button>
            </div>
            <div class="markdown-body min-h-0 flex-1 overflow-auto overscroll-contain p-4 text-sm text-gray-100" v-html="rendered" />
          </template>
        </div>
      </div>
    </div>
  </div>
</template>
