export const DEFAULT_SITE_TITLE = 'CFSMX'
export const FRONTEND_WS_TIMEOUT_MINUTES_MAX = 1440

export const ALLOWED_HISTORY_HOURS = Object.freeze([0.167, 0.5, 1, 6, 12, 24, 48, 96, 168])
export const DEFAULT_HISTORY_HOURS = 0.167

export const TIME = Object.freeze({
  ONLINE_THRESHOLD_MS: 5 * 60 * 1000,
  RECONNECT_INITIAL_DELAY_MS: 1000,
  RECONNECT_MAX_DELAY_MS: 30000,
  RECONNECT_STABLE_MS: 30000,
  MAX_RECONNECT_ATTEMPTS: 10
})

export const LATENCY_WINDOW = Object.freeze({
  POINTS: 20,
  HOURS: 2
})

export const LATENCY_TIMEFRAMES = Object.freeze(['now', '30m', '1h', '2h'])

export const PING = Object.freeze({
  EXCELLENT_THRESHOLD: 50,
  GOOD_THRESHOLD: 100,
  MODERATE_THRESHOLD: 160,
  WARNING_THRESHOLD: 160,
  CRITICAL_THRESHOLD: 240
})

export const STORAGE = Object.freeze({
  THEME_PREFERENCE: 'theme_preference',
  LANGUAGE_PREFERENCE: 'language_preference',
  JWT_TOKEN: 'jwt_token',
  TURNSTILE_TOKEN: 'turnstile_token',
  TURNSTILE_VERIFIED: 'turnstile_verified',
  FINANCE_CURRENCY: 'cfsmx_finance_currency_v1',
  FINANCE_RATES: 'cfsmx_finance_exchange_rates_cny_v1',
  VIEW_PREFIX: 'cfsmx:view:v2',
  CLIENT_VIEW_MODE: 'cfsmx_emerald_light_view_mode',
  CLIENT_DETAIL_MODE: 'cfsmx_emerald_light_detail_mode',
  CLIENT_ROW_DENSITY: 'cfsmx_emerald_light_row_density',
  CLIENT_PINNED_COLS: 'cfsmx_emerald_light_pinned_cols',
  CLIENT_HIDDEN_COLS: 'cfsmx_emerald_light_hidden_cols',
  CLIENT_COL_WIDTHS: 'cfsmx_emerald_light_col_widths',
  CLIENT_LATENCY_WINDOW: 'cfsmx_emerald_light_latency_window',
  CLIENT_EDIT_OPEN_MODE: 'cfsmx_emerald_light_edit_open_mode',
  CLIENT_SORT_KEY: 'cfsmx_emerald_light_sort_key',
  CLIENT_SORT_DIR: 'cfsmx_emerald_light_sort_dir',
  CLIENT_OFFLINE_LAST: 'cfsmx_emerald_light_offline_last',
  CLIENT_GROUP: 'cfsmx_emerald_light_group',
  CLIENT_PERF_SETTINGS: 'cfsmx_emerald_light_perf_v1',
  ADMIN_SIDEBAR_EXPANDED: 'cfsmx_emerald_light_sidebar_expanded',
  ADMIN_API_INDEX: 'cfsmx_emerald_light_admin_api_index'
})
