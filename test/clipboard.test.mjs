import assert from 'node:assert/strict'
import test from 'node:test'
import {
  CHARCOAL_CLIPBOARD_MIME,
  parseCharcoalClipboard,
  resolveNativePaste,
  serializeCharcoalClipboard,
} from '../src/clipboard.ts'

const samplePayload = {
  version: 1,
  sourceBoardId: 'default',
  copiedAt: 1700000000000,
  items: [
    { assetId: 'img-1', name: 'Sketch A', rect: { x: 10, y: 20, width: 160, height: 120 } },
    { assetId: 'img-2', name: 'Sketch B', rect: { x: 200, y: 60, width: 140, height: 90 } },
  ],
}

function fakeData({ custom = '', text = '', files = [] } = {}) {
  return {
    getData(type) {
      if (type === CHARCOAL_CLIPBOARD_MIME) return custom
      if (type === 'text/plain') return text
      return ''
    },
    items: files.map(file => ({ kind: 'file', type: file.type, getAsFile: () => file })),
    files,
  }
}

test('Charcoal clipboard payload round-trips and rejects malformed values', () => {
  const serialized = serializeCharcoalClipboard(samplePayload)
  assert.deepEqual(parseCharcoalClipboard(serialized), samplePayload)
  assert.equal(parseCharcoalClipboard(''), null)
  assert.equal(parseCharcoalClipboard('not json'), null)
  assert.equal(parseCharcoalClipboard(JSON.stringify({ ...samplePayload, version: 2 })), null)
  assert.equal(parseCharcoalClipboard(JSON.stringify({ ...samplePayload, items: [] })), null)
  assert.equal(parseCharcoalClipboard(JSON.stringify({
    ...samplePayload,
    items: [{ assetId: 'a', name: 'bad', rect: { x: 0, y: 0, width: -10, height: 10 } }],
  })), null)
})

test('resolveNativePaste prefers custom Charcoal MIME, then external image files, then internal fallback only when OS clipboard is empty', () => {
  const custom = serializeCharcoalClipboard(samplePayload)
  const externalPng = new File([new Uint8Array([1, 2, 3])], 'finder.png', { type: 'image/png' })
  const nonImageFile = new File(['hello'], 'notes.txt', { type: 'text/plain' })

  // 1. Custom MIME wins when allowed on canvas
  const fromCustom = resolveNativePaste(fakeData({ custom }), null, null, true)
  assert.equal(fromCustom.kind, 'charcoal')
  assert.deepEqual(fromCustom.payload, samplePayload)

  // 2. Custom MIME is ignored when canvas clipboard is disallowed (e.g. editable focus or overlay)
  assert.deepEqual(resolveNativePaste(fakeData({ custom }), null, samplePayload, false), { kind: 'none' })

  // 3. External OS image file beats stale internal Charcoal clipboard
  const fromExternal = resolveNativePaste(fakeData({ files: [externalPng] }), null, samplePayload, true)
  assert.equal(fromExternal.kind, 'files')
  assert.equal(fromExternal.files.length, 1)
  assert.equal(fromExternal.files[0].name, 'finder.png')

  // 4. Non-empty OS text prevents falling back to stale internal Charcoal clipboard
  assert.deepEqual(resolveNativePaste(fakeData({ text: 'copied elsewhere' }), null, samplePayload, true), { kind: 'none' })

  // 5. Non-image OS file prevents falling back to stale internal Charcoal clipboard
  assert.deepEqual(resolveNativePaste(fakeData({ files: [nonImageFile] }), null, samplePayload, true), { kind: 'none' })

  // 6. Empty OS clipboard falls back to internal Charcoal clipboard when allowed
  const fromFallback = resolveNativePaste(fakeData(), null, samplePayload, true)
  assert.equal(fromFallback.kind, 'charcoal')
  assert.deepEqual(fromFallback.payload, samplePayload)

  // 7. Empty OS clipboard does not fall back when canvas clipboard is disallowed
  assert.deepEqual(resolveNativePaste(fakeData(), null, samplePayload, false), { kind: 'none' })
})
