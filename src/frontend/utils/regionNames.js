// Common region codes -> [lng, lat] & localized display names for search + optional 2D world map
export const REGION_COORDS = Object.freeze({
  CN: [104.19, 35.86],
  HK: [114.17, 22.32],
  TW: [121.56, 25.03],
  MO: [113.54, 22.19],
  JP: [139.69, 35.69],
  KR: [126.98, 37.57],
  SG: [103.82, 1.35],
  MY: [101.69, 3.14],
  TH: [100.5, 13.76],
  VN: [105.85, 21.03],
  ID: [106.85, -6.21],
  PH: [120.98, 14.6],
  IN: [77.21, 28.61],
  AU: [151.21, -33.87],
  NZ: [174.76, -36.85],
  US: [-98.58, 39.83],
  CA: [-106.35, 56.13],
  MX: [-99.13, 19.43],
  BR: [-47.93, -15.79],
  AR: [-58.38, -34.6],
  CL: [-70.65, -33.45],
  GB: [-0.13, 51.51],
  UK: [-0.13, 51.51],
  DE: [10.45, 51.17],
  FR: [2.35, 48.86],
  NL: [4.9, 52.37],
  CH: [8.23, 46.82],
  SE: [18.07, 59.33],
  NO: [10.75, 59.91],
  FI: [24.94, 60.17],
  PL: [21.01, 52.23],
  IT: [12.5, 41.9],
  ES: [-3.7, 40.42],
  AT: [16.37, 48.21],
  CZ: [14.44, 50.08],
  IE: [-6.26, 53.35],
  LU: [6.13, 49.61],
  RU: [37.62, 55.76],
  UA: [30.52, 50.45],
  TR: [28.98, 41.01],
  AE: [55.27, 25.2],
  IL: [34.78, 32.09],
  ZA: [28.05, -26.2]
})

const REGION_ZH_NAMES = Object.freeze({
  CN: '中国大陆',
  HK: '中国香港',
  TW: '中国台湾',
  MO: '中国澳门',
  JP: '日本',
  KR: '韩国',
  SG: '新加坡',
  MY: '马来西亚',
  TH: '泰国',
  VN: '越南',
  ID: '印度尼西亚',
  PH: '菲律宾',
  IN: '印度',
  AU: '澳大利亚',
  NZ: '新西兰',
  US: '美国',
  CA: '加拿大',
  MX: '墨西哥',
  BR: '巴西',
  GB: '英国',
  UK: '英国',
  DE: '德国',
  FR: '法国',
  NL: '荷兰',
  CH: '瑞士',
  SE: '瑞典',
  NO: '挪威',
  FI: '芬兰',
  PL: '波兰',
  IT: '意大利',
  ES: '西班牙',
  AT: '奥地利',
  IE: '爱尔兰',
  LU: '卢森堡',
  RU: '俄罗斯',
  TR: '土耳其',
  AE: '阿联酋',
  ZA: '南非'
})

export function getRegionDisplayName(code, lang = 'zh') {
  const upper = String(code || '').trim().toUpperCase()
  if (!upper) return ''
  if (String(lang || '').startsWith('zh') && REGION_ZH_NAMES[upper]) {
    return REGION_ZH_NAMES[upper]
  }
  try {
    if (typeof Intl !== 'undefined' && typeof Intl.DisplayNames === 'function') {
      const display = new Intl.DisplayNames([String(lang || '').startsWith('zh') ? 'zh-CN' : 'en'], { type: 'region' })
      return display.of(upper === 'UK' ? 'GB' : upper) || upper
    }
  } catch {
    // ignore
  }
  return upper
}

export function getRegionCoord(code) {
  const upper = String(code || '').trim().toUpperCase()
  return REGION_COORDS[upper] || null
}
