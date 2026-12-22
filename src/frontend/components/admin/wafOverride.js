export function parseOverride(text) {
  try {
    const rules = JSON.parse(text)
    if (!Array.isArray(rules) || !rules.length || rules.length > 5) return
    const refs = new Set()
    for (const r of rules) {
      if (typeof r.ref !== 'string' || !/^[a-z0-9_-]{1,128}$/i.test(r.ref) || refs.has(r.ref)) return
      refs.add(r.ref)
      if (r.enabled !== undefined && typeof r.enabled !== 'boolean') return
      if (!['block', 'managed_challenge', 'js_challenge', 'challenge', 'skip', 'log'].includes(r.action)) return
      for (const [k, max] of [
        ['description', 500],
        ['expression', 4096]
      ]) {
        const v = r[k]
        if (typeof v !== 'string' || !v.trim() || v.length > max || /[\x00-\x1f\x7f-\x9f\u2028\u2029]/.test(v)) return
      }
    }
    return rules
  } catch {
    return undefined
  }
}
