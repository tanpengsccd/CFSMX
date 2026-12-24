import { staticMode, staticRedirect } from '../utils/staticMode.js'
import { loadSiteConfigsOnce } from '../utils/api.js'
import { createRouter, createWebHashHistory } from 'vue-router'
import { alignAdminHashPosition, normalizeAdminEntryUrl } from '../utils/adminEntryUrl.js'

if (!staticMode) normalizeAdminEntryUrl()

const routes = [
  {
    path: '/',
    name: 'dashboard',
    component: () => import('../views/Dashboard.vue')
  },
  {
    path: '/server/:id',
    name: 'server-detail',
    component: () => import('../views/ServerDetail.vue')
  },
  {
    path: '/admin',
    name: 'admin',
    component: () => import('../views/AdminConsole.vue')
  },
  {
    path: '/:pathMatch(.*)*',
    redirect: '/'
  }
]

const history = createWebHashHistory()
// 必须在 hash history 自身的 popstate 处理之后同步位置。
if (!staticMode) window.addEventListener('popstate', event => alignAdminHashPosition(history, event))
export const router = createRouter({ history, routes })

// beforeEach 先于路由组件解析，复用启动时正在请求的公开配置。
router.beforeEach(async to => {
  if (staticRedirect(to.path)) return { path: "/", replace: true }
  if (!/^\/(admin|login)(?:\/|$)/i.test(to.path)) return
  const configs = await loadSiteConfigsOnce()
  if (configs.some(site => site.data?.visitor_only === true)) return { path: '/', replace: true }
})

export default router
