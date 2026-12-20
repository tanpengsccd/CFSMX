<script setup>
// Icon-only controls must stay legible even before the remote icon set loads.
defineProps({
  name: { type: String, required: true },
  size: { type: Number, default: 16 }
})

const paths = {
  light: 'M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5M17 12a5 5 0 1 1-10 0a5 5 0 1 1 10 0',
  dark: 'M21 14A9 9 0 0 1 10 3a9 9 0 1 0 11 11Z',
  auto: 'M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18M12 3v18',
  settings: 'M10 2h4l.5 2.5 2.6 1.5 2.4-.8 2 3.5-2 1.7v3.2l2 1.7-2 3.5-2.4-.8-2.6 1.5L14 22h-4l-.5-2.5L6.9 18l-2.4.8-2-3.5 2-1.7v-3.2l-2-1.7 2-3.5 2.4.8 2.6-1.5Z M15 12a3 3 0 1 0-6 0a3 3 0 1 0 6 0',
  more: 'M5 12h.1m6.9 0h.1m6.9 0h.1',
  menu: 'M4 6h16M4 12h16M4 18h16',
  close: 'M6 6l12 12M6 18 18 6',
  bolt: 'M14 2 4 14h7l-1 8 10-12h-7Z',
  options: 'M3 7h5m4 0h9M3 17h9m4 0h5M8 5h4v4H8ZM12 15h4v4h-4Z',
  ascending: 'M6 20V4m-4 4 4-4 4 4M13 6h2m-2 6h5m-5 6h8',
  descending: 'M6 4v16m-4-4 4 4 4-4M13 6h8m-8 6h5m-5 6h2',
  bottom: 'M12 3v13m-5-5 5 5 5-5M4 21h16'
}
</script>

<template>
  <svg :width="size" :height="size" viewBox="0 0 24 24" aria-hidden="true" class="shrink-0"
    fill="none" stroke="currentColor" :stroke-width="name === 'more' ? 3.5 : 2" stroke-linecap="round" stroke-linejoin="round">
    <path :d="paths[name]" />
  </svg>
</template>
