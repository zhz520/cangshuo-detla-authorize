import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { effectScope, ref } from 'vue'
import { motionMs, useReadFeedback } from '../src/read-feedback.js'
import { motionCss } from '../server/presentation/motion.mjs'
const read = file => readFileSync(new URL('../'+file, import.meta.url),'utf8')
test('pinned motion v1 tokens retain the same time scale after minification', () => {
  for (const [key,value] of Object.entries({enter:'300ms',back:'240ms',tab:'200ms',feedback:'160ms',distance:'16px',ease:'cubic-bezier(.16,1,.3,1)',pulse:'1400ms'}))
    assert.ok(motionCss.includes('--delta-motion-'+key+': '+value+';'))
  assert.equal(motionMs(' 180ms'),180)
  assert.equal(motionMs('.18s'),180)
  assert.equal(motionMs('.16s'),160)
  assert.match(motionCss,/prefers-reduced-motion: no-preference/)
})
test('fast reads do not flash; a slow read appears at 160ms and scope disposal cancels it',t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  const scope=effectScope(), pending=ref(false)
  const visible=scope.run(()=>useReadFeedback(pending,()=>160))
  pending.value=true
  t.mock.timers.tick(159)
  assert.equal(visible.value,false)
  pending.value=false
  t.mock.timers.tick(1)
  assert.equal(visible.value,false)
  pending.value=true
  t.mock.timers.tick(160)
  assert.equal(visible.value,true)
  pending.value=false
  assert.equal(visible.value,false)
  pending.value=true
  scope.stop();t.mock.timers.tick(500)
  assert.equal(visible.value,false)
})
test('every owned standalone HTML main opts into the packaged CSS without another request',()=>{
  for(const file of ['server/payments.mjs','server/package-checkout.mjs','server/http.mjs']){
    const src=read(file)
    const mains=src.match(/<main[^>]*>/g) || []
    assert.ok(mains.length>0)
    assert.ok(mains.every(tag=>tag.includes('data-motion-enter')))
    assert.ok(src.includes(file.includes('package-checkout')?'payments.css()':'${motionCss}'))
  }
  assert.match(read('Dockerfile'),/COPY server\/presentation\/motion-v1.css/)
})
