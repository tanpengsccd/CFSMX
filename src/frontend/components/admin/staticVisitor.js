import { STATIC_VISITOR_DEFAULTS } from '../../../shared/staticVisitor.js'
import { maskSecretPreview } from '../../../shared/secretMask.js'

export function visitorSettings(settings) {
  const fields = Object.keys(STATIC_VISITOR_DEFAULTS).filter(
    (key) => key !== 'static_visitor_last_config_hash'
  )
  const values = Object.fromEntries(
    fields.map((key) => [key, String(settings[key] ?? STATIC_VISITOR_DEFAULTS[key])])
  )
  values.static_visitor_put_token = maskSecretPreview(values.static_visitor_put_token)
  return values
}

export const activationLink = (id) =>
  'https://dash.cloudflare.com/' + (/^[a-f0-9]{32}$/i.test(id) ? id : '?to=/:account') + '/r2/overview'

export async function syncAssets(call, force, progress) {
  let offset = 0
  let buildHash
  for (;;) {
    const batch = await call('sync_assets', { offset, force, buildHash })
    if (buildHash && buildHash !== batch.buildHash) throw new Error('build_changed')
    if (
      !batch.buildHash ||
      typeof batch.done !== 'boolean' ||
      !Number.isInteger(batch.total) ||
      !Number.isInteger(batch.nextOffset) ||
      batch.nextOffset < offset ||
      batch.done !== (batch.nextOffset === batch.total) ||
      batch.nextOffset > batch.total ||
      (!batch.done && batch.nextOffset <= offset)
    )
      throw new Error('invalid_cursor')
    progress(batch)
    if (batch.done) return
    offset = batch.nextOffset
    buildHash = batch.buildHash
  }
}

const errors = {
  svActivate: 'r2_not_enabled',
  svCredentials: 'missing_credentials token_missing_r2_permission permission_denied zone_unavailable',
  svBinding: 'bucket_not_found domain_disabled rollback_required',
  svConflict: 'route_conflict dns_conflict changed partial_response invalid_response',
  svPolicy:
    'no_visitor_hosts visitor_host_self_lockout visitor_host_conflict visitor_host_requires_public static_requires_public_mode static_mode_active',
  svInvalid: 'invalid_bucket invalid_put_url invalid_put_header invalid_option http_put_required r2_required',
  svBuild: 'invalid_cursor build_changed asset_missing asset_hash_mismatch',
  svReceiver: 'put_unauthorized health_mismatch invalid_object',
  svFailure: 'rate_limited network_error upstream_error snapshot_failed static_action_failed'
}
export function staticError(code) {
  if (String(code).startsWith('invalid_static_')) return 'svInvalid'
  return Object.keys(errors).find((key) => errors[key].split(' ').includes(code))
}
