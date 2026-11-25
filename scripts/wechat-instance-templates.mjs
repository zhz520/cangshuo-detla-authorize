// Local authority operator command. Stdin contains the same version-checked request as the owner API.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { WechatInstanceTemplates } from '../server/wechat-instance-templates.mjs'

const [action, instanceId, ...extra] = process.argv.slice(2)
if (extra.length || !['get', 'replace'].includes(action) || !/^[0-9a-f-]{36}$/.test(instanceId ?? '')) {
  console.error('Usage: node scripts/wechat-instance-templates.mjs get|replace <instance-uuid>')
  process.exit(2)
}
const file = path.resolve(process.env.DATA_DIR || '.local', 'authority.sqlite')
const db = new DatabaseSync(file, { readOnly: action === 'get' })
try {
  db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;')
  const service = new WechatInstanceTemplates(db)
  const result = action === 'get' ? service.get(instanceId) :
    service.replace(instanceId, JSON.parse(readFileSync(0,'utf8')), 'local-operator')
  console.log(JSON.stringify(result))
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
} finally {
  db.close()
}
