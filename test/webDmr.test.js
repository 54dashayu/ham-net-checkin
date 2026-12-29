import test from 'node:test'
import assert from 'node:assert/strict'
import { webDirectory } from '../src/services/dmrDirectory.js'

test('web DMR queries only missing IDs, keeps matches offline and expires negative results', async t => {
  let value, result, time = 1, calls = 0
  const old = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  Object.defineProperty(globalThis, 'localStorage', {configurable:true,value:{
    getItem:()=>value, setItem:(key,data)=>{assert.equal(key,'ham-dmr-cache-v1');value=data}
  }})
  t.after(()=>old ? Object.defineProperty(globalThis,'localStorage',old) : delete globalThis.localStorage)
  const query = async (url, options) => {
    calls++
    assert.equal(url, '/checkin/api/dmr-lookup')
    assert.equal(options.credentials, 'omit')
    assert.deepEqual(JSON.parse(options.body),calls===1?['4601234','4541234','9999999']:['9999999'])
    return {ok:true,json:async()=>({matches:{4601234:'BH1ABC',4541234:'VR2ABC'}})}
  }
  const client = webDirectory(r=>{result=r},query,()=>time)
  await client.lookup(['4601234','4541234','9999999'])
  assert.deepEqual(result.matches,{'4601234':'BH1ABC','4541234':'VR2ABC'})
  await client.lookup(['4601234','9999999'])
  assert.equal(calls,1)
  time+=301000
  await client.lookup(['4601234','9999999'])
  assert.equal(calls,2)
  assert.equal(result.status,'ready')
  time+=86400000
  const offline=webDirectory(r=>{result=r},async()=>{throw Error('offline')},()=>time)
  await offline.lookup(['4541234'])
  offline.stop()
  assert.deepEqual(result.matches,{'4541234':'VR2ABC'})
  assert.equal(result.status,'cached')
})

test('late web results do not replace a newer list', async () => {
  const pending=[]
  let result
  const client=webDirectory(r=>{result=r},()=>new Promise(resolve=>pending.push(resolve)))
  const first=client.lookup(['4600001'])
  const last=client.lookup(['4540002'])
  pending[1]({ok:true,json:async()=>({matches:{4540002:'VR2ABC'}})})
  await last
  pending[0]({ok:true,json:async()=>({matches:{4600001:'BH1ABC'}})})
  await first
  assert.deepEqual(result.matches,{4540002:'VR2ABC'})
})
