import test from 'node:test'
import assert from 'node:assert/strict'
import { hostActivation, layoutBand, resolveView, isNarrowViewport } from '../src/frontend/utils/viewport.js'
import { migrateView, viewStorage } from '../src/frontend/composables/useClientPreferences.js'
import { STORAGE } from '../src/frontend/utils/constants.js'
import { resolveTableLayout } from '../src/frontend/utils/tableColumns.js'
import { batchTargets } from '../src/frontend/utils/batchSelection.js'

test('layout bands are independent of coarse editing policy', () => {
  assert.deepEqual([320, 767, 768, 1023, 1024].map(layoutBand), ['s', 's', 'm', 'm', 'l'])
  assert.equal(isNarrowViewport({ innerWidth: 1024, matchMedia: () => ({ matches: true }) }), true)
  assert.equal(resolveView('s', null, 'list'), 'card')
  assert.equal(resolveView('s', 'list', 'card'), 'card')
  assert.equal(resolveView('m', null, 'card'), 'list')
  assert.equal(resolveView('l', null, null, 'ring'), 'card')
  assert.equal(resolveView('l', 'bad', 'list', 'ring'), 'list')
})

test('blocked storage retains manual choice and migrates only once to large band', () => {
  const store = viewStorage(false, {})
  store.write(STORAGE.CLIENT_VIEW_MODE, 'list')
  migrateView(store, 'site')
  assert.equal(store.read('site:l'), 'list')
  assert.equal(store.read('site:s'), null)
  store.write('site:l', null)
  migrateView(store, 'site')
  assert.equal(store.read('site:l'), null)
})

test('batch cannot cross sites, duplicate or include public records', () => {
  const rows = [0, 1].map(apiIndex => ({ apiIndex, id: 'a', _key: apiIndex + ':a', _adminHydrated: true }))
  assert.deepEqual(batchTargets(rows, ['0:a'], 0), [rows[0]])
  for (const keys of [['0:a', '1:a'], ['a'], ['1:a'], ['0:a', '0:a']]) {
    assert.deepEqual(batchTargets(rows, keys, 0), [])
  }
  assert.deepEqual(batchTargets([{ ...rows[0], _adminHydrated: false }], ['0:a'], 0), [])
})

test('left and right pins jointly preserve scroll space without rewriting widths', () => {
  const columnWidths = Object.freeze({ name: 400 })
  for (const containerWidth of [175, 288, 364, 704, 1024, 1328]) {
    const result = resolveTableLayout({ containerWidth, columnWidths, detailMode: true,
      adminMode: true, batchMode: true, pinnedKeys: ['cpu', 'memory', 'traffic'] })
    assert.ok(result.pinnedWidthPx + result.rightStickyWidthPx <= Math.min(containerWidth * .6, containerWidth - 160))
  }
  assert.equal(columnWidths.name, 400)
})

test('取消触摸不会吞掉下次无 pointerdown 的点击，实际拖动仍只拦截一次', () => {
  const activation = hostActivation()
  let prevented = 0
  let stopped = 0
  const click = {
    detail: 1, clientX: 100, clientY: 100, target: { closest: () => true },
    preventDefault: () => prevented++, stopPropagation: () => stopped++
  }
  activation.pointerdown({ clientX: 0, clientY: 0 })
  activation.pointermove(click)
  activation.pointercancel()
  activation.clickCapture(click)
  assert.deepEqual([prevented, stopped], [0, 0])
  activation.pointerdown({ clientX: 1, clientY: 1 })
  activation.clickCapture(click)
  activation.clickCapture(click)
  activation.clickCapture({ ...click, detail: 0 })
  assert.deepEqual([prevented, stopped], [1, 1])
})
