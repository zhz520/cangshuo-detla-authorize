import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import catalog from '../server/wechat-notification-sources.json' with { type:'json' }

// Supply a checked-out Delta release. This audit needs no running tenant or credentials.
if (!process.argv[2]) throw new Error('Usage: node scripts/check-wechat-sources.mjs <Delta source root>')
const root = path.resolve(process.argv[2])
const { NOTIFICATION_SOURCES } = await import(pathToFileURL(path.join(root, 'delta-admin-ui/src/utils/notification-examples.js')))
const java = await readFile(path.join(root, 'delta-game/delta-common/src/main/java/com/delta/common/notification/NotificationTemplateSources.java'), 'utf8')
const keys = [...java.matchAll(/"([A-Za-z][A-Za-z0-9_]*)"/g)].map(match => match[1]).sort()
assert.deepEqual(catalog.map(f => f.source).sort(), keys, 'Data sources differ from sender allowlist')
assert.deepEqual(catalog, NOTIFICATION_SOURCES.map(({category,source,label})=>({group:category,source,label})), 'Data source labels or grouping differ from tenant catalog')
console.log('Verified '+keys.length+' notification sources across '+new Set(catalog.map(f=>f.group)).size+' groups')
