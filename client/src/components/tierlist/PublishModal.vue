<script setup lang="ts">
import { ref, computed } from 'vue'
import { useRouter, useRoute } from 'vue-router'
import { useI18n } from 'vue-i18n'
import { useRoomStore } from '@/stores/room'
import { useAuth } from '@/composables/useAuth'
import { useCloudinary } from '@/composables/useCloudinary'
import { X, Globe, Lock, Tag, LogIn, ImagePlus, Upload, Loader2, CheckCircle2 } from 'lucide-vue-next'
import { API_BASE } from '@/config'
import { getCategoryLabel } from '@/lib/utils'

const router = useRouter()
const route = useRoute()
const { t } = useI18n()

function goToLogin() {
  router.push({ name: 'auth', query: { next: route.fullPath } })
}

const emit = defineEmits<{
  close: []
}>()

const store = useRoomStore()
const { user } = useAuth()

const isPublic = ref(true)
const listTitle = ref(store.title)
const category = ref('Other')
const isPublishing = ref(false)
const error = ref('')
const success = ref(false)
const customCover = ref('')

const categories = ['Gaming', 'Food', 'Anime', 'Music', 'Movies', 'Sports', 'Other']

const autoCover = computed(() => {
  for (const row of store.rows) {
    for (const item of row.items) {
      if (item.imageUrl) return item.imageUrl
    }
  }
  for (const item of store.pool) {
    if (item.imageUrl) return item.imageUrl
  }
  return ''
})

const coverImage = computed(() => customCover.value || autoCover.value)

// All images from the tier list (rows + pool) for picker
const allImages = computed(() => {
  const imgs: { url: string; label: string }[] = []
  for (const row of store.rows) {
    for (const item of row.items) {
      if (item.imageUrl) imgs.push({ url: item.imageUrl, label: item.label })
    }
  }
  for (const item of store.pool) {
    if (item.imageUrl) imgs.push({ url: item.imageUrl, label: item.label })
  }
  return imgs
})

const showImagePicker = ref(false)
const isUploading = ref(false)
const isDragOver = ref(false)
const { uploadImage } = useCloudinary()
const fileInput = ref<HTMLInputElement | null>(null)

async function handleFile(file: File) {
  if (!file.type.startsWith('image/')) return
  isUploading.value = true
  try {
    const url = await uploadImage(file)
    customCover.value = url
    showImagePicker.value = false
  } catch {
    error.value = t('publish.uploadFailed')
  } finally {
    isUploading.value = false
  }
}

function onFileSelected(e: Event) {
  const file = (e.target as HTMLInputElement).files?.[0]
  if (file) handleFile(file)
}

function onDrop(e: DragEvent) {
  isDragOver.value = false
  const file = e.dataTransfer?.files[0]
  if (file) handleFile(file)
}

async function publish() {
  if (!store.currentRoom?.tierList?.id) return
  isPublishing.value = true
  error.value = ''

  try {
    const res = await fetch(`${API_BASE}/api/tierlists/${store.currentRoom.tierList.id}/publish`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ isPublic: isPublic.value, category: category.value, coverImage: coverImage.value, title: listTitle.value.trim() }),
    })
    const data = await res.json()
    if (data.success) {
      if (listTitle.value.trim()) store.title = listTitle.value.trim()
      success.value = true
      setTimeout(() => emit('close'), 1500)
    } else {
      error.value = data.error || t('publish.publishFailed')
    }
  } catch {
    error.value = t('common.networkError')
  } finally {
    isPublishing.value = false
  }
}
</script>

<template>
  <Teleport to="body">
    <div
      class="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm"
      @click.self="emit('close')"
    >
      <div class="rounded-2xl border border-border-hover bg-surface p-6 shadow-2xl max-w-md w-full mx-4 max-h-[90vh] overflow-y-auto">
        <!-- Header -->
        <div class="flex items-center justify-between mb-4">
          <h3 class="text-lg font-bold text-foreground">{{ $t('publish.title') }}</h3>
          <button class="-m-1 p-2 rounded-lg hover:bg-surface-hover text-foreground-muted" :aria-label="$t('common.close')" @click="emit('close')">
            <X class="h-4 w-4" />
          </button>
        </div>

        <!-- Not logged in — send them to the full auth page (Google + email). -->
        <template v-if="!user">
          <div class="text-center py-8">
            <LogIn class="h-10 w-10 text-foreground-muted mx-auto mb-3" />
            <p class="text-foreground font-medium mb-1">{{ $t('publish.loginRequired') }}</p>
            <p class="text-sm text-foreground-muted mb-5">{{ $t('publish.loginHint') }}</p>
            <button
              type="button"
              class="inline-flex items-center gap-2 rounded-lg bg-primary px-5 py-2.5 text-sm font-semibold text-white hover:bg-primary-hover transition-colors"
              @click="goToLogin"
            >
              <LogIn class="h-4 w-4" />
              {{ $t('publish.signIn') }}
            </button>
          </div>
        </template>

        <template v-else-if="success">
          <div class="text-center py-8">
            <CheckCircle2 class="h-10 w-10 text-emerald-400 mx-auto mb-3" />
            <p class="text-foreground font-medium">{{ $t('publish.success') }}</p>
          </div>
        </template>

        <template v-else>
          <!-- Preview card + cover picker -->
          <div class="rounded-xl border border-border-hover bg-surface-hover/50 overflow-hidden mb-4">
            <div
              class="relative aspect-video bg-gradient-to-br from-primary/20 to-surface-hover overflow-hidden cursor-pointer group"
              @click="showImagePicker = !showImagePicker"
            >
              <img v-if="coverImage" :src="coverImage" class="w-full h-full object-cover" />
              <div class="absolute inset-0 bg-black/40 flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity">
                <div class="flex items-center gap-2 text-white text-xs font-medium">
                  <ImagePlus class="h-4 w-4" />
                  {{ $t('publish.changeCover') }}
                </div>
              </div>
            </div>
            <div class="p-3">
              <p class="font-bold text-sm text-foreground">{{ listTitle.trim() || store.title }}</p>
              <p class="text-xs text-foreground-muted">{{ store.rows.length }} tiers</p>
            </div>
          </div>

          <!-- Image picker -->
          <div v-if="showImagePicker" class="mb-4">
            <label class="text-xs font-medium text-foreground-muted uppercase tracking-wider mb-2 block">{{ $t('publish.chooseCover') }}</label>

            <!-- Upload from PC (click or drag & drop) -->
            <input ref="fileInput" type="file" accept="image/*" class="hidden" @change="onFileSelected" />
            <div
              :class="['w-full mb-2 flex flex-col items-center justify-center gap-1.5 rounded-lg border-2 border-dashed py-5 text-sm transition-all cursor-pointer',
                isDragOver ? 'border-primary bg-primary/10 text-primary' : 'border-border-hover text-foreground-muted hover:text-primary hover:border-primary/30',
                isUploading ? 'opacity-50 pointer-events-none' : '']"
              @click="fileInput?.click()"
              @dragover.prevent="isDragOver = true"
              @dragleave="isDragOver = false"
              @drop.prevent="onDrop"
            >
              <Loader2 v-if="isUploading" class="h-5 w-5 animate-spin" />
              <Upload v-else class="h-5 w-5" />
              <span class="font-medium">{{ isUploading ? $t('publish.uploading') : $t('publish.dropImage') }}</span>
              <span v-if="!isUploading" class="text-xs text-foreground-subtle">{{ $t('publish.orBrowse') }}</span>
            </div>

            <!-- Or pick from tier list -->
            <div v-if="allImages.length > 0" class="grid grid-cols-4 sm:grid-cols-6 gap-1.5 max-h-40 overflow-y-auto rounded-lg border border-border p-2 bg-surface">
              <button
                v-for="img in allImages"
                :key="img.url"
                :class="['rounded-md overflow-hidden border-2 transition-all aspect-square',
                  coverImage === img.url ? 'border-primary' : 'border-transparent hover:border-border-hover']"
                :title="img.label"
                @click="customCover = img.url; showImagePicker = false"
              >
                <img :src="img.url" :alt="img.label" class="w-full h-full object-cover" />
              </button>
            </div>
          </div>

          <!-- Title -->
          <div class="mb-4">
            <label for="publish-title" class="text-xs font-medium text-foreground-muted mb-2 block">Titre</label>
            <input
              id="publish-title"
              v-model="listTitle"
              type="text"
              maxlength="80"
              class="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground focus:border-primary/50 focus:outline-none focus:ring-2 focus:ring-primary/20"
            />
            <p class="mt-1 text-xs text-foreground-subtle">Tu partais d'un modèle ? Donne-lui un titre à toi, par exemple « Mes pizzas préférées ».</p>
          </div>

          <!-- Visibility -->
          <div class="mb-4">
            <label class="text-xs font-medium text-foreground-muted uppercase tracking-wider mb-2 block">{{ $t('publish.visibility') }}</label>
            <div class="flex gap-2">
              <button
                :class="['flex-1 inline-flex items-center justify-center gap-2 rounded-lg px-3 py-2 text-sm transition-all', isPublic ? 'bg-primary/20 text-primary ring-1 ring-primary/30' : 'bg-surface-hover text-foreground-muted']"
                @click="isPublic = true"
              >
                <Globe class="h-4 w-4" />
                {{ $t('publish.public') }}
              </button>
              <button
                :class="['flex-1 inline-flex items-center justify-center gap-2 rounded-lg px-3 py-2 text-sm transition-all', !isPublic ? 'bg-primary/20 text-primary ring-1 ring-primary/30' : 'bg-surface-hover text-foreground-muted']"
                @click="isPublic = false"
              >
                <Lock class="h-4 w-4" />
                {{ $t('publish.private') }}
              </button>
            </div>
          </div>

          <!-- Category -->
          <div class="mb-4">
            <label class="text-xs font-medium text-foreground-muted uppercase tracking-wider mb-2 flex items-center gap-1">
              <Tag class="h-3 w-3" />
              {{ $t('publish.category') }}
            </label>
            <select
              v-model="category"
              class="w-full rounded-lg border border-border-hover bg-surface-hover px-3 py-2 text-sm text-foreground focus:border-primary/50 focus:outline-none"
            >
              <option v-for="cat in categories" :key="cat" :value="cat">{{ getCategoryLabel(cat) }}</option>
            </select>
          </div>

          <!-- Error -->
          <div v-if="error" class="mb-4 rounded-lg bg-red-500/10 p-3 text-sm text-red-400">{{ error }}</div>

          <!-- Actions -->
          <div class="flex gap-3 justify-end">
            <button class="px-4 py-2 rounded-lg text-sm text-foreground-muted hover:bg-surface-hover transition-colors" @click="emit('close')">
              {{ $t('common.cancel') }}
            </button>
            <button
              :disabled="isPublishing"
              class="px-4 py-2 rounded-lg text-sm bg-primary text-white hover:bg-primary-hover transition-colors disabled:opacity-50"
              @click="publish"
            >
              {{ isPublishing ? $t('publish.publishing') : $t('publish.publishBtn') }}
            </button>
          </div>
        </template>
      </div>
    </div>
  </Teleport>
</template>
