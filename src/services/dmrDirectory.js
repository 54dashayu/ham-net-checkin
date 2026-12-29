const numericId = /^\d{5,8}$/

export function monitorIds(rows) {
  return [...new Set(rows.map(row => row.dmrId || row.callsign).filter(id => numericId.test(id)))].sort()
}

export function resolveDmrCandidate(row, matches, profiles) {
  const id = row.dmrId || row.callsign
  if (!numericId.test(id)) return row
  const call = matches[id]
  if (!call) return row
  const profile = profiles.get(call)
  return {
    ...row,
    dmrId: id,
    callsign: call,
    displayCallsign: (row.displayCallsign || id).replace(id, call),
    qth: row.qth || profile?.qth || '',
    device: row.device || profile?.device || '',
    power: row.power || profile?.power || ''
  }
}

// Poll only during startup. Later lookups are triggered by changes to the visible IDs.
export function localDirectory(onResult, request = fetch) {
  let generation = 0
  let timer
  function stop() {
    clearTimeout(timer)
    generation++
  }
  async function lookup(ids) {
    stop()
    const current = generation
    try {
      const response = await request('/api/dmr-local', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(ids), signal: AbortSignal.timeout(5000)
      })
      if (!response.ok) throw Error('DMR lookup failed')
      const result = await response.json()
      if (current !== generation) return
      onResult(result)
      if (['loading', 'checking'].includes(result.status)) timer = setTimeout(() => lookup(ids), 1500)
    } catch {
      if (current === generation) onResult({ status: 'unavailable' })
    }
  }
  return { lookup, stop }
}

// Keep the web cache separate from activity records and profile authorizations.
export function webDirectory(onResult, request = fetch, now = Date.now) {
  const key = 'ham-dmr-cache-v1'
  const cache = new Map()
  const valid = call => typeof call === 'string' && /^[A-Z0-9]{3,12}$/.test(call) && /[A-Z]/.test(call) && /\d/.test(call)
  try {
    for (const [id, call, at] of JSON.parse(localStorage.getItem(key) || '[]').slice(-500)) {
      if (numericId.test(id) && valid(call) && Number.isFinite(at)) cache.set(id, { call, at })
    }
  } catch { /* Storage may be unavailable. */ }
  let generation = 0
  let controller
  let retry
  function stop() {
    generation++
    clearTimeout(retry)
    controller?.abort()
  }
  async function lookup(ids, canRetry = true) {
    stop()
    const current = generation
    const publish = status => {
      const matches = {}
      for (const id of ids) if (cache.get(id)?.call) matches[id] = cache.get(id).call
      onResult({ matches, status, count: [...cache.values()].filter(item => item.call).length })
    }
    const missing = ids.filter(id => {
      const entry = cache.get(id)
      return !entry || now() < entry.at || now() - entry.at > (entry.call ? 86400000 : 300000)
    })
    if (!missing.length) return publish('ready')
    publish('checking')
    controller = new AbortController()
    const active = controller
    const timer = setTimeout(() => active.abort(), 6000)
    try {
      const response = await request('/checkin/api/dmr-lookup', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(missing), signal: active.signal, credentials: 'omit'
      })
      if (!response.ok) throw Error('DMR unavailable')
      const result = await response.json()
      if (current !== generation) return
      if (!result.matches || typeof result.matches !== 'object') throw Error('Invalid response')
      for (const id of missing) {
        const call = result.matches[id]
        if (call !== undefined && !valid(call)) continue
        cache.delete(id)
        cache.set(id, { call, at: now() })
      }
      while (cache.size > 500) cache.delete(cache.keys().next().value)
      const rows = [...cache].filter(([, entry]) => entry.call).map(([id, entry]) => [id, entry.call, entry.at])
      try { localStorage.setItem(key, JSON.stringify(rows)) } catch { return publish('memory') }
      publish(result.stale ? 'cached' : 'ready')
    } catch {
      if (current !== generation) return
      publish(cache.size ? 'cached' : 'unavailable')
      if (canRetry) retry = setTimeout(() => lookup(ids, false), 30000)
    } finally { clearTimeout(timer) }
  }
  return { lookup, stop }
}
