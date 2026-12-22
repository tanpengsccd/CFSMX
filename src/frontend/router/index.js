import { staticMode, staticRedirect } from '../utils/staticMode.js'
import { loadSiteConfigsOnce } from '../utils/api.js'
import { createRouter, createWebHashHistory } from 'vue-router'
import { normalizeAdminEntryUrl } from '../utils/adminEntryUrl.js'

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

export const router = createRouter({
  history: createWebHashHistory(),
  routes
})

// beforeEach 先于路由组件解析，复用启动时正在请求的公开配置。
router.beforeEach(async to => {
  if (staticRedirect(to.path)) return { path: "/", replace: true }
  if (!/^\/(admin|login)(?:\/|$)/i.test(to.path)) return
  const configs = await loadSiteConfigsOnce()
  if (configs.some(site => site.data?.visitor_only === true)) return { path: '/', replace: true }
})

export default router
