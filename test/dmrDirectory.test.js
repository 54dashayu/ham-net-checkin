import { test } from 'node:test'
import assert from 'node:assert/strict'
import { localDirectory, monitorIds, resolveDmrCandidate } from '../src/services/dmrDirectory.js'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import { canonicalizeMonitoredCallsign } from '../src/services/callsign.js'

test('late directory results resolve queued IDs without changing original events or real calls', () => {
  const queue = [{ callsign: '4601234', displayCallsign: 'P.4601234', mode: 'Passport' },
    { callsign: '4541234', mode: 'DMR' }, { callsign: 'BH1JSS', sourceId: 4601234 }, { callsign: '91' }]
  const profiles = new Map([['VR2ABC', { qth: '香港' }]])
  const matches = { 4601234: 'BH1ABC', 4541234: 'VR2ABC' }
  assert.deepEqual(monitorIds([...queue, ...queue]), ['4541234', '4601234'])
  assert.equal(resolveDmrCandidate(queue[0], {}, profiles), queue[0])
  const results = queue.map(row => resolveDmrCandidate(row, matches, profiles))
  assert.equal(results[0].displayCallsign, 'P.BH1ABC')
  assert.equal(results[0].callsign, 'BH1ABC')
  assert.equal(results[0].mode, 'Passport')
  assert.equal(results[0].dmrId, queue[0].callsign)
  assert.equal(results[1].qth, '香港')
  assert.equal(results[1].callsign, 'VR2ABC')
  assert.equal(results[2], queue[2])
  assert.equal(results[3], queue[3])
})

test('older local responses cannot overwrite newer monitor data', async () => {
  const pending = [], results = []
  const client = localDirectory(value => results.push(value), (path, options) => {
    assert.equal(path, '/api/dmr-local')
    return new Promise(resolve => pending.push(() => resolve({ ok:true, json: async () => JSON.parse(options.body) })))
  })
  const a = client.lookup(['4601234'])
  const b = client.lookup(['4541234'])
  pending[1]()
  await b
  pending[0]()
  await a
  assert.deepEqual(results, [['4541234']])
  client.stop()
})

test('MMDVM reads an ID-only source column, prefers real calls and ignores destination ID', () => {
  const source = readFileSync(new URL('../src/services/mmdvmClient.js', import.meta.url), 'utf8')
  const parse = vm.runInNewContext(source.slice(source.indexOf('const textOf'), source.indexOf('export function buildMmdvm')) +
    source.slice(source.indexOf('function valueAt'), source.indexOf('export function parseMmdvmLastHeard')) +
    '\nparseLastHeardRows', { canonicalizeMonitoredCallsign })
  function rows(headers, values) {
    const cells = values => values.map(textContent => ({ textContent }))
    const table = { querySelectorAll: () => [{ querySelectorAll: () => cells(headers) }, { cells: cells(values) }] }
    return parse({ querySelectorAll: () => [table] })
  }
  assert.equal(rows(['Callsign','Target'], ['DMR ID: 4541234','91'])[0].callsign, '4541234')
  assert.equal(rows(['DMR ID','Target'], ['4601234','91'])[0].callsign, '4601234')
  assert.equal(rows(['Callsign','Source ID'], ['-','4541234'])[0].callsign, '4541234')
  assert.equal(rows(['Callsign','Source ID'], ['BH1JSS','4601234'])[0].callsign, 'BH1JSS')
  assert.equal(rows(['Mode','Destination ID'], ['DMR','4601234']).length, 0)
})
