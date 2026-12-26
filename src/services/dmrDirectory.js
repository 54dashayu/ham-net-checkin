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
