import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = path => readFileSync(new URL('../src/' + path, import.meta.url), 'utf8')

test('global dialog and drawer wrappers are portaled outside animated page content', () => {
  const ui = read('authority-ui.js')
  assert.match(ui, /appendToBody:\s*attrs\.appendToBody\s*\?\?\s*true/)
  assert.match(ui, /const Dialog\s*=\s*appendOverlayToBody\(ElDialog, 'ElDialog'\)/)
  assert.match(ui, /import Drawer from '.\/SnapDrawer.vue'/)
  assert.match(read('SnapDrawer.vue'), /:append-to-body="true"/)
  assert.doesNotMatch(read('style.css'), /to\s*\{\s*opacity:\s*1;\s*transform:\s*translateY\(0\);\s*\}/)
})

test('modal spring samples track the five reference unit-mass step responses', () => {
  const css = read('styles/redesign.css')
  for (const [name, response, damping] of [
    ['present', .52, .68], ['depth', .6, 1], ['dismiss', .42, 1],
    ['settle', .42, .78], ['press', .16, .85]
  ]) {
    const duration = Number(css.match(new RegExp('--modal-'+name+'-time: (\\d+)ms'))[1]) / 1000
    const samples = css.match(new RegExp('--modal-'+name+': linear\\(([^)]+)\\)'))[1].split(',').map(Number)
    const w = 2*Math.PI/response, q = Math.sqrt(1-damping*damping)
    samples.forEach((value, i) => {
      const t = duration*i/(samples.length-1)
      const x = damping === 1 ? 1-(1+w*t)*Math.exp(-w*t)
        : 1-Math.exp(-damping*w*t)*(Math.cos(q*w*t)+damping/q*Math.sin(q*w*t))
      assert.ok(Math.abs(x-value)<.001, name+' sample '+i)
    })
  }
})

test('tall overlays fit the viewport, scroll only their body, and keep the footer visible', () => {
  const css = read('styles/redesign.css')
  assert.match(css, /\.el-overlay-dialog\s*\{[\s\S]*?place-items:\s*center;[\s\S]*?padding:\s*var\(--admin-dialog-gap\)\s+16px;/)
  assert.match(css, /max-height:\s*calc\(100dvh - var\(--admin-dialog-gap\) - var\(--admin-dialog-gap\)\)/)
  assert.match(css, /\.el-overlay-dialog \.el-dialog__body\s*\{[\s\S]*?flex:\s*1 1 auto;[\s\S]*?overflow-y:\s*auto;/)
  assert.match(css, /\.el-overlay-dialog \.el-dialog__header,[\s\S]*?\.el-overlay-dialog \.el-dialog__footer\s*\{\s*flex:\s*0 0 auto;/)
})
