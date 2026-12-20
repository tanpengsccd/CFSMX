import '@fontsource-variable/geist'
import '@fontsource-variable/jetbrains-mono'
import { createApp } from 'vue'
import App from './App.vue'
import router from './router/index.js'
import { isChunkLoadError, tryAutoReloadForChunkError } from './utils/chunkRecovery.js'
import { initConfig } from './utils/config.js'
import { readPreference } from './utils/storage.js'
import { STORAGE } from './utils/constants.js'
import './styles/main.css'

// 保留旧内置版币种偏好与汇率缓存。
readPreference(STORAGE.FINANCE_CURRENCY)
readPreference(STORAGE.FINANCE_RATES)

if (typeof window !== 'undefined') {
  window.addEventListener('vite:preloadError', (event) => {
    if (tryAutoReloadForChunkError()) {
      event.preventDefault()
    }
  })
}

router.onError((error) => {
  if (isChunkLoadError(error)) {
    tryAutoReloadForChunkError()
  }
})

initConfig()

const app = createApp(App)
app.use(router)
app.mount('#app')
