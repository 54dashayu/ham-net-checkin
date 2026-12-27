import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { randomUUID } from 'node:crypto'
import { readFileSync,writeFileSync } from 'node:fs'
assert.equal(process.env.GITHUB_ACTIONS,'true')
const before = process.argv[2] === 'before'
const browser = await chromium.connectOverCDP('http://127.0.0.1:9228')
const page = browser.contexts().flatMap(c=>c.pages()).find(p=>p.url().startsWith('http://127.0.0.1:37175/'))
assert.ok(page)
page.setDefaultTimeout(30000)
await page.locator('.activity-band').waitFor()
if (before) {
  await page.locator('.public-limit-bar').filter({hasText:'1.4.4'}).waitFor()
  const fixture = {
    'ham-net-checkin-current-activity-id':'ota-ci',
    'ham-net-checkin-records-v1:ota-ci':JSON.stringify([{id:'ci',callsign:'VR2ABC',serial:1,time:'2026-12-01 12:00:00',mode:'DMR',qth:'HK'}]),
    'ham-net-checkin-activity-config-v1:ota-ci':JSON.stringify({name:'OTA regression',controlCallsign:'BH1ABC',controlQth:'BJ'}),
    'ham-net-checkin-fmo-config-v1':JSON.stringify({source:'mmdvm',mmdvmHost:'192.0.2.44',autoRefresh:false}),
    'ham-net-checkin-profile-sync-v1':JSON.stringify({enabled:true,registrationCallsign:'BH1ABC',profileKey:randomUUID(),verificationCode:'test-only'})
  }
  await page.evaluate(data=>{for(const [key,value] of Object.entries(data))localStorage.setItem(key,value)},fixture)
  await page.reload()
  await page.locator('.public-limit-bar').filter({hasText:'1.4.4'}).waitFor()
}
await page.getByText('VR2ABC',{exact:true}).first().waitFor()
const fields=await page.locator('input').evaluateAll(nodes=>nodes.map(n=>n.value))
for (const value of ['OTA regression','BH1ABC','BJ','192.0.2.44']) assert.ok(fields.includes(value),value)
const stored=await page.evaluate(()=>{
 const keys=Object.keys(localStorage).filter(k=>/records-v1:ota-ci|activity-config-v1:ota-ci|fmo-config-v1|profile-sync-v1/.test(k)).sort()
 return Object.fromEntries(keys.map(k=>{
  const v=JSON.parse(localStorage.getItem(k))
  delete v.lastPulledAt
  delete v.lastPushedAt
  return [k,v]
 }))
})
assert.equal(Object.keys(stored).length,4)
const auth=stored['ham-net-checkin-profile-sync-v1']
assert.ok(auth.enabled && auth.profileKey?.length===36 && auth.verificationCode==='test-only')
if (before) {
  writeFileSync('fixture.tmp',JSON.stringify(stored))
  await page.getByRole('button',{name:'下载并安装',exact:true}).click()
  await page.getByRole('button',{name:'确认下载并安装',exact:true}).click()
  console.log('Started native OTA from 1.4.3')
} else {
  assert.ok(JSON.stringify(stored)===readFileSync('fixture.tmp','utf8'),'Storage changed')
  assert.ok(await page.evaluate(()=>!!localStorage.getItem('ham-before-update-backup')))
  console.log('Data, settings, synthetic authorization and backup verified after OTA')
}
await browser.close()
