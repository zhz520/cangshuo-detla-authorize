import { callLocalControl } from '../server/local-release-ipc.mjs'

// No host/URL/key flags. A command invoked without a frozen request cannot sign.
try {
  if (process.argv.length !== 2 || process.stdin.isTTY) throw Error('provide frozen JSON on stdin')
  const chunks = []
  let size = 0
  for await (const chunk of process.stdin) {
    size += chunk.length
    if (size > 7800) throw Error('oversize request')
    chunks.push(chunk)
  }
  const result = await callLocalControl(JSON.parse(Buffer.concat(chunks).toString('utf8')))
  process.stdout.write(JSON.stringify(result) + '\n')
} catch (e) {
  console.error('local release failed:', ['BUSY','DENIED','RELEASE_REJECTED'].includes(e.message) ? e.message : 'check control socket or frozen input; reconcile before retry')
  process.exitCode = 1
}
