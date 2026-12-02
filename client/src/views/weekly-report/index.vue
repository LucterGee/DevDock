<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import MarkdownIt from 'markdown-it'
import { socket } from '../../utils/socket'
import { useAiConfig } from '../../utils/useAiConfig'
import { ChevronDown, FolderGit2, History } from 'lucide-vue-next'
import WeeklyReportRepos from '../../components/WeeklyReportRepos.vue'
import WeeklyReportHistory from '../../components/WeeklyReportHistory.vue'
import { defaultDateRange, groupCommits, toggleCommitSelection, toDateInput, type WeeklyReportCommit } from '../../utils/weeklyReport'

type Repository = { id: string; name: string; path: string; enabled: boolean }
type Identity = { name: string; emails: string[] }
type Activity = { commits: WeeklyReportCommit[]; errors: Array<{ repositoryId: string; message: string }> }
type HistoryReport = {
  id: string
  createdAt: string
  startDate?: string
  endDate?: string
  title: string
  meta?: { authorNames: string[]; commitCount: number; repositories: string[] }
}

const repositories = ref<Repository[]>([])
const identities = ref<Identity[]>([])
const selectedIdentities = ref<string[]>([])
// 后端已保存的作者（含邮箱），用于在重新保存时保留扫不到的作者信息
const savedIdentities = ref<Identity[]>([])
const activity = ref<Activity>({ commits: [], errors: [] })
const selectedCommits = ref<Set<string>>(new Set())
const reportMarkdown = ref('')
const history = ref<HistoryReport[]>([])
const rootPath = ref('')
const loading = ref(false)
const generating = ref(false)
const { getSceneConfig } = useAiConfig()
const dates = ref(defaultDateRange())
const showRepos = ref(false)
const showHistory = ref(false)

const md = new MarkdownIt({ linkify: true })
const renderedReport = computed(() => (reportMarkdown.value ? md.render(reportMarkdown.value) : ''))

const grouped = computed(() => groupCommits(activity.value.commits))
const hasCommits = computed(() => Object.keys(grouped.value).length > 0)
const selectedCount = computed(() => selectedCommits.value.size)

// 最后一次汇报的结束日期；没有可用的历史区间时不显示快捷入口
const lastReportEndDate = computed(() => history.value[0]?.endDate || '')

const emitRequest = <T,>(event: string, payload: unknown = {}) => new Promise<T>((resolve, reject) => {
  socket.emit(event, payload, (response: any) => {
    if (response?.success === false) reject(new Error(response.error?.message || response.error || '操作失败'))
    else resolve(response?.data as T)
  })
})

// 已选中的作者即使当前仓库扫不到，也要保留在列表里，避免看起来被清空
const identityOptions = computed(() => {
  const known = new Set(identities.value.map((identity) => identity.name))
  const missing = selectedIdentities.value
    .filter((name) => !known.has(name))
    .map((name) => ({ name, emails: [] as string[] }))
  return [...identities.value, ...missing].sort((a, b) => a.name.localeCompare(b.name))
})

// keepSelection：导入或移除仓库后重新拉取时，不要覆盖用户在弹窗里刚勾选的作者
const loadRepositories = async ({ keepSelection = false } = {}) => {
  repositories.value = await emitRequest<Repository[]>('weekly-report:repositories:list')
  const result = await emitRequest<{ selected: Identity[]; candidates: Identity[] }>('weekly-report:identities:list')
  identities.value = result.candidates
  savedIdentities.value = result.selected
  if (!keepSelection) selectedIdentities.value = result.selected.map((identity) => identity.name)
  await refreshHistory()
}

const selectRootPath = () => {
  socket.emit('dialog:select-directory', (result: any) => {
    if (result?.success && result.path) rootPath.value = result.path
  })
}
const importRoot = async () => {
  if (!rootPath.value.trim()) return
  try {
    await emitRequest('weekly-report:repositories:import-root', { rootPath: rootPath.value.trim() })
    rootPath.value = ''
    await loadRepositories({ keepSelection: true })
  } catch (error: any) { window.$toast?.warning?.(error.message) }
}

const toggleRepository = async (repository: Repository) => {
  try {
    await emitRequest('weekly-report:repositories:set-enabled', { id: repository.id, enabled: !repository.enabled })
    repository.enabled = !repository.enabled
  } catch (error: any) { window.$toast?.warning?.(error.message) }
}

const removeRepository = async (repository: Repository) => {
  const ok = await window.$confirm(`确定从列表中移除「${repository.name}」？`, '从列表移除', {
    type: 'warning',
    confirmText: '移除'
  })
  if (!ok) return
  try {
    await emitRequest('weekly-report:repositories:remove', { id: repository.id })
    await loadRepositories({ keepSelection: true })
  } catch (error: any) { window.$toast?.warning?.(error.message) }
}

const saveIdentities = async () => {
  const emailsOf = (name: string) =>
    identities.value.find((item) => item.name === name)?.emails
    || savedIdentities.value.find((item) => item.name === name)?.emails
    || []
  const selected = selectedIdentities.value.map((name) => ({ name, emails: emailsOf(name) }))
  savedIdentities.value = await emitRequest<Identity[]>('weekly-report:identities:save', { identities: selected })
}

const collect = async () => {
  loading.value = true
  try {
    // 采集用的是后端保存的作者名，不先落库就会拿旧作者采集
    await saveIdentities()
    activity.value = await emitRequest<Activity>('weekly-report:activity:collect', dates.value)
    selectedCommits.value = new Set(activity.value.commits.map((commit) => commit.hash))
  } catch (error: any) { window.$toast?.warning?.(error.message) }
  finally { loading.value = false }
}

const QUICK_RANGES = [
  { label: '今天', offset: 0 },
  { label: '近24小时', offset: 1 },
  { label: '近3天', offset: 2 },
  { label: '近7天', offset: 6 },
  { label: '近15天', offset: 14 },
  { label: '近30天', offset: 29 },
]

// 改日期区间后立即采集，与「上次汇报至今」保持一致
const applyQuickRange = async (offset: number) => {
  const end = new Date()
  const start = new Date()
  start.setDate(start.getDate() - offset)
  dates.value = { startDate: toDateInput(start), endDate: toDateInput(end) }
  await collect()
}

// 以上次汇报的结束日期为起点，到今天为止，并立即采集
const applyLastReportRange = async () => {
  if (!lastReportEndDate.value) return
  dates.value = { startDate: lastReportEndDate.value, endDate: toDateInput(new Date()) }
  await collect()
}

const toggleCommit = (hash: string) => { selectedCommits.value = toggleCommitSelection(selectedCommits.value, hash) }

// 仓库折叠：各自独立，可同时展开多个
const expandedRepos = ref<Set<string>>(new Set())
const isRepoOpen = (name: string) => expandedRepos.value.has(name)
const toggleRepo = (name: string) => {
  const next = new Set(expandedRepos.value)
  if (next.has(name)) next.delete(name)
  else next.add(name)
  expandedRepos.value = next
}

// 整仓选择：折叠状态下也可直接勾选
const repoSelectedCount = (commits: WeeklyReportCommit[]) => commits.filter((c) => selectedCommits.value.has(c.hash)).length
const repoAllSelected = (commits: WeeklyReportCommit[]) => commits.length > 0 && repoSelectedCount(commits) === commits.length
const toggleRepoSelection = (commits: WeeklyReportCommit[]) => {
  const next = new Set(selectedCommits.value)
  const selectAll = !repoAllSelected(commits)
  commits.forEach((c) => { if (selectAll) next.add(c.hash); else next.delete(c.hash) })
  selectedCommits.value = next
}

const generate = async () => {
  generating.value = true
  try {
    await saveIdentities()
    const selected = activity.value.commits.filter((commit) => selectedCommits.value.has(commit.hash))
    const context = await emitRequest('weekly-report:generate-context', { activity: { ...activity.value, commits: selected } })
    const config = getSceneConfig('weeklyReport')
    const result = await emitRequest<string>('weekly-report:generate', {
      context,
      configId: config?.id,
      systemPrompt: '你是工作汇报助手。只根据 Git 活动事实生成简洁中文 Markdown 工作汇报，按项目归类，避免夸大和重复。'
    })
    reportMarkdown.value = result
    await saveGeneratedReport(result)
  } catch (error: any) { window.$toast?.error?.(error.message) }
  finally { generating.value = false }
}

const copyReport = async () => {
  if (!reportMarkdown.value) return
  await navigator.clipboard?.writeText(reportMarkdown.value)
  window.$toast?.success?.('汇报已复制')
}

const refreshHistory = async () => {
  history.value = await emitRequest<HistoryReport[]>('weekly-report:history:list')
}

// 生成成功即落库，汇报内容只读，不存在二次编辑
const saveGeneratedReport = async (markdown: string) => {
  try {
    await emitRequest('weekly-report:history:save', { report: { ...dates.value, markdown } })
    await refreshHistory()
  } catch (error: any) { window.$toast?.warning?.(error.message) }
}

const loadHistoryReport = (report: { markdown: string }) => {
  reportMarkdown.value = report.markdown
  showHistory.value = false
}

onMounted(() => { loadRepositories().catch((error) => window.$toast?.warning?.(error.message)) })
</script>

<template>
  <div class="min-h-screen bg-gray-900 text-gray-100">
    <header class="sticky top-0 z-10 flex h-[83px] items-center justify-between gap-4 border-b border-gray-700 bg-gray-800 px-4 shadow-lg">
      <h1 class="text-lg font-bold text-blue-400">工作汇报</h1>
      <div class="flex items-center gap-2">
        <button class="flex items-center gap-1.5 rounded border border-gray-600 bg-surface px-3 py-[7px] text-xs text-gray-100 transition hover:bg-surface-hover" @click="showRepos = true">
          <FolderGit2 class="h-3.5 w-3.5" />Git 仓库管理
        </button>
        <button class="flex items-center gap-1.5 rounded border border-gray-600 bg-surface px-3 py-[7px] text-xs text-gray-100 transition hover:bg-surface-hover" @click="showHistory = true">
          <History class="h-3.5 w-3.5" />历史汇报
        </button>
        <button class="rounded bg-blue-600 px-3 py-2 text-xs font-medium text-white transition hover:bg-blue-500" @click="$router.push('/dashboard')">返回项目</button>
      </div>
    </header>

    <div class="flex flex-wrap items-end gap-3 border-b border-gray-700 bg-gray-800 px-4 py-3">
      <label class="text-xs text-gray-400">开始日期
        <input v-model="dates.startDate" type="date" class="mt-1 block rounded border border-gray-600 bg-gray-900 px-2 py-1.5 text-sm text-gray-100" />
      </label>
      <label class="text-xs text-gray-400">结束日期
        <input v-model="dates.endDate" type="date" class="mt-1 block rounded border border-gray-600 bg-gray-900 px-2 py-1.5 text-sm text-gray-100" />
      </label>
      <div class="flex items-end gap-1">
        <button
          v-for="range in QUICK_RANGES"
          :key="range.label"
          class="rounded border border-gray-600 px-2 py-1.5 text-xs text-gray-300 transition hover:border-blue-500 hover:text-blue-400"
          @click="applyQuickRange(range.offset)"
        >{{ range.label }}</button>
        <button
          v-if="lastReportEndDate"
          class="rounded border border-gray-600 px-2 py-1.5 text-xs text-gray-300 transition hover:border-blue-500 hover:text-blue-400"
          @click="applyLastReportRange"
        >上次汇报至今</button>
      </div>
      <button class="ml-auto rounded bg-gray-700 px-4 py-2 text-sm text-gray-100 transition hover:bg-gray-600 disabled:opacity-50" :disabled="loading" @click="collect">{{ loading ? '采集中…' : '刷新活动' }}</button>
      <button class="rounded bg-blue-600 px-4 py-2 text-sm font-medium text-white transition hover:bg-blue-500 disabled:opacity-50" :disabled="generating || !activity.commits.length" @click="generate">{{ generating ? '生成中…' : `生成汇报 (${selectedCount})` }}</button>
    </div>

    <main class="space-y-4 p-4">
      <div v-if="activity.errors.length" class="rounded border border-yellow-700/50 bg-yellow-900/20 p-3 text-xs text-yellow-300">部分仓库采集失败：{{ activity.errors.map((error) => error.message).join('；') }}</div>

      <section v-if="hasCommits" class="space-y-2">
        <h2 class="text-sm font-semibold">修改记录</h2>
        <div v-for="(commits, name) in grouped" :key="name" class="rounded border border-gray-700 bg-gray-800">
          <div
            class="flex cursor-pointer select-none items-center gap-2 px-3 py-2 transition hover:bg-gray-700/30"
            @click="toggleRepo(String(name))"
          >
            <input
              type="checkbox"
              class="shrink-0"
              :checked="repoAllSelected(commits)"
              @click.stop
              @change="toggleRepoSelection(commits)"
            />
            <span class="min-w-0 flex-1 truncate text-sm font-semibold text-blue-300" :title="String(name)">{{ name }}</span>
            <span class="shrink-0 font-mono text-[11px] text-gray-500">{{ repoSelectedCount(commits) }}/{{ commits.length }}</span>
            <ChevronDown
              class="h-4 w-4 shrink-0 text-gray-500 transition-transform"
              :class="isRepoOpen(String(name)) ? 'rotate-180' : ''"
            />
          </div>

          <div v-show="isRepoOpen(String(name))" class="border-t border-gray-700/60">
            <label
              v-for="commit in commits"
              :key="commit.hash"
              class="flex gap-2 border-t border-gray-700/40 px-3 py-2 text-sm first:border-t-0"
            >
              <input type="checkbox" class="mt-1 shrink-0" :checked="selectedCommits.has(commit.hash)" @change="toggleCommit(commit.hash)" />
              <span class="min-w-0">
                <span class="block">{{ commit.subject }}</span>
                <span class="block truncate text-[10px] text-gray-500">{{ commit.hash.slice(0, 7) }} · {{ commit.authoredAt }}</span>
              </span>
            </label>
          </div>
        </div>
      </section>

      <section class="rounded border border-gray-700 bg-gray-800 p-4">
        <div class="mb-3 flex items-center justify-between">
          <h2 class="text-sm font-semibold">汇报内容</h2>
          <button class="rounded bg-gray-700 px-3 py-1 text-xs text-gray-100 transition hover:bg-gray-600" @click="copyReport">复制</button>
        </div>
        <div
          class="markdown-body min-h-[360px] overflow-auto overscroll-contain rounded border border-gray-600 bg-gray-900 p-4 text-sm text-gray-100"
          v-html="renderedReport"
        />
      </section>
    </main>

    <WeeklyReportRepos
      v-if="showRepos"
      v-model:root-path="rootPath"
      v-model:selected-identities="selectedIdentities"
      :repositories="repositories"
      :identity-options="identityOptions"
      @close="showRepos = false"
      @select-dir="selectRootPath"
      @import="importRoot"
      @toggle="toggleRepository"
      @remove="removeRepository"
    />

    <WeeklyReportHistory
      v-if="showHistory"
      :reports="history"
      @close="showHistory = false"
      @load="loadHistoryReport"
      @changed="refreshHistory"
    />
  </div>
</template>

