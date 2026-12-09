<script setup lang="ts">
import { ref, computed } from 'vue'
import { useRouter } from 'vue-router'
import { useI18n } from 'vue-i18n'
import { Plus, User } from 'lucide-vue-next'
import { tierlistSlugId } from '@/lib/utils'

interface HeroItem {
  _id: string
  title: string
  coverImage?: string
}

const props = defineProps<{ items: HeroItem[] }>()

const router = useRouter()
const { t } = useI18n()

const code = ref('')
const codeError = ref('')

// The board is the hero: the most-cloned lists drop into S → C, and D stays
// open as an invitation. Rows reuse the site's own tier colours.
const rows = computed(() => {
  const withCover = props.items.filter((i) => i.coverImage)
  return [
    { label: 'S', color: 'var(--color-tier-s)', items: withCover.slice(0, 2) },
    { label: 'A', color: 'var(--color-tier-a)', items: withCover.slice(2, 4) },
    { label: 'B', color: 'var(--color-tier-b)', items: withCover.slice(4, 5) },
    { label: 'C', color: 'var(--color-tier-c)', items: withCover.slice(5, 6) },
    { label: 'D', color: 'var(--color-tier-e)', items: [] as HeroItem[] },
  ]
})

function dropDelay(rowIndex: number, itemIndex: number): string {
  return `${180 + rowIndex * 140 + itemIndex * 90}ms`
}

function joinWithCode() {
  const c = code.value.trim().toUpperCase().replace(/[^A-Z0-9]/g, '')
  if (c.length < 4) {
    codeError.value = t('hero.codeInvalid')
    return
  }
  codeError.value = ''
  router.push({ name: 'room', params: { id: c } })
}
</script>

<template>
  <section class="hero grid gap-10 lg:grid-cols-[1.05fr_1fr] lg:items-center mb-14" :aria-label="$t('hero.aria')">
    <div class="max-w-xl">
      <h1 class="text-[2.6rem] leading-[1.02] sm:text-6xl font-extrabold tracking-[-0.035em] text-foreground">
        {{ $t('hero.title') }}
      </h1>
      <p class="mt-5 text-base sm:text-lg leading-relaxed text-foreground-muted max-w-[46ch]">
        {{ $t('hero.subtitle') }}
      </p>

      <div class="mt-8 flex flex-col sm:flex-row gap-3">
        <router-link
          :to="{ name: 'home' }"
          class="inline-flex items-center justify-center gap-2 rounded-xl bg-primary px-5 py-3 text-sm font-semibold text-white hover:bg-primary-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary transition-colors"
        >
          <Plus class="h-4 w-4" />
          {{ $t('hero.create') }}
        </router-link>

        <form class="flex rounded-xl border border-border-hover bg-surface focus-within:border-primary/60 transition-colors" @submit.prevent="joinWithCode">
          <label for="hero-code" class="sr-only">{{ $t('hero.codeLabel') }}</label>
          <input
            id="hero-code"
            v-model="code"
            maxlength="8"
            autocomplete="off"
            autocapitalize="characters"
            spellcheck="false"
            :placeholder="$t('hero.codePlaceholder')"
            class="w-full sm:w-40 bg-transparent px-4 py-3 text-sm font-semibold tracking-[0.18em] uppercase text-foreground placeholder:tracking-normal placeholder:normal-case placeholder:font-normal placeholder:text-foreground-subtle focus:outline-none"
          />
          <button
            type="submit"
            class="shrink-0 rounded-r-xl px-4 text-sm font-semibold text-foreground hover:bg-surface-hover focus-visible:outline-2 focus-visible:outline-primary transition-colors"
          >
            {{ $t('hero.join') }}
          </button>
        </form>
      </div>
      <p v-if="codeError" class="mt-2 text-xs text-destructive" role="alert">{{ codeError }}</p>

      <router-link
        :to="{ name: 'room', params: { id: 'solo' } }"
        class="mt-5 inline-flex items-center gap-1.5 text-sm text-foreground-muted underline decoration-border-hover underline-offset-4 hover:text-foreground hover:decoration-foreground transition-colors"
      >
        <User class="h-3.5 w-3.5" />
        {{ $t('hero.solo') }}
      </router-link>
    </div>

    <!-- The memorable bit: a real tier board made of the community's top lists -->
    <div class="board rounded-2xl border border-border bg-surface/60 p-2 sm:p-2.5" >
      <div
        v-for="(row, r) in rows"
        :key="row.label"
        :class="['items-stretch gap-2 mt-2 first:mt-0', r === 2 || r === 3 ? 'hidden sm:flex' : 'flex']"
      >
        <div
          class="flex w-12 sm:w-16 shrink-0 items-center justify-center rounded-lg text-xl sm:text-2xl font-extrabold text-black"
          :style="{ background: row.color }"
        >
          {{ row.label }}
        </div>
        <div class="flex min-h-[64px] sm:min-h-[76px] flex-1 items-center gap-2 rounded-lg bg-background/70 p-1.5">
          <router-link
            v-for="(item, i) in row.items"
            :key="item._id"
            :to="{ name: 'tierlist-view', params: { id: tierlistSlugId(item._id, item.title) } }"
            class="tile group relative h-[52px] w-[52px] sm:h-16 sm:w-16 shrink-0 overflow-hidden rounded-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
            :style="{ animationDelay: dropDelay(r, i) }"
            :title="item.title"
          >
            <img :src="item.coverImage" :alt="item.title" class="h-full w-full object-cover" loading="eager" />
            <span class="absolute inset-x-0 bottom-0 truncate bg-black/70 px-1 py-0.5 text-[9px] font-medium text-white opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100 transition-opacity">
              {{ item.title }}
            </span>
          </router-link>
          <span
            v-if="row.items.length === 0"
            class="flex h-[52px] sm:h-16 flex-1 items-center rounded-md border-2 border-dashed border-border-hover px-3 text-xs text-foreground-subtle"
          >
            {{ $t('hero.yourTurn') }}
          </span>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
/* One orchestrated moment: covers drop into their tier once, on load. */
.tile {
  animation: drop 520ms cubic-bezier(0.2, 0.9, 0.25, 1.15) both;
}
@keyframes drop {
  from {
    opacity: 0;
    transform: translateY(-28px) rotate(-6deg) scale(0.9);
  }
  to {
    opacity: 1;
    transform: none;
  }
}
@media (prefers-reduced-motion: reduce) {
  .tile {
    animation: none;
  }
}
</style>
