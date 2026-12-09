<script setup lang="ts">
import { ref } from 'vue'
import { Cookie } from 'lucide-vue-next'

const STORAGE_KEY = 'tt-cookie-consent'

const visible = ref(!localStorage.getItem(STORAGE_KEY))

function acknowledge() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify({ ack: true, at: new Date().toISOString() }))
  visible.value = false
}
</script>

<template>
  <Transition
    enter-active-class="transition-all duration-300"
    enter-from-class="opacity-0 translate-y-4"
    enter-to-class="opacity-100 translate-y-0"
    leave-active-class="transition-all duration-200"
    leave-from-class="opacity-100"
    leave-to-class="opacity-0 translate-y-4"
  >
    <div
      v-if="visible"
      role="dialog"
      aria-label="Information cookies"
      class="fixed bottom-3 left-3 right-3 z-50 flex items-center gap-3 rounded-xl border border-border-hover bg-surface/95 px-3 py-2.5 shadow-2xl backdrop-blur sm:bottom-5 sm:left-5 sm:right-auto sm:max-w-sm"
    >
      <Cookie class="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
      <p class="min-w-0 flex-1 text-xs leading-snug text-foreground-muted">
        Un seul cookie, pour rester connecté. Mesure d'audience anonyme, sans cookie.
        <router-link to="/legal?tab=privacy" class="text-primary hover:underline">En savoir plus</router-link>
      </p>
      <button
        class="shrink-0 rounded-lg bg-primary px-3 py-1.5 text-xs font-semibold text-white hover:bg-primary-hover transition-colors"
        @click="acknowledge"
      >
        OK
      </button>
    </div>
  </Transition>
</template>
