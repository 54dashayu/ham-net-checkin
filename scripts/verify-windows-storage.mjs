// CI only. Use a dedicated test namespace in the disposable Windows runner.
import assert from 'node:assert/strict'
assert.equal(process.env.GITHUB_ACTIONS, 'true')
const targets = await (await fetch('http://127.0.0.1:9228/json/list')).json()
const target = targets.find(t => t.url.startsWith('http://127.0.0.1:37175/') && t.type === 'page')
assert.ok(target, 'Check-in WebView unavailable')
const socket = new WebSocket(target.webSocketDebuggerUrl)
const timeout = setTimeout(() => process.exit(1), 15000)
const seed = process.argv[2] === '1.4.3'
const expression = `(() => {
  if (!document.querySelector('.activity-band')) return false
  const fixtures = {
    'ham-net-checkin-records-v1:ota-ci': [{callsign:'VR2ABC',mode:'DMR'}],
    'ham-net-checkin-activity-config-v1:ota-ci': {controlCallsign:'BH1ABC'},
    'ham-net-checkin-profile-sync-v1:ota-ci': {enabled:true, testMarker:'mock'}
  }
  return Object.entries(fixtures).every(([key,value]) => {
    const expected = JSON.stringify(value)
    if (${seed}) localStorage.setItem(key,expected)
    return localStorage.getItem(key) === expected
  })
})()`
socket.onopen = () => socket.send(JSON.stringify({id:1,method:'Runtime.evaluate',params:{expression}}))
socket.onmessage = ({data}) => {
  const msg = JSON.parse(data)
  if (msg.id !== 1) return
  assert.equal(msg.result?.result?.value,true)
  console.log(seed ? 'Test storage seeded' : 'Test storage preserved')
  clearTimeout(timeout)
  socket.close()
}
