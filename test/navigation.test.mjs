import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { navigationGroups, navigationItems, pageById, pageFromHash } from '../src/navigation.js'

test('all previous hash routes appear once in the sidebar, and unknown hashes fall back to overview', () => {
  const previousIds = [
    'overview', 'support', 'customers', 'projects', 'instances', 'products', 'modules',
    'entitlements', 'usage', 'orders', 'licenses', 'releases', 'serviceGroups',
    'wechatTemplates', 'payments', 'sms', 'mail', 'audit'
  ]
  assert.deepEqual(navigationItems.map(page => page.id).sort(), [...previousIds, 'wechatOpenPlatform'].sort())
  for (const group of navigationGroups) {
    assert.ok(group.items.length)
    for (const page of group.items) {
      assert.equal(pageFromHash('#' + page.id), page.id)
      assert.equal(pageById(page.id).groupName, group.name)
      assert.ok(page.icon)
    }
  }
  assert.equal(pageFromHash(''), 'overview')
  assert.equal(pageFromHash('#unregistered'), 'overview')
})

test('WeChat pages are in service integrations and render without a generic data table', () => {
  const app = readFileSync(new URL('../src/App.vue', import.meta.url), 'utf8')
  assert.equal(pageById('wechatOpenPlatform').name, '微信开放平台')
  assert.equal(pageById('wechatOpenPlatform').groupName, '服务接入')
  assert.equal(pageById('wechatTemplates').groupName, '服务接入')
  assert.deepEqual(navigationItems.filter(page => page.table).map(page => page.id).sort(),
    ['audit', 'customers', 'entitlements', 'instances', 'licenses', 'modules', 'orders'])
  assert.match(app, /<section v-if="loaded&&currentPage\.table" class="workspace-page">/)
  assert.match(app, /lazyPage\(\(\)=>import\('\.\/WechatOpenPlatform\.vue'\)\)/)
  assert.match(app, /<WechatOpenPlatform v-if="loaded&&page==='wechatOpenPlatform'" :api="api"\/>/)
})
