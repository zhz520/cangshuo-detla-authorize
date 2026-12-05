import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, chmodSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import net from 'node:net'
import { generateKeyPairSync } from 'node:crypto'
import { callLocalControl, startLocalControl } from '../server/local-release-ipc.mjs'
import { createAuthorityServer } from '../server/http.mjs'
import { AuthorityStore } from '../server/store.mjs'

const linux = process.platform === 'linux'
test('private Unix transport: permissions, authentication, single active operation, stale endpoint protection', { skip: !linux }, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'authority-ipc-'))
  let runs = 0, unblock, started
  const entered = new Promise(resolve => { started = resolve })
  const server = await startLocalControl(async req => {
    runs++
    if (req.hold) { started(); await new Promise(resolve => { unblock = resolve }) }
    return { ok: true }
  }, dir)
  t.after(async () => { await new Promise(r => server.close(r)); rmSync(dir, {recursive:true, force:true}) })
  assert.equal(typeof server.address(), 'string')
  const key = join(dir,'access.key')
  for (const p of [key,server.address()]) assert.equal(statSync(p).mode & 0o777,0o600)
  assert.equal(statSync(dir).mode & 0o777,0o700)
  const raw = frame => new Promise((resolve,reject) => {
    const p=net.createConnection(server.address()); let reply=''
    p.on('error',reject).on('connect',()=>p.end(frame)).on('data',b=>{reply+=b}).on('end',()=>resolve(JSON.parse(reply)))
  })
  for (const bad of [null, '0'.repeat(64), 'not-a-key']) assert.equal((await raw(JSON.stringify({request:{},key:bad}))).error,'DENIED')
  assert.equal((await raw('POST /local-release HTTP/1.1\r\n\r\n')).error,'DENIED')
  assert.equal(runs,0)
  assert.deepEqual(await callLocalControl({mode:'check'},dir),{ok:true})
  const slow=callLocalControl({hold:true},dir)
  await entered
  await assert.rejects(callLocalControl({mode:'issue'},dir),/BUSY/)
  unblock(); await slow; assert.equal(runs,2)
  await assert.rejects(startLocalControl(()=>{},dir),/already running/)
  chmodSync(key,0o644); await assert.rejects(callLocalControl({},dir),/unsafe IPC credential/)
})
test('public HTTP rejects CLI path regardless of proxy headers, including from a loopback peer', async t => {
  const {privateKey} = generateKeyPairSync('ed25519',{privateKeyEncoding:{type:'pkcs8',format:'pem'}})
  const store=new AuthorityStore({database:':memory:',privateKey,ownerUsername:'owner',ownerPassword:'local-fixture-only-01'})
  const server=createAuthorityServer(store)
  await new Promise(r=>server.listen(0,'127.0.0.1',r))
  t.after(async()=>{await new Promise(r=>server.close(r));store.close()})
  for (const headers of [{},{forwarded:'for=127.0.0.1', 'x-forwarded-for':'127.0.0.1'},{'x-real-ip':'127.0.0.1'}]) {
    for (const path of ['/local-release','/api/local-release/issue']) {
      const res=await fetch('http://127.0.0.1:'+server.address().port+path,{method:'POST',headers,body:'{}'})
      assert.equal(res.status,404)
    }
  }
})
