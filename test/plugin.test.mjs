import { test } from 'node:test'
import assert from 'node:assert/strict'
import { validateConfig, DEFAULT_CONFIG, name as hostName, inject as hostInject } from '../index.js'

/* Load the browser half with a stub loader; pure helpers are exposed on apply.__test. */
let registration
globalThis.window = { __ModuleLoader__: { load: (row) => { registration = row } } }
await import('../client.js')
const plugin = registration.factory(() => ({}))
const T = plugin.apply.__test

test('host plugin declares the webServer dependency', () => {
  assert.equal(hostName, 'dsh-image-edit')
  assert.deepEqual(hostInject, ['webServer'])
})

test('client plugin takes the slots and fileDrag seats', () => {
  assert.equal(plugin.name, 'dsh-image-edit')
  assert.deepEqual(plugin.inject, ['slots', 'fileDrag'])
  assert.equal(typeof plugin.apply, 'function')
})

test('validateConfig accepts the three canvas formats and rejects typos', () => {
  assert.deepEqual(validateConfig(undefined), DEFAULT_CONFIG)
  assert.deepEqual(validateConfig({ format: 'webp' }), { format: 'webp' })
  assert.deepEqual(validateConfig({ format: 'jpeg' }), { format: 'jpeg' })
  assert.throws(() => validateConfig({ format: 'gif' }), /invalid format/)
  assert.throws(() => validateConfig({ format: 7 }), /invalid format/)
})

test('client normalizeConfig falls back on unreachable or malformed config', () => {
  assert.deepEqual(T.normalizeConfig(null), { format: 'png' })
  assert.deepEqual(T.normalizeConfig({ format: 'bmp' }), { format: 'png' })
  assert.deepEqual(T.normalizeConfig({ format: 'jpeg' }), { format: 'jpeg' })
})

test('editedName swaps the extension and collapses repeated edits', () => {
  assert.equal(T.editedName('photo.jpg', 'png'), 'photo-edited.png')
  assert.equal(T.editedName('photo-edited.png', 'png'), 'photo-edited.png')
  assert.equal(T.editedName('', 'webp'), 'image-edited.webp')
  assert.equal(T.editedName('noext', 'jpg'), 'noext-edited.jpg')
  assert.equal(T.editedName('a/b:c.png', 'png'), 'a_b_c-edited.png')
})

test('fileSizeText formats bytes, kilobytes, megabytes', () => {
  assert.equal(T.fileSizeText(512), '512 B')
  assert.equal(T.fileSizeText(2048), '2 KB')
  assert.equal(T.fileSizeText(1536), '1.5 KB')
  assert.equal(T.fileSizeText(5 * 1024 * 1024), '5 MB')
  assert.equal(T.fileSizeText(-1), '')
})

test('historyReducer commits, undoes, redoes, and clears future on a new commit', () => {
  const empty = { past: [], present: [], future: [] }
  const one = T.historyReducer(empty, { type: 'commit', shapes: ['a'] })
  const two = T.historyReducer(one, { type: 'commit', shapes: ['a', 'b'] })
  assert.deepEqual(two.present, ['a', 'b'])
  const undone = T.historyReducer(two, { type: 'undo' })
  assert.deepEqual(undone.present, ['a'])
  assert.deepEqual(undone.future, [['a', 'b']])
  const redone = T.historyReducer(undone, { type: 'redo' })
  assert.deepEqual(redone.present, ['a', 'b'])
  const branched = T.historyReducer(undone, { type: 'commit', shapes: ['c'] })
  assert.deepEqual(branched.future, [])
  assert.deepEqual(T.historyReducer(empty, { type: 'undo' }), empty)
  assert.deepEqual(T.historyReducer(empty, { type: 'redo' }), empty)
})

test('clampRegion normalizes reversed drags and refuses empty regions', () => {
  assert.deepEqual(T.clampRegion({ x: 30, y: 40 }, { x: 10, y: 20 }, 100, 100), { x: 10, y: 20, w: 20, h: 20 })
  assert.deepEqual(T.clampRegion({ x: -5, y: -5 }, { x: 200, y: 200 }, 100, 80), { x: 0, y: 0, w: 100, h: 80 })
  assert.equal(T.clampRegion({ x: 10, y: 10 }, { x: 10.5, y: 10 }, 100, 100), null)
})

test('pen cursor paints a dot in the current colour, sized to the stroke', () => {
  const cursor = T.penCursorCss('#FF3B30', 12)
  assert.match(cursor, /^url\("data:image\/svg\+xml,/)
  const decoded = decodeURIComponent(cursor.slice(cursor.indexOf(',') + 1, cursor.indexOf('")')))
  assert.match(decoded, /<circle[^>]*fill="#FF3B30"/)
  assert.match(decoded, /r="6"/)                     // dot radius == half the 12px stroke
  assert.match(decoded, /width="16" height="16"/)    // 12px dot + 4px rim
  assert.match(cursor, /, crosshair$/)               // fallback when the SVG cursor is rejected
})

test('pen cursor grows with the three stroke settings', () => {
  const decode = (cursor) => decodeURIComponent(cursor.slice(cursor.indexOf(',') + 1, cursor.indexOf('")')))
  const size = (cursor) => Number(decode(cursor).match(/width="(\d+)"/)[1])
  // screen widths of the three new presets on a 50%-scaled image
  const thin = size(T.penCursorCss('#FF3B30', 2))
  const medium = size(T.penCursorCss('#FF3B30', 4))
  const thick = size(T.penCursorCss('#FF3B30', 7))
  assert.ok(thin < medium && medium < thick, thin + ' < ' + medium + ' < ' + thick)
  // dot + rim: the dot itself is the stroke width (thin strokes keep a 3px floor)
  assert.equal(thin, 7)
  assert.equal(medium, 8)
  assert.equal(thick, 11)
})

test('pen cursor clamps tiny and huge strokes into a drawable cursor', () => {
  const decode = (cursor) => decodeURIComponent(cursor.slice(cursor.indexOf(',') + 1, cursor.indexOf('")')))
  assert.match(decode(T.penCursorCss('#000000', 0.5)), /width="7" height="7"/)   // clamped to 3px dot
  assert.match(decode(T.penCursorCss('#000000', 400)), /width="64" height="64"/)  // clamped to 60px dot
})

test('step numbering counts only step shapes; unit never drops below 2px', () => {
  assert.equal(T.countSteps([{ kind: 'pen' }, { kind: 'step' }, { kind: 'step' }]), 2)
  assert.equal(T.unitFor(100, 100), 2)
  assert.equal(T.unitFor(1200, 900), 3)
})
