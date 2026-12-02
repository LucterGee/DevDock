<script setup lang="ts">
import { FolderGit2, X } from 'lucide-vue-next'
import { isImeComposing } from '../utils/ime'

type Repository = { id: string; name: string; path: string; enabled: boolean }
type Identity = { name: string; emails: string[] }

defineProps<{ repositories: Repository[]; identityOptions: Identity[] }>()
const rootPath = defineModel<string>('rootPath', { required: true })
const selectedIdentities = defineModel<string[]>('selectedIdentities', { required: true })
const emit = defineEmits<{
  (event: 'close'): void
  (event: 'select-dir'): void
  (event: 'import'): void
  (event: 'toggle', repository: Repository): void
  (event: 'remove', repository: Repository): void
}>()

const onEnter = (event: KeyboardEvent) => {
  if (isImeComposing(event)) return
  emit('import')
}
</script>

<template>
  <div class="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm" @mousedown.self="emit('close')">
    <div class="flex h-[70vh] w-full max-w-2xl flex-col overflow-hidden rounded-lg border border-gray-700 bg-gray-800 shadow-2xl">
      <div class="flex items-center justify-between border-b border-gray-700 p-4">
        <h3 class="flex items-center gap-2 text-sm font-semibold text-gray-100">
          <FolderGit2 class="h-4 w-4 text-blue-400" />Git 仓库管理
        </h3>
        <button class="px-2 text-gray-400 transition hover:text-gray-100" @click="emit('close')"><X class="h-4 w-4" /></button>
      </div>

      <div class="flex gap-2 border-b border-gray-700 p-4">
        <input
          v-model="rootPath"
          class="min-w-0 flex-1 rounded border border-gray-600 bg-gray-900 px-2 py-1.5 text-xs text-gray-100"
          placeholder="扫描根目录"
          @keydown.enter="onEnter"
        />
        <button class="shrink-0 rounded border border-gray-600 px-3 text-xs text-gray-300 transition hover:border-blue-500 hover:text-blue-400" @click="emit('select-dir')">选择</button>
        <button class="shrink-0 rounded bg-blue-600 px-3 text-xs font-medium text-white transition hover:bg-blue-500" @click="emit('import')">导入</button>
      </div>

      <div class="flex min-h-0 flex-1">
        <div class="flex min-w-0 flex-1 flex-col border-r border-gray-700">
          <h4 class="px-4 py-2 text-xs font-medium text-gray-400">Git 仓库</h4>
          <div class="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-4">
            <div v-for="repository in repositories" :key="repository.id" class="flex items-center gap-2 border-t border-gray-700 py-1.5 text-sm first:border-t-0">
              <input type="checkbox" class="shrink-0" :checked="repository.enabled" @change="emit('toggle', repository)" />
              <span class="min-w-0 flex-1 truncate" :title="repository.path">{{ repository.name }}</span>
              <button
                class="shrink-0 rounded p-1 text-gray-500 transition hover:bg-gray-700 hover:text-red-400"
                title="移除"
                @click="emit('remove', repository)"
              ><X class="h-3.5 w-3.5" /></button>
            </div>
          </div>
        </div>

        <div class="flex min-w-0 flex-1 flex-col">
          <h4 class="px-4 py-2 text-xs font-medium text-gray-400">本人作者名</h4>
          <div class="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-4">
            <label v-for="identity in identityOptions" :key="identity.name" class="mb-2 flex items-start gap-2 text-sm">
              <input v-model="selectedIdentities" type="checkbox" :value="identity.name" class="mt-1 shrink-0" />
              <span class="min-w-0 flex-1">
                <span class="block truncate" :title="identity.name">{{ identity.name }}</span>
                <span class="block truncate text-[10px] text-gray-500" :title="identity.emails.join('\n')">{{ identity.emails.join(', ') }}</span>
              </span>
            </label>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
