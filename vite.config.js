import { defineConfig } from 'vite'
import { execFileSync } from 'node:child_process'
import tailwindcss from '@tailwindcss/vite'
import { localIcons } from './scripts/local-icons.js'
import vue from '@vitejs/plugin-vue'
import mkcert from 'vite-plugin-mkcert'
import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import { parseCspOrigins, buildBackgroundStyle, injectTitle, injectApiBase, stripCspMeta } from './src/utils/csp.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const devProxyTarget = process.env.VITE_DEV_PROXY_TARGET || 'https://localhost:8787'

const createWorkerProxy = () => ({
  target: devProxyTarget,
  changeOrigin: true,
  secure: false,
  ws: true
})

function loadEnvFile() {
  const envPath = path.resolve(__dirname, '.env')
  const env = {}
  if (!fs.existsSync(envPath)) return env
  const content = fs.readFileSync(envPath, 'utf8')
  for (const line of content.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const eqIndex = trimmed.indexOf('=')
    if (eqIndex === -1) continue
    const key = trimmed.slice(0, eqIndex).trim()
    let value = trimmed.slice(eqIndex + 1).trim()
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1)
    }
    env[key] = value
  }
  return env
}

// Keep built-in dashboard resources under the Edge /static/ allowlist while
// retaining their original public URLs for existing installations.
function edgeAssets() {
  const assets = ['files', 'favicon.png', 'uninstall.sh', 'uninstall.ps1']
  return {
    name: 'edge-assets',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (assets.includes(req.url.split(/[/?]/)[2]) && req.url.startsWith('/static/')) {
          req.url = req.url.slice('/static'.length)
        }
        next()
      })
    },
    writeBundle({ dir }) {
      for (const name of assets) {
        fs.cpSync(path.join(__dirname, 'public', name), path.join(dir, 'static', name), { recursive: true })
      }
    }
  }
}

function envPlugin() {
  const env = { ...loadEnvFile(), ...process.env }
  const apiBaseRaw = env.API_BASE || ''
  const cspApiRaw = env.CSP_API || ''
  const backgroundImage = env.BACKGROUND_IMAGE || ''
  const mobileBackgroundImage = env.BACKGROUND_IMAGE_MOBILE || ''
  const title = env.TITLE || ''

  // API_BASE 与 CSP_API 合并，写入运行时 apiBase meta。
  const rawApiDomains = [
    ...parseCspOrigins(apiBaseRaw),
    ...parseCspOrigins(cspApiRaw)
  ]

  return {
    name: 'env-inject',
    transformIndexHtml(html) {
      html = stripCspMeta(html)
      html = injectTitle(html, title)
      html = injectApiBase(html, rawApiDomains)
      if (backgroundImage || mobileBackgroundImage) {
        const bgStyle = buildBackgroundStyle(backgroundImage, mobileBackgroundImage)
        html = html.replace('</head>', `${bgStyle}\n</head>`)
      }
      return html
    }
  }
}

export default defineConfig({
  plugins: [localIcons(), vue(), tailwindcss(), process.env.NODE_TEST_CONTEXT ? null : mkcert(), envPlugin(), edgeAssets()],
  define: {
    __THEME_VERSION__: JSON.stringify(JSON.parse(fs.readFileSync('package.json', 'utf8')).version),
    __THEME_GIT_HASH__: JSON.stringify(fs.existsSync('.git') ? execFileSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim() : 'dev')
  },
  base: process.env.VITE_BASE || '/',
  resolve: {
    alias: {
      '@': path.resolve(__dirname, 'src/frontend')
    }
  },
  build: {
    // 动态分包会反向引用已执行的入口。避免 WebKit 再为该入口插入 modulepreload。
    modulePreload: {
      resolveDependencies: (_file, deps, { hostType }) => hostType === 'js'
        ? deps.filter(dep => !/^static\/index-[^/]+\.js$/.test(dep))
        : deps
    },
    manifest: true,
    outDir: 'dist',
    assetsDir: 'static',
    emptyOutDir: true,
    sourcemap: false,
    assetsInlineLimit: filePath => /\.woff2?$/i.test(filePath) ? false : undefined,
    chunkSizeWarningLimit: 750,
    rollupOptions: {
      output: {
        manualChunks: {
          'vue-vendor': ['vue', 'vue-router'],
          echarts: ['echarts', 'vue-echarts']
        },
        entryFileNames: 'static/[name]-[hash].js',
        chunkFileNames: 'static/[name]-[hash].js',
        assetFileNames: 'static/[name]-[hash].[ext]'
      }
    }
  },
  server: {
    https: !process.env.NODE_TEST_CONTEXT,
    port: 5173,
    proxy: {
      '/api': createWorkerProxy(),
      '/admin/api': createWorkerProxy(),
      '/theme': createWorkerProxy(),
      '/update': createWorkerProxy(),
      '/updateDatabase': createWorkerProxy(),
      '/clearHistory': createWorkerProxy(),
      '/__do': createWorkerProxy()
    }
  }
})
