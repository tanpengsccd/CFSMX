export const adminTabs = {
  servers: 'navServers',
  settings: 'navSettings',
  account: 'navAccount',
  apiMcp: 'navApiMcp',
  database: 'navDatabase',
  themeStore: 'navThemeStore'
}

export const settingsSections = {
  display: 'navSettingsDisplay',
  notifications: 'navSettingsNotifications',
  cloudflare: 'navSettingsCloudflare',

  ping: 'navSettingsPing'
}

export const adminIcons = {
  cloudflare: 'tabler:cloud', notifications: 'tabler:bell', display: 'tabler:palette', security: 'tabler:shield-lock',
  account: 'tabler:user-shield', ping: 'tabler:radar-2', servers: 'tabler:server-2', settings: 'tabler:settings',
  database: 'tabler:database', apiMcp: 'tabler:plug-connected', themeStore: 'tabler:palette'
}

export function legacySecurity(section, hash = '') {
  const [name, focus] = String(section || '').split('#')
  const [anchor, child] = hash.slice(1).split('#')
  if (anchor === 'security') return child || 'sec_report'
  return name === 'security' ? focus || anchor || 'sec_report' : ''
}
