// Validate the entire selection before translating composite keys into API IDs.
export function batchTargets(servers, keys, site) {
  const valid = new Map()
  for (const server of servers) {
    if (!server._adminHydrated || server.apiIndex !== site || !server.id) continue
    const key = `${site}:${server.id}`
    if (server._key !== key || valid.has(key)) return []
    valid.set(key, server)
  }
  if (new Set(keys).size !== keys.length || keys.some(key => !valid.has(key))) return []
  return keys.map(key => valid.get(key))
}

// 仅回滚排序字段，保留请求期间收到的实时样本。
export async function persistOrder(fleet, keys, save, current) {
  const previous = new Map(fleet.value.map(row => [row._key, row.sort_order]))
  const apply = rank => {
    fleet.value = fleet.value.map(row => rank.has(row._key) ? { ...row, sort_order: rank.get(row._key) } : row)
  }
  apply(new Map(keys.map((key, i) => [key, i])))
  try {
    const response = await save()
    if (!current()) return
    if (response.data?.success) return response.data
    apply(previous)
    return { success: false, error: response.error }
  } catch (error) {
    if (!current()) return
    apply(previous)
    return { success: false, error: error.message }
  }
}
