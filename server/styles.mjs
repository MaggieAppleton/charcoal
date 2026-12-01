import {randomUUID} from 'node:crypto'
import {isDeepStrictEqual} from 'node:util'
import {openStore} from './store.mjs'
import {validStyleVersion} from './jobs.mjs'

// One style library is shared by every board. Each board keeps only its own
// activeId and rule overrides; example images are copied between the library
// store and board stores with their IDs preserved so URLs stay board-scoped.
export const LIBRARY_KEY = 'library'
export const MIGRATED_KEY = 'migrated-v1'
export const DEMO_SEEDED_KEY = 'demo-seeded-v1'
export const BACKUP_KEY = 'style-store-backup-v1'
export const MAX_STYLES = 500

const record = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const bad = (message,status=400) => Object.assign(new Error(message),{status})
const anyId = (id) => typeof id === 'string'
const versions = (style) => [style,...style.history]
const content = ({id,dirty,...rest}) => rest

export function validStyle(style,hasAsset) {
  return validStyleVersion(style,hasAsset) && typeof style.id === 'string' && style.id.length > 0 &&
    style.id.length <= 200 && typeof style.dirty === 'boolean' && Array.isArray(style.history) &&
    style.history.every((version) => validStyleVersion(version,hasAsset)) &&
    (style.archived === undefined || typeof style.archived === 'boolean')
}

export function validStyleList(styles,hasAsset) {
  if (!Array.isArray(styles) || styles.length > MAX_STYLES) return false
  const ids = new Set()
  for (const style of styles) {
    if (!validStyle(style,hasAsset) || ids.has(style.id)) return false
    ids.add(style.id)
  }
  return true
}

export const exampleIds = (styles) => new Set(styles.flatMap((style) =>
  versions(style).flatMap((version) => version.rules.flatMap((rule) => rule.ex.map((example) => example.id)))))

const sameHashes = (a,b) => a.originalHash === b.originalHash && a.normalizedHash === b.normalizedHash

function copyAsset(source,target,id,targetId=id) {
  const entry = source.readAssetEntry(id)
  if (!entry) return false
  const {name,width,height,mime,original,normalized} = entry
  target.putAsset({id:targetId,name,width,height},{original,normalized,mime})
  return true
}

export function withLibraryStyles(workspace,styles) {
  if (!record(workspace) || !record(workspace.styleStore)) return workspace
  const {activeId} = workspace.styleStore
  return {...workspace,styleStore:{...workspace.styleStore,styles,
    activeId:styles.some((style) => style.id === activeId) ? activeId : null}}
}

export function openStyleLibrary(dir,{log=(message) => console.warn(message)}={}) {
  const store = openStore(dir)
  const read = () => {
    const saved = store.get(LIBRARY_KEY,null)
    return {styles:Array.isArray(saved?.styles) ? saved.styles : [],
      revision:Number.isSafeInteger(saved?.revision) ? saved.revision : 0}
  }
  const write = (styles,current=read()) => {
    const next = {styles,revision:current.revision + 1}
    store.set(LIBRARY_KEY,next)
    return next
  }

  // Copies a board style's examples into the library. A missing example is
  // dropped from its rule; an ID that already names different bytes is renamed.
  function adopt(style,source,assets,label) {
    const resolve = (id) => {
      if (assets.has(id)) return assets.get(id)
      const here = source.assetHashes(id)
      const there = store.assetHashes(id)
      let result = null
      if (here && there && sameHashes(here,there)) result = id
      else if (here && !there) result = copyAsset(source,store,id) ? id : null
      else if (here && there) {
        // Derive the new ID from the bytes so a repeated absorb finds the same copy.
        const renamed = `${id.slice(0,60)}-${here.normalizedHash.slice(0,16)}`
        const taken = store.assetHashes(renamed)
        if (taken ? sameHashes(taken,here) : copyAsset(source,store,id,renamed)) result = renamed
        else result = id
        log(`Style library: example ${id} differs from the library copy; using ${result}.`)
      } else if (there) result = id
      if (result === null) log(`Style library: dropped missing example ${id} from ${label}.`)
      assets.set(id,result)
      return result
    }
    const rules = (list) => list.map((rule) => ({...rule,ex:rule.ex.flatMap((example) => {
      const id = resolve(example.id)
      return id ? [{...example,id}] : []
    })}))
    return {...style,rules:rules(style.rules),
      history:style.history.map((version) => ({...version,rules:rules(version.rules)}))}
  }

  // Merges styles from a board store. Identical styles collapse into one entry;
  // a different style with a taken ID gets a new ID. Nothing valid is dropped.
  function merge(incoming,source,label='a board') {
    const current = read()
    const next = [...current.styles]
    const idMap = {}
    const assets = new Map()
    let changed = false
    for (const raw of Array.isArray(incoming) ? incoming : []) {
      if (!validStyle(raw,anyId)) {
        log(`Style library: skipped an unreadable style from ${label}; it remains in ${BACKUP_KEY}.`)
        continue
      }
      const style = adopt(raw,source,assets,`“${raw.name}” on ${label}`)
      const taken = next.find((item) => item.id === style.id)
      if (!taken) {
        next.push(style)
        changed = true
        continue
      }
      if (isDeepStrictEqual(content(taken),content(style))) continue
      // A twin means this exact style was absorbed before (for example, before a crash).
      const twin = next.find((item) => item.id !== style.id && isDeepStrictEqual(content(item),content(style)))
      const id = twin?.id ?? randomUUID()
      if (!twin) {
        next.push({...style,id})
        changed = true
      }
      idMap[style.id] = id
    }
    if (next.length > MAX_STYLES) throw bad('The style library is full.',409)
    const saved = changed ? write(next,current) : current
    return {...saved,idMap}
  }

  // Moves a board workspace's legacy per-board styles into the library.
  function absorb(boardStore,label) {
    const workspace = boardStore.get('workspace',null)
    const styleStore = workspace?.styleStore
    if (!record(styleStore) || !Array.isArray(styleStore.styles) || !styleStore.styles.length) return false
    if (boardStore.get(BACKUP_KEY,null) === null) boardStore.set(BACKUP_KEY,styleStore)
    const {idMap} = merge(styleStore.styles,boardStore,label)
    const activeId = Object.hasOwn(idMap,styleStore.activeId) ? idMap[styleStore.activeId] : styleStore.activeId
    boardStore.set('workspace',{...workspace,styleStore:{...styleStore,activeId,styles:[]}})
    return true
  }

  // Makes every library example available in a board store under the same ID.
  function provide(boardStore,label='a board') {
    absorb(boardStore,label)
    const library = read()
    for (const id of exampleIds(library.styles)) {
      const here = boardStore.assetHashes(id)
      if (here) {
        const there = store.assetHashes(id)
        if (there && !sameHashes(here,there)) log(`Style library: ${label} has a different image with example ID ${id}.`)
        continue
      }
      if (!copyAsset(store,boardStore,id)) log(`Style library: example ${id} is missing from the library store.`)
    }
    return library
  }

  function replace(styles,boardStore,{revision}={}) {
    const current = read()
    if (revision !== undefined && revision !== null) {
      if (!Number.isSafeInteger(revision)) throw bad('The style library revision is invalid.')
      if (revision !== current.revision) throw bad('Styles changed on another board. Reload styles and try again.',409)
    }
    const hasAsset = (id) => Boolean(boardStore.getAsset(id) || store.getAsset(id))
    if (!validStyleList(styles,hasAsset)) throw bad('A style is missing required data or references an unavailable image.')
    for (const id of exampleIds(styles)) {
      if (!store.getAsset(id) && !copyAsset(boardStore,store,id)) throw bad('A style example image is no longer available.')
    }
    return write(styles,current)
  }

  return {store,read,merge,absorb,provide,replace,close:() => store.close()}
}
