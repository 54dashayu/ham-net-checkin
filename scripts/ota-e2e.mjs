// Read the disposable runner's WebView2 profile only when the app is closed.
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { randomUUID } from 'node:crypto'
import { readFileSync,writeFileSync } from 'node:fs'
import {join} from 'node:path'
assert.equal(process.env.GITHUB_ACTIONS,'true')
const before=process.argv[2]==='before'
const profile=join(process.env.LOCALAPPDATA,'net.bh1jss.ham-checkin.webview','EBWebView')
const ctx=await chromium.launchPersistentContext(profile,{channel:'msedge',headless:true})
const page=await ctx.newPage()
await page.route('**/*',route=>route.fulfill({contentType:'text/html',body:'<title>Storage check</title>'}))
await page.goto('http://127.0.0.1:37175/')
if(before){
  const fixture={
    'ham-net-checkin-current-activity-id':'ota-ci',
    'ham-net-checkin-records-v1:ota-ci':[{id:'ci',callsign:'VR2ABC',serial:1,time:'2026-12-01 12:00:00',mode:'DMR',qth:'HK'}],
    'ham-net-checkin-activity-config-v1:ota-ci':{name:'OTA regression',controlCallsign:'BH1ABC',controlQth:'BJ'},
    'ham-net-checkin-fmo-config-v1':{source:'mmdvm',mmdvmHost:'192.0.2.44',autoRefresh:false},
    'ham-net-checkin-profile-sync-v1':{enabled:true,registrationCallsign:'BH1ABC',profileKey:randomUUID(),verificationCode:'test-only'}
  }
  await page.evaluate(data=>{for(const [k,v] of Object.entries(data))localStorage.setItem(k,typeof v==='string'?v:JSON.stringify(v))},fixture)
  writeFileSync('fixture.tmp',JSON.stringify(fixture))
}else if(process.argv[2]==='refresh'){
  const cfg=await page.evaluate(()=>JSON.parse(localStorage.getItem('ham-net-checkin-fmo-config-v1')))
  assert.equal(cfg.source,'mmdvm')
  assert.equal(cfg.autoRefresh,false)
  console.log('Auto-refresh disabled after native restart')
}else{
  const stored=await page.evaluate(()=>Object.fromEntries(Object.entries(localStorage)))
  const fixture=JSON.parse(readFileSync('fixture.tmp','utf8'))
  const baseline=process.argv[2]==='baseline'
  const backup=baseline||process.env.HAM_OVERLAY_TEST?null:JSON.parse(stored['ham-before-update-backup'])
  const snapshot={}
  if (baseline) {
    const cfg=JSON.parse(stored['ham-net-checkin-fmo-config-v1'])
    console.log('Baseline autoRefresh',cfg.autoRefresh)
    fixture['ham-net-checkin-fmo-config-v1'].autoRefresh=cfg.autoRefresh
    writeFileSync('fixture.tmp',JSON.stringify(fixture))
  }
  for(const [key,value] of Object.entries(fixture)){
    const saved=typeof value==='string'?stored[key]:JSON.parse(stored[key])
    if(typeof value==='string')assert.ok(value===saved)
    else if(Array.isArray(value))assert.ok(saved.length===1&&saved[0].callsign==='VR2ABC'&&saved[0].mode==='DMR')
    else for(const [k,v] of Object.entries(value))assert.ok(saved[k]===v,key+' '+k)
    if (key.includes('profile-sync')) {
      delete saved.lastPulledAt
      delete saved.lastPushedAt
    }
    snapshot[key]=saved
    if(backup&&key.endsWith(':ota-ci'))assert.ok(backup.data[key]===stored[key],'backup mismatch')
  }
  if (baseline) writeFileSync('snapshot.tmp',JSON.stringify(snapshot))
  else {
    assert.ok(readFileSync('snapshot.tmp','utf8')===JSON.stringify(snapshot),'Pre/post data mismatch')
    console.log(backup?'Data, settings, synthetic authorization and backup verified after OTA':'Overlay preserved data, settings, synthetic authorization')
  }
}
await ctx.close()
