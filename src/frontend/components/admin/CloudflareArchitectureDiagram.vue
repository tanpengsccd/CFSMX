<script setup>
import { computed } from 'vue'
import { t } from './i18n.js'

const paths = computed(() => [
  [t('svOrigin'), 'Zone Edge WAF', 'Worker / DO / D1 · DDNS / Turnstile', t('svUpload')],
  [t('svVisitor'), t('svDomain'), t('svEdge'), t('svPublic')]
])
</script>

<template>
  <details open class="min-w-0 rounded-xl border border-border bg-card px-4 text-xs leading-5">
    <summary class="cursor-pointer py-3 text-sm font-semibold">{{ t('svDiagram') }}</summary>
    <div class="flows space-y-3 pb-4">
      <div v-for="(path, row) in paths" :key="row">
        <ol class="flow">
          <li v-for="(step, i) in path" :key="i" class="flex min-w-0 items-center">
            <svg
              v-if="i"
              aria-hidden="true"
              class="shrink-0 text-muted-foreground"
              width="24"
              height="18"
              viewBox="0 0 24 18"
            >
              <path d="M4 9h16m-5-5 5 5-5 5" fill="none" stroke="currentColor" stroke-width="1.5" />
            </svg>
            <span
              class="grid min-h-11 w-full place-items-center self-stretch rounded-lg bg-muted p-2 text-center font-medium wrap-anywhere"
              >{{ step }}</span
            >
          </li>
        </ol>
        <p v-if="row" class="mt-2 text-right font-semibold text-emerald-800 dark:text-emerald-200">
          0 Workers / 0 DO / 0 D1
        </p>
      </div>
      <div class="border-t border-border pt-3">
        <strong>{{ t('svQuota') }}</strong>
        <div class="mt-1 flex flex-wrap gap-x-5 gap-y-1 text-muted-foreground tabular-nums">
          <span>{{ t('svMonthly') }} <b class="text-foreground">3.6%</b> / 1,000,000</span>
          <span>{{ t('svStorage') }} <b class="text-foreground">&lt; 0.1%</b> / 10 GB</span>
          <span>{{ t('svDaily') }} <b class="text-foreground">0%</b> / {{ t('svLimit') }}</span>
        </div>
      </div>
    </div>
  </details>
</template>

<style scoped>
.flows {
  container-type: inline-size;
}
.flow {
  display: grid;
  grid-template-columns: 1fr 1fr 1.6fr 1fr;
}
@container (max-width: 540px) {
  .flow {
    grid-template-columns: 1fr;
  }
  .flow li {
    flex-direction: column;
  }
  .flow svg {
    transform: rotate(90deg);
  }
}
</style>
