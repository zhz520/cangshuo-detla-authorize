import net from 'node:net'
import path from 'node:path'
import { chmodSync, closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { randomBytes, timingSafeEqual } from 'node:crypto'

// This is deliberately not an HTTP listener. The socket and its ephemeral credential
// live in a private, container-local directory, never inside dist or a shared volume.
export const IPC_DIR = '/tmp/authority-release-control'
const REQUEST_LIMIT = 8192
const RESPONSE_LIMIT = 65536
function owned(stat, mode) {
  return stat.uid === process.getuid() && (stat.mode & 0o7777) === mode
}
function paths(dir) {
  const stat = lstatSync(dir)
  if (!stat.isDirectory() || !owned(stat, 0o700)) throw Error('unsafe IPC directory')
  return { socket: path.join(dir, 'control.sock'), key: path.join(dir, 'access.key') }
}
function readKey(file) {
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const st = fstatSync(fd)
    if (!st.isFile() || st.nlink !== 1 || !owned(st, 0o600) || st.size !== 32) throw Error('unsafe IPC credential')
    return readFileSync(fd)
  } finally { closeSync(fd) }
}
async function dropStaleSocket(file) {
  let st
  try { st = lstatSync(file) } catch (e) { if (e.code === 'ENOENT') return; throw e }
  if (!st.isSocket() || st.uid !== process.getuid()) throw Error('unsafe IPC socket')
  // Restart after an unclean shutdown, but never unlink a live server's endpoint.
  await new Promise((resolve, reject) => {
    const probe = net.createConnection(file)
    probe.on('connect', () => { probe.destroy(); reject(Error('IPC server already running')) })
    probe.on('error', e => e.code === 'ECONNREFUSED' ? resolve() : reject(e))
  })
  unlinkSync(file)
}
function respond(peer, value) {
  if (!peer.destroyed) peer.end(JSON.stringify(value) + '\n')
}
export async function startLocalControl(operation, dir = IPC_DIR) {
  try { mkdirSync(dir, { mode: 0o700 }) } catch (e) { if (e.code !== 'EEXIST') throw e }
  const { key, socket } = paths(dir)
  try { writeFileSync(key, randomBytes(32), { flag: 'wx', mode: 0o600 }) } catch (e) { if (e.code !== 'EEXIST') throw e }
  const secret = readKey(key)
  await dropStaleSocket(socket)
  let busy = false
  const server = net.createServer({ allowHalfOpen: true }, peer => {
    let used = 0, chunks = []
    peer.setTimeout(5000, () => peer.destroy())
    peer.on('error', () => peer.destroy())
    peer.on('data', b => {
      used += b.length
      if (used > REQUEST_LIMIT) { chunks = []; peer.destroy(); return }
      chunks.push(b)
    })
    peer.on('end', async () => {
      if (used > REQUEST_LIMIT || peer.destroyed) return
      let msg
      try { msg = JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { return respond(peer, { error: 'DENIED' }) }
      if (typeof msg?.key !== 'string' || !/^[a-f0-9]{64}$/.test(msg.key) ||
          !timingSafeEqual(secret, Buffer.from(msg.key, 'hex')) || !msg.request) return respond(peer, { error: 'DENIED' })
      if (busy) return respond(peer, { error: 'BUSY' })
      busy = true
      try {
        peer.setTimeout(120000)
        respond(peer, { result: await operation(msg.request) })
      } catch (e) {
        // Never echo upstream response bodies, request arguments, credentials or signed payloads.
        respond(peer, { error: 'RELEASE_REJECTED', status: Number.isInteger(e.status) ? e.status : 409 })
      } finally { busy = false }
    })
  })
  server.maxConnections = 8
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(socket, resolve) })
  chmodSync(socket, 0o600)
  return server
}
export async function callLocalControl(request, dir = IPC_DIR) {
  const { key, socket } = paths(dir)
  const st = lstatSync(socket)
  if (!st.isSocket() || !owned(st, 0o600)) throw Error('unsafe IPC socket')
  const frame = JSON.stringify({ key: readKey(key).toString('hex'), request })
  if (Buffer.byteLength(frame) > REQUEST_LIMIT) throw Error('oversize IPC request')
  return await new Promise((resolve, reject) => {
    const peer = net.createConnection(socket)
    let size = 0, chunks = []
    peer.on('connect', () => peer.end(frame))
    peer.setTimeout(120000, () => peer.destroy(Error('IPC timeout; reconcile before retry')))
    peer.on('error', reject)
    peer.on('data', b => { size += b.length; if (size > RESPONSE_LIMIT) peer.destroy(Error('oversize IPC response')); else chunks.push(b) })
    peer.on('end', () => {
      try {
        const reply = JSON.parse(Buffer.concat(chunks).toString('utf8'))
        if (!reply.result || reply.error) throw Error(['BUSY','DENIED','RELEASE_REJECTED'].includes(reply.error) ? reply.error : 'invalid IPC reply')
        resolve(reply.result)
      } catch(e) { reject(e) }
    })
  })
}
