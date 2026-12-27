import assert from 'node:assert/strict'
import test from 'node:test'
import { initialAutoRefresh } from '../src/services/monitorSettings.js'

test('explicit monitor settings survive startup, including an unchecked auto-refresh', () => {
  for (const source of ['mmdvm', 'hambox', 'bm', 'ysf', 'dstar', 'fmo']) {
    assert.equal(initialAutoRefresh(source, false), false)
    assert.equal(initialAutoRefresh(source, true), true)
    assert.equal(initialAutoRefresh(source, undefined), source !== 'fmo')
  }
})
