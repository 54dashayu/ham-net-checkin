import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import { canonicalizeMonitoredCallsign, inferMonitoredMode } from '../src/services/callsign.js'
import { resolveStationLocation } from '../src/services/stationLocation.js'

// Exercise the actual Vue candidate adapters with their unrelated dependencies isolated.
const source = readFileSync(new URL('../src/App.vue', import.meta.url), 'utf8')
function adapter(name, dependencies = {}) {
  const start = source.indexOf(`const ${name} = `)
  assert.ok(start >= 0)
  const end = source.indexOf('\nconst ', start + 1)
  const context = {
    canonicalizeMonitoredCallsign, inferMonitoredMode,
    extractCallsignFromText: canonicalizeMonitoredCallsign,
    profileByCallsign: { value: new Map() },
    firstValue: (...values) => values.find(value => value !== undefined && value !== null && value !== '') || '',
    toHalfWidth: value => String(value),
    formatTimestamp: value => String(value), parseMmdvmTime: value => value,
    isMaidenheadGrid: () => false, extractDeviceFromComment: () => '',
    localizeBmQth: value => value, normalizeMmdvmTimeslot: () => '',
    fmoConfig: { bmTalkgroup: '91' },
    ...dependencies
  }
  return vm.runInNewContext(`${source.slice(start, end)}\n${name}`, context)
}

test('numeric identities reach FMO, MMDVM and HAMBOX candidate lists', () => {
  for (const [name, payload] of [
    ['normalizeFmoQso', { toCallsign: '4601234', mode: 'DMR' }],
    ['normalizeMmdvmQso', { callsign: '4601234', mode: 'DMR' }],
    ['normalizeHamboxQso', { from: '4601234', mode: 'DMR' }]
  ]) {
    const candidate = adapter(name)(payload, 0)
    assert.equal(candidate.callsign, '4601234', name)
    assert.equal(candidate.mode, 'DMR', name)
    assert.equal(candidate.raw, payload)
  }
  assert.equal(adapter('normalizeFmoQso')({ toCallsign: 'P.4601234' }).displayCallsign, 'P.4601234')
})

test('BM retains ID-only stations and still prefers a supplied callsign', () => {
  const normalize = adapter('normalizeBmQso')
  assert.equal(normalize({ SourceID: 4601234 }, 0).callsign, '4601234')
  assert.equal(normalize({ sourceId: 4601234 }, 0).sourceId, 4601234)
  assert.equal(normalize({ SourceCall: 'BH1JSS', SourceID: 4601234 }, 0).callsign, 'BH1JSS')
})

test('an unresolved numeric ID never triggers a callsign APRS lookup', async () => {
  const result = await resolveStationLocation({ callsign: '123456', raw: {} }, {
    isGrid: () => false,
    gridAddress: () => { throw Error('Unexpected grid lookup') },
    fetcher: () => { throw Error('Numeric ID sent as an APRS callsign') }
  })
  assert.equal(result, null)
})

test('numeric FMO live events retain start and stop history for display', () => {
  const history = { value: [] }, live = { value: '' }
  let rebuilds = 0
  const handle = adapter('handleFmoEvent', {
    currentRelayName: { value: '' }, fmoSpeakingHistory: history,
    currentLiveCallsign: live, fmoStatus: { value: '' },
    rebuildFmoCandidatesFromDashboardModel: () => { rebuilds++ },
    i18nText: text => text, isSameCoreCallsign: () => false,
    activityConfig: { controlCallsign: 'BH1JSS' }, controlTxInfo: { value: null }
  })
  handle({ type: 'qso', subType: 'callsign', data: { callsign: '4601234', event: 'start' } })
  assert.equal(live.value, '4601234')
  assert.equal(history.value[0].callsign, '4601234')
  assert.equal(history.value[0].displayCallsign, '4601234')
  handle({ type: 'qso', subType: 'callsign', data: { callsign: '4601234', event: 'stop' } })
  assert.equal(live.value, '')
  assert.ok(history.value[0].endTime)
  assert.equal(rebuilds, 2)
})
