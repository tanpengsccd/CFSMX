import { createTranslator } from '../../utils/i18n.js'
import baseZh from '../../locales/zh.js'
import baseEn from '../../locales/en.js'
import settingsZh from './locales/zh.js'
import settingsEn from './locales/en.js'

// 后台按需加载设置文案，访客入口只引用公共词典。
export { currentLang } from '../../utils/i18n.js'
export const zh = { ...baseZh, ...settingsZh }
export const en = { ...baseEn, ...settingsEn }
export const t = createTranslator({ zh, en })
