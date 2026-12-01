import type {Rect} from './board-geometry'

export const CHARCOAL_CLIPBOARD_MIME = 'application/x-charcoal-images'
const STORAGE_KEY = 'charcoal:image-clipboard:v1'

export type CopiedBoardImage = {
  assetId: string
  name: string
  rect: Rect
}

export type CharcoalImageClipboard = {
  version: 1
  sourceBoardId: string
  items: CopiedBoardImage[]
  copiedAt: number
}

export type ClipboardDataLike = {
  getData: (type: string) => string
  items?: ArrayLike<{kind: string; type: string; getAsFile: () => File | null}>
  files?: ArrayLike<File>
}

export type NativePasteDecision =
  | {kind: 'charcoal'; payload: CharcoalImageClipboard}
  | {kind: 'files'; files: File[]}
  | {kind: 'none'}

const EXTENSIONS: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/svg+xml': 'svg',
}

let memoryClipboard: CharcoalImageClipboard | null = null

function isWritableEditable(target: Element | null): boolean {
  if (!target) return false
  if (typeof HTMLInputElement !== 'undefined' && target instanceof HTMLInputElement) return !target.readOnly && !target.disabled
  if (typeof HTMLTextAreaElement !== 'undefined' && target instanceof HTMLTextAreaElement) return !target.readOnly && !target.disabled
  return typeof HTMLElement !== 'undefined' && target instanceof HTMLElement && target.isContentEditable
}

export function isEditableElement(target: EventTarget | null): boolean {
  if (typeof Element === 'undefined' || !(target instanceof Element)) return false
  if (target instanceof HTMLElement && target.isContentEditable) return true
  return Boolean(target.closest('input, textarea, [contenteditable]:not([contenteditable="false"])'))
}

export function hasActiveTextSelection(selection: Selection | null = typeof window !== 'undefined' ? window.getSelection() : null): boolean {
  return Boolean(selection?.toString().trim())
}

export function isApplePlatform(): boolean {
  if (typeof navigator === 'undefined') return false
  const nav = navigator as Navigator & {userAgentData?: {platform?: string}}
  const platform = nav.userAgentData?.platform || navigator.platform || navigator.userAgent || ''
  return /mac|iphone|ipad|ipod/i.test(platform)
}

function validRect(value: unknown): value is Rect {
  if (!value || typeof value !== 'object') return false
  const {x, y, width, height} = value as Record<string, unknown>
  return typeof x === 'number' && Number.isFinite(x) &&
    typeof y === 'number' && Number.isFinite(y) &&
    typeof width === 'number' && Number.isFinite(width) && width > 0 &&
    typeof height === 'number' && Number.isFinite(height) && height > 0
}

export function serializeCharcoalClipboard(payload: CharcoalImageClipboard): string {
  return JSON.stringify(payload)
}

export function parseCharcoalClipboard(raw: string | null | undefined): CharcoalImageClipboard | null {
  if (!raw || typeof raw !== 'string') return null
  let parsed: unknown
  try { parsed = JSON.parse(raw) } catch { return null }
  if (!parsed || typeof parsed !== 'object') return null
  const value = parsed as Record<string, unknown>
  if (value.version !== 1 || typeof value.sourceBoardId !== 'string' || !value.sourceBoardId.trim()) return null
  if (!Array.isArray(value.items) || !value.items.length) return null
  const items: CopiedBoardImage[] = []
  for (const item of value.items) {
    if (!item || typeof item !== 'object') return null
    const entry = item as Record<string, unknown>
    if (typeof entry.assetId !== 'string' || !entry.assetId.trim() || typeof entry.name !== 'string' || !validRect(entry.rect)) {
      return null
    }
    items.push({assetId: entry.assetId, name: entry.name, rect: {...entry.rect}})
  }
  const copiedAt = typeof value.copiedAt === 'number' && Number.isFinite(value.copiedAt) ? value.copiedAt : 0
  return {version: 1, sourceBoardId: value.sourceBoardId, items, copiedAt}
}

export function writeInternalClipboard(payload: CharcoalImageClipboard): void {
  memoryClipboard = payload
  try {
    if (typeof window !== 'undefined') window.localStorage?.setItem(STORAGE_KEY, serializeCharcoalClipboard(payload))
  } catch { /* Storage can be unavailable in private browsing or tests. */ }
}

export function readInternalClipboard(): CharcoalImageClipboard | null {
  try {
    if (typeof window !== 'undefined') {
      const parsed = parseCharcoalClipboard(window.localStorage?.getItem(STORAGE_KEY))
      if (parsed) {
        memoryClipboard = parsed
        return parsed
      }
    }
  } catch { /* Fall back to in-memory clipboard. */ }
  return memoryClipboard
}

export function clearInternalClipboard(): void {
  memoryClipboard = null
  try {
    if (typeof window !== 'undefined') window.localStorage?.removeItem(STORAGE_KEY)
  } catch { /* Ignore storage errors. */ }
}

function normalizedName(file: File, index: number, total: number): File {
  const generic = !file.name || /^image(\.[a-z0-9]+)?$/i.test(file.name)
  if (!generic) return file
  const ext = EXTENSIONS[file.type] ?? 'png'
  const label = total > 1 ? `Pasted image ${index + 1}.${ext}` : `Pasted image.${ext}`
  return new File([file], label, {type: file.type, lastModified: file.lastModified})
}

export function clipboardImages(data: ClipboardDataLike | null, activeElement: Element | null): File[] {
  if (!data) return []
  if (isWritableEditable(activeElement) && data.getData('text/plain').trim().length > 0) return []

  const raw: File[] = []
  for (const item of Array.from(data.items ?? [])) {
    if (item.kind !== 'file' || !item.type.startsWith('image/')) continue
    const file = item.getAsFile()
    if (file) raw.push(file)
  }
  if (!raw.length) {
    for (const file of Array.from(data.files ?? [])) {
      if (file.type.startsWith('image/')) raw.push(file)
    }
  }
  return raw.map((file, index) => normalizedName(file, index, raw.length))
}

export function resolveNativePaste(
  data: ClipboardDataLike | null,
  activeElement: Element | null,
  internal: CharcoalImageClipboard | null,
  allowCharcoal: boolean,
): NativePasteDecision {
  const custom = parseCharcoalClipboard(data?.getData(CHARCOAL_CLIPBOARD_MIME))
  if (custom) return allowCharcoal ? {kind: 'charcoal', payload: custom} : {kind: 'none'}

  const files = clipboardImages(data, activeElement)
  if (files.length) return {kind: 'files', files}

  const hasText = Boolean(data?.getData('text/plain')?.trim())
  const hasOtherFiles = Boolean(data?.files?.length) ||
    Array.from(data?.items ?? []).some(item => item.kind === 'file')
  if (hasText || hasOtherFiles) return {kind: 'none'}

  if (allowCharcoal && internal?.items.length) return {kind: 'charcoal', payload: internal}
  return {kind: 'none'}
}
