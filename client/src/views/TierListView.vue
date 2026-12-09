<script setup lang="ts">
import { ref, onMounted, computed } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useI18n } from 'vue-i18n'
import NavBar from '@/components/NavBar.vue'
import TierRow from '@/components/tierlist/TierRow.vue'
import TierItem from '@/components/tierlist/TierItem.vue'
import { useRoomStore } from '@/stores/room'
import { ArrowLeft, Download, Calendar, LayoutGrid, Copy, Settings2, Share2, Code, Flag } from 'lucide-vue-next'
import ReportModal from '@/components/ReportModal.vue'
import { API_BASE } from '@/config'
import { getCategoryBadgeColor, getCategoryLabel } from '@/lib/utils'

const route = useRoute()
const router = useRouter()
const { t } = useI18n()
const roomStore = useRoomStore()

const isEmbed = computed(() => route.query.embed === 'true')

interface TierListData {
  _id: string
  roomId: string
  title: string
  rows: { id: string; label: string; color: string; items: { id: string; imageUrl: string; label: string }[] }[]
  pool: { id: string; imageUrl: string; label: string }[]
  downloads: number
  category: string
  coverImage: string
  createdAt: string
}

const tierlist = ref<TierListData | null>(null)
const isLoading = ref(true)
const error = ref('')
const isCloning = ref(false)
const activeRowMenu = ref<string | null>(null)

function toggleRowMenu(rowId: string) {
  activeRowMenu.value = activeRowMenu.value === rowId ? null : rowId
}

function deleteRow(index: number) {
  if (!tierlist.value) return
  const row = tierlist.value.rows[index]
  tierlist.value.pool.push(...row.items)
  tierlist.value.rows.splice(index, 1)
  activeRowMenu.value = null
}

function changeRowColor(index: number, color: string) {
  if (!tierlist.value) return
  tierlist.value.rows[index].color = color
}

const totalItems = computed(() => {
  if (!tierlist.value) return 0
  const rowItems = tierlist.value.rows.reduce((sum, r) => sum + r.items.length, 0)
  return rowItems + tierlist.value.pool.length
})

async function fetchTierList() {
  isLoading.value = true
  error.value = ''
  try {
    const res = await fetch(`${API_BASE}/api/tierlists/${route.params.id}`)
    if (!res.ok) {
      error.value = t('tierlist.notFound')
      return
    }
    const data = await res.json()
    tierlist.value = data.tierlist
    const name = data.tierlist?.title || ''
    document.title = /tier ?list/i.test(name) ? `${name} — TierTogether` : `Tier list ${name} — TierTogether`
  } catch {
    error.value = t('tierlist.loadError')
  } finally {
    isLoading.value = false
  }
}

async function cloneAndUse() {
  if (!tierlist.value || isCloning.value) return
  isCloning.value = true
  try {
    const res = await fetch(`${API_BASE}/api/tierlists/${tierlist.value._id}/clone`, {
      method: 'POST',
      credentials: 'include',
    })
    const data = await res.json()
    if (data.success && data.roomId) {
      roomStore.saveRoomToHistory(data.roomId, tierlist.value.title)
      router.push({ name: 'room', params: { id: data.roomId } })
    }
  } catch (err) {
    console.error('Clone failed:', err)
  } finally {
    isCloning.value = false
  }
}

const shareCopied = ref(false)
const showEmbedModal = ref(false)
const showReportModal = ref(false)
const embedCopied = ref(false)

const embedCode = computed(() => {
  if (!tierlist.value) return ''
  return `<iframe src="https://tiertogether.fr/tierlist/${tierlist.value._id}?embed=true" width="100%" height="600" frameborder="0"></iframe>`
})

async function copyEmbedCode() {
  await navigator.clipboard.writeText(embedCode.value)
  embedCopied.value = true
  setTimeout(() => { embedCopied.value = false }, 2000)
}

async function shareTierList() {
  const url = window.location.href
  const title = tierlist.value?.title || 'TierTogether'

  if (navigator.share) {
    await navigator.share({ title, url, text: t('tierlist.shareText', { title }) })
  } else {
    await navigator.clipboard.writeText(url)
    shareCopied.value = true
    setTimeout(() => { shareCopied.value = false }, 2000)
  }
}

onMounted(() => {
  fetchTierList()
})
</script>

<template>
  <div class="min-h-screen bg-background" :style="isEmbed ? 'overflow: auto' : ''">
    <NavBar v-if="!isEmbed" />

    <main class="mx-auto max-w-4xl px-4 sm:px-10 py-8">
      <!-- Back button -->
      <button
        v-if="!isEmbed"
        class="-ml-2 inline-flex min-h-10 items-center gap-1.5 rounded-lg px-2 text-sm text-foreground-muted hover:text-foreground hover:bg-surface-hover transition-colors mb-4"
        @click="router.push({ name: 'explore' })"
      >
        <ArrowLeft class="h-4 w-4" />
        {{ $t('common.back') }}
      </button>

      <!-- Loading -->
      <div v-if="isLoading" class="space-y-4">
        <div class="h-8 w-2/3 rounded bg-surface-hover animate-pulse" />
        <div class="h-4 w-1/3 rounded bg-surface-hover animate-pulse" />
        <div class="space-y-1 mt-6">
          <div v-for="i in 5" :key="i" class="h-[100px] rounded bg-surface-hover/50 animate-pulse" />
        </div>
      </div>

      <!-- Error -->
      <div v-else-if="error" class="text-center py-16">
        <p class="text-foreground-muted text-lg">{{ error }}</p>
        <button
          class="mt-4 rounded-lg bg-surface-hover border border-border-hover px-4 py-2 text-sm text-foreground hover:bg-surface-active transition-colors"
          @click="router.push({ name: 'explore' })"
        >
          {{ $t('common.back') }}
        </button>
      </div>

      <!-- Content -->
      <article v-else-if="tierlist">
        <!-- Header -->
        <header class="mb-6">
          <h1 class="text-xl sm:text-2xl font-bold tracking-tight text-foreground mb-3">{{ tierlist.title }}</h1>
          <div class="flex flex-wrap items-center gap-3 text-sm text-foreground-muted">
            <span :class="['rounded-full px-2.5 py-0.5 text-xs font-medium', getCategoryBadgeColor(tierlist.category)]">
              {{ getCategoryLabel(tierlist.category) }}
            </span>
            <span class="inline-flex items-center gap-1">
              <Download class="h-3.5 w-3.5" />
              {{ $t('tierlist.downloads', { n: tierlist.downloads || 0 }) }}
            </span>
            <span class="inline-flex items-center gap-1">
              <LayoutGrid class="h-3.5 w-3.5" />
              {{ $t('tierlist.items', { n: totalItems }) }}
            </span>
            <span class="inline-flex items-center gap-1">
              <Calendar class="h-3.5 w-3.5" />
              {{ new Date(tierlist.createdAt).toLocaleDateString() }}
            </span>
          </div>
        </header>

        <!-- Use Template + Share + Embed buttons -->
        <div v-if="!isEmbed" class="mb-6 flex flex-wrap items-center gap-3">
          <button
            class="inline-flex items-center gap-2 rounded-lg bg-primary px-5 py-2.5 text-sm font-semibold text-white shadow-lg shadow-primary/25 hover:bg-primary-hover transition-all disabled:opacity-50 disabled:cursor-not-allowed"
            :disabled="isCloning"
            @click="cloneAndUse"
          >
            <Copy class="h-4 w-4" />
            {{ isCloning ? $t('tierlist.cloning') : $t('tierlist.useTemplate') }}
          </button>
          <button
            class="inline-flex items-center gap-2 rounded-lg bg-surface-hover border border-border-hover px-4 py-2.5 text-sm font-medium text-foreground hover:bg-surface-active transition-all"
            @click="shareTierList"
          >
            <Share2 class="h-4 w-4" />
            {{ shareCopied ? $t('common.linkCopied') : $t('common.share') }}
          </button>
          <button
            class="inline-flex items-center gap-2 rounded-lg bg-surface-hover border border-border-hover px-4 py-2.5 text-sm font-medium text-foreground hover:bg-surface-active transition-all"
            @click="showEmbedModal = !showEmbedModal"
          >
            <Code class="h-4 w-4" />
            Embed
          </button>
          <button
            class="inline-flex items-center gap-2 rounded-lg border border-border-hover bg-surface-hover px-4 py-2.5 text-sm font-medium text-foreground-muted hover:text-amber-400 hover:border-amber-500/40 transition-all"
            :aria-label="$t('tierlist.reportAria')"
            @click="showReportModal = true"
          >
            <Flag class="h-4 w-4" />
            {{ $t('tierlist.report') }}
          </button>
        </div>

        <ReportModal
          v-if="showReportModal && tierlist"
          :tierlist-id="tierlist._id"
          :tierlist-title="tierlist.title"
          @close="showReportModal = false"
        />

        <!-- Embed code modal -->
        <div v-if="showEmbedModal && !isEmbed" class="mb-6 rounded-xl border border-border-hover bg-surface p-4">
          <div class="flex items-center justify-between mb-2">
            <h3 class="text-sm font-semibold text-foreground">{{ $t('tierlist.embedCode') }}</h3>
            <button
              class="text-foreground-muted hover:text-foreground text-xs"
              @click="showEmbedModal = false"
            >{{ $t('common.close') }}</button>
          </div>
          <div class="rounded-lg bg-background border border-border p-3 font-mono text-xs text-foreground-muted break-all select-all">
            {{ embedCode }}
          </div>
          <button
            class="mt-3 inline-flex items-center gap-1.5 rounded-lg bg-primary px-4 py-2 text-xs font-medium text-white hover:bg-primary-hover transition-colors"
            @click="copyEmbedCode"
          >
            <Copy class="h-3.5 w-3.5" />
            {{ embedCopied ? $t('common.copied') : $t('common.copy') }}
          </button>
        </div>

        <!-- Tier Rows -->
        <section :aria-label="$t('tierlist.rankingAria')" class="rounded-xl border border-border-hover bg-surface overflow-visible shadow-2xl">
          <div
            v-for="(row, index) in tierlist.rows"
            :key="row.id"
            class="group/preview relative"
          >
            <TierRow
              :row-index="index"
              :readonly="true"
              :row="row"
            />

            <!-- Gear button (hidden in embed) -->
            <template v-if="!isEmbed">
              <button
                class="absolute right-2 top-1/2 -translate-y-1/2 rounded-md bg-surface-hover/80 p-1.5 text-foreground-muted opacity-0 transition-all hover:bg-surface-active hover:text-foreground group-hover/preview:opacity-100"
                @click.stop="toggleRowMenu(row.id)"
              >
                <Settings2 class="h-4 w-4" />
              </button>

              <!-- Row menu popover -->
              <div
                v-if="activeRowMenu === row.id"
                class="absolute right-10 top-1/2 -translate-y-1/2 z-50 rounded-lg border border-border-hover bg-surface-hover p-3 shadow-xl"
              >
                <div class="flex flex-col gap-2 min-w-[140px]">
                  <label class="flex items-center gap-2 text-sm text-foreground cursor-pointer">
                    <input
                      type="color"
                      :value="row.color"
                      class="h-6 w-6 cursor-pointer rounded border-0 bg-transparent"
                      @input="changeRowColor(index, ($event.target as HTMLInputElement).value)"
                    />
                    {{ $t('tierlist.color') }}
                  </label>
                  <button
                    class="rounded-md bg-red-500/10 px-3 py-1.5 text-sm font-medium text-red-400 hover:bg-red-500/20 transition-colors text-left"
                    @click="deleteRow(index)"
                  >
                    {{ $t('tierlist.deleteRow') }}
                  </button>
                </div>
              </div>
            </template>
          </div>
        </section>

        <!-- Pool -->
        <section v-if="tierlist.pool.length > 0" :aria-label="$t('tierlist.poolAria')" class="mt-6">
          <h2 class="text-sm font-semibold text-foreground-muted mb-3">{{ $t('tierlist.pool', { n: tierlist.pool.length }) }}</h2>
          <div class="rounded-xl border border-border-hover bg-surface p-4">
            <div class="flex flex-wrap gap-2">
              <TierItem v-for="item in tierlist.pool" :key="item.id" :item="item" />
            </div>
          </div>
        </section>
      </article>
    </main>
  </div>
</template>
