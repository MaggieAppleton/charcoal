import type {Asset,Boot,Workspace,Run} from './model'
import {DEFAULT_SETTINGS} from './model'
import {DEFAULT_CAMERA,placeImages,type BoardImage,type Point,type Rect} from './board-geometry'
import {demoStyleStore,emptyStyleStore} from './styles'
import {migrateInlineReferences,recoverInlineReferences} from './inline-reference-draft.js'

const seeds: Record<string,Pick<BoardImage,'seedGroup'|'shape'>> = {
  layout:{seedGroup:'A',shape:'tall'},
  swatches:{seedGroup:'A',shape:'square'},
  walkers:{seedGroup:'B'},
  leaves:{seedGroup:'B'},
  grain:{seedGroup:'B',shape:'tall'},
  s1:{seedGroup:'Stream'},s2:{seedGroup:'Stream'},s3:{seedGroup:'Stream'},s4:{seedGroup:'Stream'},
  h1:{seedGroup:'Hill'},h2:{seedGroup:'Hill'},h3:{seedGroup:'Hill'},
}
function initialStyleStore(data:Boot) {
  const fallback=data.demo?demoStyleStore():emptyStyleStore()
  if (!data.styles) return fallback
  return {...fallback,styles:data.styles,activeId:data.styles.some(style=>style.id===fallback.activeId)?fallback.activeId:null}
}

export function initialWorkspace(data:Boot):Workspace {
  return recoverInlineReferences(migrateInlineReferences(data.workspace ?? {
    prompt:'',settings:DEFAULT_SETTINGS,styleStore:initialStyleStore(data),
    imageIds:data.demo?Object.keys(seeds):[],attachments:[],active:null,target:null,guideMode:'whole',
    guides:{},positions:{},camera:DEFAULT_CAMERA,annotations:[],
  }),data.assets)
}

export const NEW_RESULT_MS = 60_000

export function candidateAgeMs(candidate:{createdAt?:string},run:{createdAt:string},now:number) {
  const timestamp = Date.parse(candidate.createdAt ?? run.createdAt)
  return Number.isFinite(timestamp) ? Math.max(0,now-timestamp) : NEW_RESULT_MS
}

export function itemsFor(w:Workspace,assets:Asset[],runs:Run[],demo:boolean,now=Date.now()) {
  const map=new Map(assets.map((a)=>[a.id,a]))
  const items:BoardImage[] = w.imageIds.flatMap((id)=>{
    const a=map.get(id)
    return a ? [{...a,...(demo?seeds[id]:undefined),hasArea:w.guides[id]?.some((g)=>g.layer==='area'&&!g.erase)}] : []
  })
  for (const run of runs) for (const [index,c] of run.candidates.entries()) {
    const a=map.get(c.id)
    if (!a) continue
    const expired = candidateAgeMs(c,run,now) >= NEW_RESULT_MS
    items.push({...a,name:a.name.replace(/\.png$/i,''),candidate:true,generationId:index===0?run.id:undefined,
      kept:c.kept,seen:Boolean(c.seen||expired),reviewStatus:c.reviewStatus,
      needsReview:c.checks.filter((x)=>x.status!=='pass'&&!x.override).length,hasArea:run.guideMode==='mask'})
  }
  return items
}

export function candidatePositions(runs:Run[],assets:Asset[],existing:Record<string,Rect>) {
  const result={...existing}
  const imageById=new Map(assets.map((a)=>[a.id,a]))
  for (const run of runs) {
    const {x:start,y,width}=Object.hasOwn(existing,run.id) ? existing[run.id] : run.rect
    let x=start
    for (const candidate of run.candidates) {
      const image=imageById.get(candidate.id)
      if (!image) continue
      const height=Math.max(1,width*image.height/image.width)
      result[image.id] ??= {x,y,width,height}
      x += width+6
    }
  }
  return result
}
export function importPositions(images:Asset[],point:Point,occupied:Rect[]) {
  return placeImages(images,point,occupied)
}
