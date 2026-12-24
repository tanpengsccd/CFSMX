<script setup>
import { Icon } from '@iconify/vue'
import StitchCheckbox from './StitchCheckbox.vue'
import { computed, ref, useId, watch } from 'vue'
import { buildCloudflareTokenTemplateUrl } from '../../utils/adminApi.js'
import { allPermissions, consoleGroups } from './cloudflare.js'
import { currentLang, t } from './i18n.js'
const props = defineProps({
  target: { type: String, default: null },
  report: Object,
  requiredKeys: { type: Array, default: () => [] }
})
defineEmits(['open', 'close'])
const open = computed(() => props.target !== null)
const zh = computed(() => currentLang.value === 'zh')
const bodyId = useId()
const minimal = ref(false)
watch(
  () => props.target,
  () => (minimal.value = false)
)
const url = computed(() =>
  buildCloudflareTokenTemplateUrl({ features: minimal.value ? props.requiredKeys : undefined })
)
</script>
<template>
  <div data-setting-id="cf_wizard" @reveal-setting="$emit('open')" @keydown.esc="$emit('close')">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <a class="action" :href="url" target="_blank" rel="noopener noreferrer"
        >{{
          minimal
            ? zh
              ? '按需创建 Token'
              : 'Create scoped token'
            : zh
              ? '一键创建 CFSMX 最完整权限 Token (12项)'
              : 'Create full CFSMX token (12 permissions)'
        }}
        <Icon aria-hidden="true" icon="tabler:external-link" width="13" class="shrink-0" /></a
      >
      <button class="action" type="button" data-focus-anchor :aria-controls="bodyId" :aria-expanded="open" @click="$emit(open ? 'close' : 'open')">
        {{ t('customToken') }}
        <Icon aria-hidden="true" icon="tabler:chevron-down" width="15" class="cf-chevron" />
      </button>
    </div>
    <div :id="bodyId" class="cf-collapse-grid" :data-open="open" :inert="!open">
      <div class="cf-collapse-inner">
        <label class="flex items-center gap-2 py-3"
          ><StitchCheckbox v-model="minimal" />{{
            zh ? '仅按当前已选功能最小权限' : 'Only required permissions'
          }}
          ({{ requiredKeys.length }})</label
        >
        <p class="hint">{{ t('userTokenHint') }}</p>
        <table class="w-full table-fixed text-left text-xs wrap-anywhere">
          <tbody>
            <tr v-for="(row, k) in consoleGroups" :key="k" class="border-b border-border">
              <td v-for="cell in row" :key="cell" class="py-2 pr-1">{{ cell }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
    <p class="hint my-2">
      {{
        zh
          ? '当前所需权限 · 只读体检无法验证写入能力，+ 表示待核验或补权'
          : 'Required · Read probes cannot verify writes. + means check or upgrade.'
      }}
    </p>
    <div class="flex flex-wrap gap-1">
      <span
        v-for="k in requiredKeys"
        :key="k"
        :class="[report?.capabilities?.[k]?.status === 'ok' ? 'signal' : 'notice', 'inline-flex items-center gap-1']"
        ><Icon aria-hidden="true" :icon="report?.capabilities?.[k]?.status === 'ok' ? 'tabler:check' : 'tabler:plus'" width="13" class="shrink-0" />{{ allPermissions[k] }}</span
      >
    </div>
  </div>
</template>
