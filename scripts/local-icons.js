import { icons as tabler } from '@iconify-json/tabler'
import fs from 'node:fs'
import path from 'node:path'

// Collect literal icon names at build time. Keep admin-only SVGs out of
// visitor pages and use Iconify's offline renderer under a strict CSP.
const group = file => /(?:components\/admin\/|views\/AdminConsole\.vue)/.test(file) ? 'admin' : 'public'
const prefix = '\0emerald-icons:'

export function localIcons() {
  return {
    name: 'emerald-local-icons',
    enforce: 'pre',
    resolveId(id, importer) {
      if (id === '@iconify/vue' && importer) return prefix + group(importer)
    },
    load(id) {
      if (!id.startsWith(prefix)) return
      const icons = {}
      for (const file of fs.readdirSync('src/frontend', { recursive: true })) {
        if (!/\.(vue|js)$/.test(file) || prefix + group(file.replaceAll('\\', '/')) !== id) continue
        const source = path.resolve('src/frontend', file)
        this.addWatchFile(source)
        for (const [, name] of fs.readFileSync(source, 'utf8').matchAll(/tabler:([a-z0-9-]+)/g)) {
          if (!tabler.icons[name]) this.error(`Unknown Tabler icon in ${file}: ${name}`)
          icons[name] = tabler.icons[name]
        }
      }
      const { width, height, prefix: iconPrefix } = tabler
      return `import { Icon, addCollection } from '@iconify/vue/offline'
        addCollection(${JSON.stringify({ prefix: iconPrefix, width, height, icons })})
        export { Icon }`
    }
  }
}
