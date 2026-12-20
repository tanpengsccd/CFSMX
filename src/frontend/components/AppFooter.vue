<script setup>
import { computed } from 'vue'
import { useThemeOptions } from '../composables/useThemeOptions.js'

const props = defineProps({
  serverVersion: { type: String, default: '' }
})

const { themeOptions } = useThemeOptions()
const themeVersion = typeof __THEME_VERSION__ !== 'undefined' ? __THEME_VERSION__ : '1.0.0'
const themeHash = typeof __THEME_GIT_HASH__ !== 'undefined' ? __THEME_GIT_HASH__ : 'dev'

const poweredTitle = computed(() =>
  props.serverVersion ? `CFSMX ${props.serverVersion}` : 'CFSMX'
)
</script>

<template>
  <footer class="mx-auto mt-6 w-full max-w-[1360px] border-t border-border/50 px-3 py-5 md:px-4 text-xs text-muted-foreground">
    <div class="flex flex-col items-center justify-between gap-2 sm:flex-row">
      <div class="flex items-center gap-1">
        <span>Powered by</span>
        <a
          href="https://github.com/tanpengsccd/CFSMX"
          target="_blank"
          rel="noopener noreferrer"
          :title="poweredTitle"
          class="font-semibold text-foreground transition-colors hover:text-emerald-600 dark:hover:text-emerald-400"
        >
          CFSMX
        </a>
      </div>

      <div class="flex flex-wrap items-center gap-2">
        <a
          v-if="themeOptions.icpNumber"
          :href="themeOptions.icpUrl"
          target="_blank"
          rel="noopener noreferrer"
          class="hover:text-foreground"
        >
          {{ themeOptions.icpNumber }}
        </a>
        <span v-if="themeOptions.icpNumber && themeOptions.policeNumber" class="opacity-40">·</span>
        <a
          v-if="themeOptions.policeNumber && themeOptions.policeUrl"
          :href="themeOptions.policeUrl"
          target="_blank"
          rel="noopener noreferrer"
          class="hover:text-foreground"
        >
          {{ themeOptions.policeNumber }}
        </a>
        <span v-else-if="themeOptions.policeNumber">{{ themeOptions.policeNumber }}</span>
        <span class="opacity-50" :title="`v${themeVersion} (${themeHash})`">Emerald Light</span>
      </div>
    </div>
  </footer>
</template>
