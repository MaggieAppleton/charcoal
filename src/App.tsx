import type {BoardPatch} from './board-gestures'
import {useEffect,useMemo,useRef,useState,useSyncExternalStore} from 'react'
import {Board,type BoardHandle} from './Board'
import {Composer} from './Composer'
import {Edit} from './Edit'
import {Icon} from './Icon.js'
import {ReferenceLibrary} from './ReferenceLibrary'
import {RenameImageDialog} from './RenameImageDialog'
import {ReplaceBoardDialog} from './ReplaceBoardDialog'
import {Review,type CandidateAction} from './Review'
import {RunDialog} from './RunDialog'
import {Tooltip} from './Tooltip'
import {WorkspaceMenu} from './WorkspaceMenu'
import type {BoardSession,Submission} from './board-session'
import {
  CHARCOAL_CLIPBOARD_MIME,
  hasActiveTextSelection,
  isApplePlatform,
  isEditableElement,
  readInternalClipboard,
  resolveNativePaste,
  serializeCharcoalClipboard,
  writeInternalClipboard,
  type CharcoalImageClipboard,
} from './clipboard'
import {providerCredentials,type BoardList} from './client'
import {guideLayer,guidePercent} from './guides'
import {promptParts,SIZES} from './request.js'
import {linkedPromptBlocks} from './prompt-blocks'
import {studyDraft} from './study-draft'
import {hasPromptText,keepAttachedMentions,missingImageMentions} from './inline-reference-draft.js'
import {imageMention,resolveImageMentions} from './image-mentions.js'
import {BATCH_PLAN_CONTRACT_VERSION,MAX_BATCH_BRIEF_LENGTH,MAX_RUN_PROMPT_LENGTH,renderComposition} from './composition-plan.js'
import {briefExplored,metaphorActions} from './metaphor-actions'
import {suggestVariation,studyAxis,styleRulesForStudy} from './studies.js'
import {PinnedImages} from './PinnedImages'
import {markRect} from './board-marks'
import {activeStyle,effectiveRules,saveStyleVersion} from './styles'
import {candidateAgeMs,candidatePositions,importPositions,itemsFor,NEW_RESULT_MS} from './workspace'
import type {Asset,GuideMode,Run,Workspace,StudyMode} from './model'
import {generationLocations,intersects,placeCopiedGroup,type Point} from './board-geometry'
import {imageBatches,withImageBatches} from './image-submissions.js'

type Layer = {id:string; mode:'edit'|'review'; origin?:DOMRect; initialLayer?:'area'|'sketch'}
const message = (error:unknown)=>error instanceof Error?error.message:String(error)

function draftKey(w:Workspace,contractVersion:number|null=BATCH_PLAN_CONTRACT_VERSION) {
  return JSON.stringify({...(contractVersion===null?{}:{contractVersion}),prompt:w.prompt,blocks:linkedPromptBlocks(w.promptBlockIds,w.annotations),
    settings:w.settings,mode:w.studyMode,variation:w.variationAxis,
    target:w.target,attachments:w.attachments,references:w.referenceDirections,guideMode:w.guideMode,
    guide:w.target?w.guides[w.target]:[],rules:effectiveRules(w.styleStore)})
}

function withoutAttachments(workspace:Workspace,ids:ReadonlySet<string>):Workspace {
  return {
    ...workspace,
    attachments:workspace.attachments.filter((id)=>!ids.has(id)),
    ...(workspace.target!==null&&ids.has(workspace.target)?{target:null,guideMode:'whole'}:{}),
  }
}

function activeImageBatch(workspace:Workspace,runs:Run[],submissions:Submission[]):string[] {
  const pending=new Set([...runs,...submissions].filter(run=>run.status==='pending').map(run=>run.id))
  if (!pending.size) return []
  const current=workspace.pendingSubmission?.ids
  if (current?.some(id=>pending.has(id))) return current
  const latest=Object.keys(workspace.runBriefs??{}).findLast(id=>pending.has(id))??Array.from(pending).at(-1)!
  const recent=imageBatches(workspace).find(batch=>batch.ids.includes(latest))
  if (recent) return recent.ids
  const batch=workspace.runBriefs?.[latest]?.batchId
  if (!batch) return [latest]
  return Object.entries(workspace.runBriefs??{}).flatMap(([id,brief])=>brief.batchId===batch?[id]:[])
}

type Props = {
  session:BoardSession
  catalogue:BoardList
  focusWorkspace:boolean
  onBoardSelect:(id:string)=>Promise<void>
  onBoardCreate:(name:string)=>Promise<void>
  onBoardRename:(id:string,name:string)=>Promise<void>
  onBoardSetArchived:(id:string,archived:boolean)=>Promise<void>
}

export function App({session,catalogue,focusWorkspace,onBoardSelect,onBoardCreate,onBoardRename,onBoardSetArchived}:Props) {
  const {boot,workspace:w,projectVersion,saveError,submissions,imageSubmissions,acceptingImageSubmission,
    stoppingImageIds,metaphorStatus} = useSyncExternalStore(session.subscribe,session.snapshot)
  const {client,setBoot,setWorkspace,refresh} = session
  const [metaphorMode,setMetaphorMode] = useState(false)
  const [metaphorSelection,setMetaphorSelection] = useState<string|null>(null)
  const [articleInput,setArticleInput] = useState<string|null>(null)
  const [articleStatus,setArticleStatus] = useState<{busy?:boolean;error?:string}>({})
  const articleLock = useRef(false)
  const [layer,setLayer] = useState<Layer|null>(null)
  const [details,setDetails] = useState<string|null>(null)
  const [projectToOpen,setProjectToOpen] = useState<File|null>(null)
  const [imageToRename,setImageToRename] = useState<{id:string;name:string;trigger:HTMLButtonElement}|null>(null)
  const [highlight,setHighlight] = useState<string|null>(null)
  const [notice,setNotice] = useState('')
  const [clipboardNotice,setClipboardNotice] = useState<{id:number;text:string}|null>(null)
  const [error,setError] = useState('')
  const clipboardFallback = useRef<{kind:'copy'|'cut';timer:number}|null>(null)
  const [unavailableBatch,setUnavailableBatch] = useState<string>()
  const [dragging,setDragging] = useState(false)
  const [showReferences,setShowReferences] = useState(false)
  const [showPins,setShowPins] = useState(false)
  const [sentBatch,setSentBatch] = useState<string>()
  const pinsButton = useRef<HTMLButtonElement>(null)
  const [now,setNow] = useState(()=>Date.now())
  const referencesButton = useRef<HTMLButtonElement>(null)
  const board = useRef<BoardHandle>(null)
  const metaphors=metaphorActions(session,()=>board.current?.placement())
  const selectedMark=w.annotations.find(mark=>mark.id===metaphorSelection)??(metaphorSelection
    ? w.annotations.find(mark=>mark.metaphor?.dismissedOptions&&Object.hasOwn(mark.metaphor.dismissedOptions,metaphorSelection))
    : undefined)
  const selectedMetaphor=selectedMark?.metaphor
  const selectedMetaphorId=selectedMark?.id
  const draft=w.metaphorDraft??{context:''}
  const metaphorSource=w.annotations.find(mark=>mark.id===selectedMetaphor?.briefId&&mark.metaphor?.kind==='brief')
  const context=selectedMetaphor?.context??draft.context
  const draftBrief=w.annotations.find(mark=>mark.id===draft.briefId&&mark.metaphor?.kind==='brief'&&mark.metaphor.context===context)
  const shownId=selectedMetaphor ? selectedMetaphorId : draftBrief?.id
  const shownStatus=shownId ? metaphorStatus[shownId] : undefined
  const shownMetaphor=selectedMetaphor??draftBrief?.metaphor
  const matchingOptions=shownId?w.annotations.filter(mark=>mark.metaphor?.kind==='option'&&mark.metaphor.briefId===shownId):[]
  const canAppend=shownMetaphor?.kind==='brief'&&briefExplored(shownMetaphor,matchingOptions.length)
  const frame = useRef<HTMLElement>(null)
  const files = useRef<HTMLInputElement>(null)
  const projectFile = useRef<HTMLInputElement>(null)
  const {assets,runs} = boot
  const sending=!!acceptingImageSubmission
  const sent=!!sentBatch
  const fingerprint=draftKey(w)
  const stopIds=stoppingImageIds??acceptingImageSubmission?.ids??activeImageBatch(w,runs,submissions)
  const savedBatches=imageBatches(w)
  const fingerprints=new Set(savedBatches.length?[fingerprint,...[3,2,1,null].map(version=>draftKey(w,version))]:[])
  const matchingBatches=savedBatches.filter(batch=>fingerprints.has(batch.fingerprint))
  const submittingBatchIds=new Set(imageSubmissions.map(submission=>submission.ids[0]))
  // A second Send during submission starts a fresh round. A fully submitted
  // round cannot hide an earlier interrupted round with the same draft.
  const latestMatch=matchingBatches.at(-1)
  const matchingBatch=latestMatch && !submittingBatchIds.has(latestMatch.ids[0]) ? matchingBatches.findLast(batch=>
    !submittingBatchIds.has(batch.ids[0])&&(batch.recoveryOnly||batch.ids.some(id=>!runs.some(run=>run.id===id)))) : undefined
  const recoveryUnavailable=!!matchingBatch && matchingBatch.ids[0]===unavailableBatch
  const deletedIds = new Set(w.deletedImageIds)

  const patch = (update:Partial<Workspace> & Pick<BoardPatch,'markPoints'|'markChanges'>)=>setWorkspace((prev)=>{
    const {markPoints,markChanges,...workspaceUpdate}=update
    const next={...prev,...workspaceUpdate}
    if(markPoints) next.annotations=prev.annotations.map(mark=>markPoints[mark.id]?{...mark,points:markPoints[mark.id]}:mark)
    if(markChanges) {
      const remaining=new Map(markChanges)
      next.annotations=next.annotations.flatMap(mark=>{
        if(!remaining.has(mark.id))return [mark]
        const changed=remaining.get(mark.id)
        remaining.delete(mark.id)
        return changed?[changed.mark]:[]
      })
      const additions=[...remaining.values()].filter(change=>change!==null).sort((a,b)=>a.index-b.index)
      for(const {mark,index} of additions)next.annotations.splice(index,0,mark)
    }
    if ((update.annotations||markChanges) && next.promptBlockIds?.length) {
      next.promptBlockIds=linkedPromptBlocks(next.promptBlockIds,next.annotations).map(block=>block.id)
    }
    return next
  })
  const promptBlocks=useMemo(()=>linkedPromptBlocks(w.promptBlockIds,w.annotations),[w.promptBlockIds,w.annotations])
  const composedPrompt=[...promptBlocks.map(block=>block.text),w.prompt.trim()].filter(Boolean).join('\n\n')
  const selected = w.target ? [w.target,...w.attachments.filter((x)=>x!==w.target)] : w.attachments
  const items = useMemo(()=>itemsFor(w,assets,runs,boot.demo,now),[w,assets,runs,boot.demo,now])
  const positions = useMemo(()=>candidatePositions(runs,assets,w.positions),[runs,assets,w.positions])
  const image = (id:string|null)=>assets.find((a)=>a.id===id)
  const references = (w.referenceIds ?? []).flatMap((id)=>image(id) ?? [])
  const canvasIds = items.filter((item)=>!deletedIds.has(item.id)).map((item)=>item.id)
  const studyMode=w.studyMode ?? 'illustration'
  const regionalEdit=!!w.target && w.guideMode==='mask'
  const suggestedVariation=suggestVariation(composedPrompt,!!w.target)
  const variation=w.variationAxis??suggestedVariation
  const pauseStyle=studyMode!=='composition' && (studyMode!=='illustration' ||
    (!regionalEdit && Number(w.settings.count)>1 && variation!=='composition' && variation!=='freeform'))
  const rules = styleRulesForStudy(pauseStyle ? [] : effectiveRules(w.styleStore),studyMode)
  const style = activeStyle(w.styleStore)
  const studyPreviews=studyDraft({prompt:composedPrompt,settings:w.settings,mode:studyMode,
    inputs:selected.flatMap(id=>image(id)??[]),guideMode:w.guideMode,variation})
  const needsPlan=studyPreviews.length>1
  const missingReferences=missingImageMentions(composedPrompt,selected).length>0
  const userBrief=resolveImageMentions(composedPrompt,selected.flatMap(id=>image(id)??[]))
  const promptLength=needsPlan ? userBrief.length : studyPreviews[0].prompt.trim().length
  const promptLimit=needsPlan ? MAX_BATCH_BRIEF_LENGTH : MAX_RUN_PROMPT_LENGTH
  const partial=matchingBatch?.ids.length===studyPreviews.length && matchingBatch.ids.some(id=>!runs.some(run=>run.id===id))
  const recoverPlanOnly=partial && (matchingBatch.fingerprint!==fingerprint ||
    matchingBatch.ids.some(id=>runs.some(run=>run.id===id)))
  const checkingSavedBatch=!recoveryUnavailable && (matchingBatch?.recoveryOnly || (needsPlan && recoverPlanOnly))
  const lengthNotice=!checkingSavedBatch && promptLength>promptLimit ? `Use up to ${promptLimit.toLocaleString()} characters in the prompt.` : ''
  const hasLiteralBrief=hasPromptText(composedPrompt)
  const imageDirectedStudy=selected.length>0 && (studyMode!=='illustration' || (!!w.target && w.guideMode==='markup'))
  const canSend=!missingReferences && !lengthNotice && !sending && !stoppingImageIds && !sent &&
    (studyMode==='illustration' || studyMode==='composition' || !!w.target) &&
    (needsPlan ? hasLiteralBrief : !!studyPreviews[0].prompt.trim() && (hasLiteralBrief || imageDirectedStudy))
  const parts = promptParts({prompt:studyPreviews[0].prompt,inputs:selected.flatMap((id)=>image(id)??[]),target:w.target,
    guideMode:w.guideMode,rules,styleName:style?.name})
  const layerImage = layer && image(layer.id)
  const layerRun = layer && runs.find((r)=>r.candidates.some((c)=>c.id===layer.id))
  const candidate = layerRun?.candidates.find((c)=>c.id===layer?.id)
  const retried = new Set(runs.flatMap((r)=>r.retriedFrom??[]))
  const deletedRunIds = new Set(w.deletedRunIds)
  const canvasRuns = runs.filter((r)=>r.status!=='done'&&r.status!=='stopped'&&!r.candidates.length&&!retried.has(r.id)&&!deletedRunIds.has(r.id))
  const busy = submissions.some(job=>job.status==='pending') || runs.some((r)=>r.status==='pending'||r.candidates.some((c)=>c.reviewStatus==='pending'))

  useEffect(()=>{
    if (!sentBatch) return
    const timer=window.setTimeout(()=>setSentBatch(current=>current===sentBatch?undefined:current),2200)
    return ()=>window.clearTimeout(timer)
  },[sentBatch])

  useEffect(()=>{
    if (!clipboardNotice) return
    const timer=window.setTimeout(()=>setClipboardNotice(current=>current?.id===clipboardNotice.id?null:current),2200)
    return ()=>window.clearTimeout(timer)
  },[clipboardNotice])

  useEffect(()=>()=>{
    if (clipboardFallback.current) {
      window.clearTimeout(clipboardFallback.current.timer)
      clipboardFallback.current=null
    }
  },[])

  useEffect(()=>{
    void refresh().catch((err)=>setError(message(err)))
  },[refresh])

  useEffect(()=>{
    if (!busy) return
    const timer=window.setInterval(()=>void refresh().catch(()=>{}),700)
    return ()=>window.clearInterval(timer)
  },[busy,refresh])

  useEffect(()=>{
    const current=Date.now()
    let nextDelay=Infinity
    for (const run of runs) {
      for (const item of run.candidates) {
        if (item.seen) continue
        const remaining=NEW_RESULT_MS-candidateAgeMs(item,run,current)
        if (remaining>0 && remaining<nextDelay) nextDelay=remaining
      }
    }
    if (!Number.isFinite(nextDelay)) return
    const timer=window.setTimeout(()=>setNow(Date.now()),nextDelay+50)
    return ()=>window.clearTimeout(timer)
  },[runs,now])

  async function importArticle() {
    if(!articleInput?.trim()||articleLock.current)return
    articleLock.current=true
    setArticleStatus({busy:true})
    try {
      const {text,...article}=await client.importArticle(articleInput.trim())
      if(session.snapshot().projectVersion!==projectVersion)return
      const previous=session.snapshot().workspace.metaphorDraft
      const context=[previous?.context,text].filter(Boolean).join('\n\n')
      if(context.length>100000)throw new Error('The article and your notes exceed the brief limit. Shorten your notes and try again.')
      patch({metaphorDraft:{...previous,context,article}})
      setArticleInput(null)
      setArticleStatus({})
    } catch(error) {
      if(session.snapshot().projectVersion===projectVersion)setArticleStatus({error:message(error)})
    } finally {
      articleLock.current=false
    }
  }

  function selectMetaphor(id:string|null) {
    setMetaphorMode(true);setMetaphorSelection(id)
    requestAnimationFrame(()=>{
      const field=frame.current?.querySelector<HTMLTextAreaElement>('#metaphor-input')
      const focusable=field?.disabled?frame.current?.querySelector<HTMLInputElement>('.metaphor-composer-heading input:not(:disabled)'):field
      focusable?.focus({preventScroll:true})
    })
  }

  function attachMany(ids:string[]) {
    const additions=ids.filter((id)=>!selected.includes(id))
    const available=8-selected.length
    const accepted=additions.slice(0,available)
    if (accepted.length) {
      patch({attachments:[...w.attachments,...accepted]})
      setMetaphorMode(false)
    }
    setNotice(additions.length>available?`Eight images at most. Remove one to add ${image(additions[available])?.name ?? 'another image'}.`:'')
  }
  function clearIllustration() {
    if (layer?.mode==='edit') closeLayer()
    patch({prompt:'',attachments:[],target:null,guideMode:'whole',promptBlockIds:[],referenceDirections:{}})
    setHighlight(null)
    setNotice('')
  }
  function clearMetaphor() {
    if (selectedMetaphor?.kind==='option' && metaphorSelection) {
      metaphors.edit(metaphorSelection,{feedback:''})
    } else if (!selectedMetaphor) {
      patch({metaphorDraft:{context:''}})
      setArticleInput(null)
      setArticleStatus({})
    }
  }
  function remove(id:string) { detachMany([id]) }
  function detachMany(ids:string[]) {
    const removed=new Set(ids)
    if (layer?.mode==='edit' && removed.has(layer.id)) closeLayer()
    setWorkspace((prev)=>withoutAttachments(prev,removed))
    setNotice('')
  }
  function removePromptBlock(id:string) {
    setWorkspace(prev=>({...prev,promptBlockIds:prev.promptBlockIds?.filter(link=>link!==id)}))
  }
  function togglePromptBlock(id:string) {
    if (!w.promptBlockIds?.includes(id)) setMetaphorMode(false)
    setWorkspace(prev=>{
      const links=prev.promptBlockIds??[]
      return {...prev,promptBlockIds:links.includes(id)?links.filter(link=>link!==id):[...links,id]}
    })
  }
  function deleteSelection(ids:string[],markIds:string[]) {
    const removedIds = new Set(ids)
    const previous = session.snapshot().workspace
    const deletion=markIds.length?metaphors.deleteMarks(markIds):undefined
    if(metaphorSelection&&markIds.includes(metaphorSelection))setMetaphorSelection(
      metaphorSource&&!markIds.includes(metaphorSource.id)?metaphorSource.id:null)
    let promptBeforeDelete = w.prompt
    let promptAfterDelete = w.prompt
    const removeImages = () => {
      if(!ids.length)return
      promptBeforeDelete=session.snapshot().workspace.prompt
      setWorkspace((prev)=>({
        ...withoutAttachments(prev,removedIds),
        ...(prev.active && removedIds.has(prev.active)?{active:null}:{}),
        deletedImageIds:[...new Set([...(prev.deletedImageIds ?? []),...ids])],
      }))
      promptAfterDelete=session.snapshot().workspace.prompt
      setHighlight(null)
      setNotice('')
    }
    const restoreImages = () => setWorkspace((prev)=>{
      const restoredIds = new Set(prev.deletedImageIds?.filter((id)=>removedIds.has(id)))
      if (!restoredIds.size) return prev
      const attachments = [...prev.attachments]
      let {target,guideMode} = prev
      if (target===null && previous.target!==null && restoredIds.has(previous.target) && attachments.length<8) {
        target=previous.target
        guideMode=previous.guideMode
      }
      for (const [index,id] of previous.attachments.entries()) {
        if (restoredIds.has(id) && id!==target && !attachments.includes(id) && attachments.length+Number(target!==null)<8) {
          attachments.splice(index,0,id)
        }
      }
      const active = prev.active ?? (previous.active!==null && restoredIds.has(previous.active)
        && (previous.active===target || attachments.includes(previous.active)) ? previous.active : null)
      return {
        ...prev,attachments,target,guideMode,active,
        prompt:prev.prompt===promptAfterDelete?promptBeforeDelete:prev.prompt,
        deletedImageIds:prev.deletedImageIds?.filter((id)=>!restoredIds.has(id)),
      }
    })
    removeImages()
    return {
      undo:()=>{deletion?.undo();restoreImages()},
      redo:()=>{deletion?.redo();removeImages()},
    }
  }
  function deleteMetaphor() {
    if(!metaphorSelection||selectedMetaphor?.kind!=='option')return
    session.history.record(deleteSelection([], [metaphorSelection]))
    selectMetaphor(metaphorSource?.id??null)
  }
  function deleteRun(id:string) {
    const redo = () => setWorkspace((prev)=>({...prev,deletedRunIds:[...new Set([...(prev.deletedRunIds ?? []),id])]}))
    const undo = () => setWorkspace((prev)=>({...prev,deletedRunIds:prev.deletedRunIds?.filter((runId)=>runId!==id)}))
    redo()
    return {undo,redo}
  }
  function open(id:string,mode:Layer['mode'],initialLayer?:'area'|'sketch') {
    const node=frame.current?.querySelector<HTMLElement>(`.tile[data-id="${CSS.escape(id)}"]`)
    setLayer({id,mode,initialLayer,origin:node?.getBoundingClientRect()})
    setDetails(null)
    setMetaphorMode(false)
    if (mode==='edit') {
      if (!selected.includes(id) && selected.length===8) {
        setLayer(null); setNotice('Eight images at most. Remove one to edit this image.'); return
      }
      const guides=w.guides[id]??[]
      const current=guides.filter((g)=>!g.erase).at(-1)
      const attachments=w.attachments.filter(reference=>reference!==id)
      if (w.target && w.target!==id && missingImageMentions(composedPrompt,attachments).includes(w.target)) {
        attachments.unshift(w.target)
      }
      patch({target:id,guideMode:id===w.target?w.guideMode:current?.layer==='area'?'mask':current?'markup':'whole',
        attachments,active:null,
        ...(studyMode==='composition'?{studyMode:'illustration'}:{})})
    } else {
      const run=runs.find((r)=>r.candidates.some((c)=>c.id===id))
      if (run) void client.candidate(run.id,id,{kind:'seen'}).then(refresh).catch((e)=>setError(message(e)))
    }
  }
  function closeLayer() {
    if (!layer) return
    const {mode,id}=layer
    setLayer(null)
    requestAnimationFrame(()=>{
      if (mode==='edit') frame.current?.querySelector<HTMLElement>('#prompt')?.focus({preventScroll:true})
      else board.current?.focusImage(id)
    })
  }

  async function upload(batch:File[],onError:(error:string)=>void=setError) {
    const result:Asset[]=[]
    const failures:string[]=[]
    for (const file of batch) {
      try { result.push(await client.upload(file)) }
      catch (err) { failures.push(`${file.name}: ${message(err)}`) }
    }
    setBoot((prev)=>({...prev,assets:[...prev.assets.filter((a)=>!result.some((b)=>a.id===b.id)),...result]}))
    if (failures.length) onError(failures.join(' '))
    return result
  }
  function addToCanvas(assets:Asset[],positions:Workspace['positions'],attach=false) {
    const ids=assets.map((asset)=>asset.id)
    const placed=new Set(ids)
    const previous=session.snapshot().workspace
    const newIds=ids.filter((id)=>!previous.imageIds.includes(id) && !items.some((item)=>item.id===id))
    const added=new Set(newIds)
    const restoredTombstones=previous.deletedImageIds?.filter((id)=>placed.has(id)) ?? []
    const previousPositions=Object.fromEntries(ids.map((id)=>[id,previous.positions[id]]))
    const previousInputs={target:previous.target,guideMode:previous.guideMode,attachments:previous.attachments,active:previous.active}

    let promptBeforePlacement=previous.prompt
    const redo=()=>setWorkspace((prev)=>{
      promptBeforePlacement=prev.prompt
      return {
        ...prev,
        imageIds:[...prev.imageIds,...newIds.filter((id)=>!prev.imageIds.includes(id))],
        deletedImageIds:prev.deletedImageIds?.filter((id)=>!placed.has(id)),
        positions:{...prev.positions,...positions},
        ...(attach?{target:null,guideMode:'whole',attachments:ids,active:ids.at(-1)!}:{}),
      }
    })
    const undo=()=>setWorkspace((prev)=>{
      const restored={...prev.positions}
      for (const id of ids) {
        if (previousPositions[id]) restored[id]=previousPositions[id]
        else delete restored[id]
      }
      const removedInputs=new Set(ids.filter((id)=>!prev.referenceIds?.includes(id)))
      const inputsUnchanged=attach && prev.target===null && prev.attachments.length===ids.length
        && prev.attachments.every((id,index)=>id===ids[index])
      const prePlacementInputs=new Set(previousInputs.attachments)
      if (previousInputs.target) prePlacementInputs.add(previousInputs.target)
      const restorePrompt=inputsUnchanged &&
        keepAttachedMentions(prev.prompt,prePlacementInputs).trim()===keepAttachedMentions(promptBeforePlacement,new Set(ids)).trim()
      return {
        ...withoutAttachments(prev,removedInputs),
        ...(restorePrompt?{prompt:promptBeforePlacement}:{}),
        imageIds:prev.imageIds.filter((id)=>!added.has(id)),
        positions:restored,
        deletedImageIds:restoredTombstones.length
          ? [...new Set([...(prev.deletedImageIds ?? []),...restoredTombstones])]
          : prev.deletedImageIds,
        ...(inputsUnchanged?previousInputs:prev.active&&added.has(prev.active)?{active:null}:{}),
      }
    })
    redo()
    session.history.record({undo,redo})
  }

  async function importBoard(batch:File[],at?:Point,attach=false) {
    if (!batch.length) return
    const origin=at??board.current?.center()??{x:48,y:72}
    const occupied=board.current?.placement().obstacles??[]
    const importTrigger=document.activeElement?.closest('button.import,button.empty-import')
    try {
      await session.runAssetImport(async()=>{
        const added=await upload(batch)
        const current=session.snapshot()
        if (!added.length || current.projectVersion!==projectVersion) return
        const deleted=new Set(current.workspace.deletedImageIds)
        const visible=new Set([
          ...current.boot.assets.map(asset=>asset.id),
          ...current.submissions.filter(job=>job.status==='pending').map(job=>job.id),
          ...current.boot.runs.filter(run=>run.status==='pending'&&!run.candidates.length).map(run=>run.id),
        ])
        const occupiedPositions=Object.entries(current.workspace.positions).flatMap(([id,rect])=>visible.has(id)&&!deleted.has(id)?[rect]:[])
        const focusCanvas=importTrigger && importTrigger===document.activeElement
        addToCanvas(added,importPositions(added,origin,[...occupied,...occupiedPositions]),attach)
        if (focusCanvas) board.current?.focus()
      })
    } catch (err) { setError(message(err)) }
  }
  async function uploadReferences(batch:File[]) {
    await session.runAssetImport(async()=>{
      let failure = ''
      const added = await upload(batch,(text)=>{failure=text})
      if (added.length) setWorkspace((prev)=>({
        ...prev,referenceIds:[...(prev.referenceIds ?? []),...added.map((asset)=>asset.id)],
      }))
      if (failure) throw new Error(failure)
    })
  }

  function placeReference(id:string) {
    const asset = image(id)
    if (!asset || canvasIds.includes(id)) return
    const origin = board.current?.center() ?? {x:48,y:72}
    const occupied = canvasIds.flatMap((imageId)=>board.current?.getImageRect(imageId) ?? [])
    addToCanvas([asset],importPositions([asset],origin,occupied))
    setShowReferences(false)
    requestAnimationFrame(()=>board.current?.focusImage(id))
  }

  function removeReference(id:string) {
    setWorkspace((prev)=>({
      ...(canvasIds.includes(id) ? prev : withoutAttachments(prev,new Set([id]))),
      referenceIds:prev.referenceIds?.filter((imageId)=>imageId!==id),
    }))
  }

  function showRenameImage(id:string,trigger:HTMLButtonElement) {
    const asset=image(id)
    if (asset) setImageToRename({id,name:asset.name,trigger})
  }

  async function renameImage(id:string,name:string) {
    const renamed=await client.renameAsset(id,name)
    setBoot((prev)=>({...prev,assets:prev.assets.map((asset)=>asset.id===id?renamed:asset)}))
  }

  function flashClipboard(text:string) {
    setClipboardNotice({id:Date.now()+Math.random(),text})
  }

  function copyOrCutSelectedImages(mode:'copy'|'cut',clipboardData:DataTransfer|null):boolean {
    const selectedImages=board.current?.getSelectedImages()??[]
    if (!selectedImages.length) return false
    const payload:CharcoalImageClipboard={
      version:1,
      sourceBoardId:client.boardId,
      items:selectedImages.map(({id,name,rect})=>({assetId:id,name,rect})),
      copiedAt:Date.now(),
    }
    writeInternalClipboard(payload)
    if (clipboardData) {
      try { clipboardData.setData(CHARCOAL_CLIPBOARD_MIME,serializeCharcoalClipboard(payload)) }
      catch { /* Some browsers restrict custom MIME writes on clipboardData. */ }
    }
    if (mode==='cut') {
      session.history.record(deleteSelection(selectedImages.map(item=>item.id),[]))
      board.current?.clearSelection()
    }
    const verb=mode==='cut'?'Cut':'Copied'
    flashClipboard(selectedImages.length===1?`${verb} 1 image`:`${verb} ${selectedImages.length} images`)
    return true
  }

  async function pasteCharcoalImages(payload:CharcoalImageClipboard) {
    if (!payload.items.length) return
    const sameBoard=payload.sourceBoardId===client.boardId
    try {
      await session.runAssetImport(async()=>{
        const copied=await client.copyAssets(payload.sourceBoardId,payload.items.map(item=>item.assetId))
        const current=session.snapshot()
        if (!copied.length || current.projectVersion!==projectVersion) return
        setBoot((prev)=>({...prev,assets:[...prev.assets.filter((a)=>!copied.some((b)=>a.id===b.id)),...copied]}))
        const placement=board.current?.placement()
        const view=placement?.view??{x:72,y:52,width:640,height:460}
        const deleted=new Set(current.workspace.deletedImageIds)
        const visible=new Set([
          ...current.boot.assets.map(asset=>asset.id),
          ...current.submissions.filter(job=>job.status==='pending').map(job=>job.id),
          ...current.boot.runs.filter(run=>run.status==='pending'&&!run.candidates.length).map(run=>run.id),
        ])
        const occupiedPositions=Object.entries(current.workspace.positions).flatMap(([id,rect])=>visible.has(id)&&!deleted.has(id)?[rect]:[])
        const occupied=[...(placement?.obstacles??[]),...occupiedPositions,...current.workspace.annotations.map(markRect)]
        const placedRects=placeCopiedGroup(payload.items.map(item=>item.rect),occupied,view,sameBoard)
        const positions=Object.fromEntries(copied.map((asset,index)=>[asset.id,placedRects[index]]))
        addToCanvas(copied,positions)
        board.current?.selectImages(copied.map(asset=>asset.id))
        flashClipboard(copied.length===1?'Pasted 1 image':`Pasted ${copied.length} images`)
      })
    } catch (err) { setError(message(err)) }
  }

  useEffect(()=>{
    const clearFallback=()=>{
      if (clipboardFallback.current) {
        window.clearTimeout(clipboardFallback.current.timer)
        clipboardFallback.current=null
      }
    }
    const hasOpenOverlay=()=>Boolean(
      layer||details||projectToOpen||imageToRename||showReferences||showPins||
      document.querySelector('dialog[open], [role="dialog"]:not([hidden]), [role="menu"]:not([hidden]), .pop:not([hidden]), #workspace-menu, .board-menu, .sx-pop')
    )
    const canUseCanvasClipboard=(target:EventTarget|null)=>
      !hasOpenOverlay()&&!isEditableElement(target)&&!isEditableElement(document.activeElement)&&!hasActiveTextSelection()

    const key=(e:KeyboardEvent)=>{
      if (e.key==='Tab') delete document.documentElement.dataset.modality
      if (e.key==='Escape'&&!e.defaultPrevented&&!details&&!projectToOpen&&!imageToRename&&!frame.current?.querySelector('.pop:not([hidden])')) {
        if (!frame.current?.querySelector('#workspace-menu')) closeLayer()
        return
      }
      if (e.defaultPrevented||e.repeat||e.altKey||e.shiftKey||!(e.metaKey||e.ctrlKey)) return
      const pressed=e.key.toLowerCase()
      if (pressed!=='c'&&pressed!=='x'&&pressed!=='v') return
      if (!canUseCanvasClipboard(e.target)) return

      const apple=isApplePlatform()
      const isNativeChord=apple?(e.metaKey&&!e.ctrlKey):(e.ctrlKey&&!e.metaKey)
      const isAlternateChord=apple?(e.ctrlKey&&!e.metaKey):(e.metaKey&&!e.ctrlKey)

      if (isAlternateChord) {
        if (pressed==='c'||pressed==='x') {
          if (copyOrCutSelectedImages(pressed==='x'?'cut':'copy',null)) e.preventDefault()
        } else {
          const internal=readInternalClipboard()
          if (internal?.items.length) {
            e.preventDefault()
            void pasteCharcoalImages(internal)
          }
        }
        return
      }

      if (isNativeChord&&(pressed==='c'||pressed==='x')) {
        if (!(board.current?.getSelectedImages().length??0)) return
        clearFallback()
        const kind=pressed==='x'?'cut':'copy'
        clipboardFallback.current={
          kind,
          timer:window.setTimeout(()=>{
            clipboardFallback.current=null
            if (canUseCanvasClipboard(document.activeElement)) copyOrCutSelectedImages(kind,null)
          },25),
        }
      }
    }
    const handleCopyOrCut=(mode:'copy'|'cut')=>(e:ClipboardEvent)=>{
      clearFallback()
      if (!canUseCanvasClipboard(e.target)) return
      if (copyOrCutSelectedImages(mode,e.clipboardData)) e.preventDefault()
    }
    const copy=handleCopyOrCut('copy')
    const cut=handleCopyOrCut('cut')
    const paste=(e:ClipboardEvent)=>{
      if (projectToOpen||imageToRename||layer||details) return
      const decision=resolveNativePaste(e.clipboardData,document.activeElement,readInternalClipboard(),canUseCanvasClipboard(e.target))
      if (decision.kind==='charcoal') {
        e.preventDefault()
        void pasteCharcoalImages(decision.payload)
      } else if (decision.kind==='files') {
        e.preventDefault()
        void importBoard(decision.files)
      }
    }
    window.addEventListener('keydown',key)
    window.addEventListener('copy',copy)
    window.addEventListener('cut',cut)
    window.addEventListener('paste',paste)
    return ()=>{
      window.removeEventListener('keydown',key)
      window.removeEventListener('copy',copy)
      window.removeEventListener('cut',cut)
      window.removeEventListener('paste',paste)
    }
  })
  async function send(startFresh=false) {
    if (!canSend || recoveryUnavailable!==startFresh) return
    const startPlacement=board.current?.placement()
    const previous=startFresh?undefined:matchingBatch
    if(previous?.recoveryOnly) {
      // Import already reconciled durable results. A missing image may still
      // have been charged on the source board, even for a single-image batch.
      setUnavailableBatch(previous.ids[0])
      return
    }
    const batch=previous && partial ? previous : {fingerprint,ids:studyPreviews.map(()=>crypto.randomUUID()),studyMode}
    const submissionIds=batch.ids
    const recoveryOnly=!startFresh && recoverPlanOnly
    const attempt=session.startImageSubmission(submissionIds)
    if(!attempt)return
    const batchId=submissionIds[0]
    const clearReceipt=()=>setSentBatch(current=>current===batchId?undefined:current)
    const currentDraft=()=>{
      const current=session.snapshot().workspace
      return current.pendingSubmission?.ids[0]===batchId && draftKey(current)===fingerprint
    }
    setError('')
    setSentBatch(batchId)
    try {
      const target=image(w.target)
      const guide=target?w.guides[target.id]??[]:[]
      const guideMode=target?w.guideMode:'whole'
      const saved=!pauseStyle&&style&&saveStyleVersion(style)
      const snapshot=saved?{name:saved.name,version:saved.version,rules}:null
      if (saved && saved!==style) setWorkspace((prev)=>({
        ...prev,styleStore:{...prev.styleStore,styles:prev.styleStore.styles.map((s)=>s.id===saved.id?saved:s)},
      }))
      const inputRects=selected.flatMap((id)=>board.current?.getImageRect(id)??[])
      const view=startPlacement?.view??{x:72,y:52,width:640,height:460}
      const [px,py]=SIZES[w.settings.size].split('x').map(Number)
      const sourceRect=inputRects.find(rect=>intersects(rect,view))
      const aspect=target&&guideMode!=='whole'?target.height/target.width:py/px
      const width=Math.max(1,Math.min(studyMode==='composition'?144:sourceRect?.width??176,view.width,view.height/aspect))
      const sizes=studyPreviews.map(()=>({width,height:width*aspect}))
      const occupied=[...(startPlacement?.obstacles??[]),...w.annotations.map(markRect)]
      const locations=generationLocations(sizes,occupied,view,sourceRect)
      const drafts=studyPreviews.map((_,index)=>({id:submissionIds[index],label:composedPrompt.slice(0,65),
        rect:w.positions[submissionIds[index]]??submissions.find(job=>job.id===submissionIds[index])?.rect??locations[index],
        status:'pending' as const}))
      const outstanding=drafts.filter(job=>!runs.some(run=>run.id===job.id))
      session.setSubmissions(previous=>[...previous.filter(job=>!submissionIds.includes(job.id)),...outstanding])
      setWorkspace(prev=>{
        const accepted=new Set(session.snapshot().boot.runs.map(run=>run.id))
        const earlier=imageBatches(prev).filter(item=>item.ids[0]!==batchId&&item.ids.some(id=>!accepted.has(id)))
        return withImageBatches({...prev,
          positions:{...prev.positions,...Object.fromEntries(outstanding.map(({id,rect})=>[id,rect]))},
          runBriefs:{...prev.runBriefs,...Object.fromEntries(outstanding.map(({id})=>[id,{prompt:composedPrompt,
            referenceDirections:w.referenceDirections??{},batchId}]))}},[...earlier,batch])
      })
      if (layer?.mode==='edit') closeLayer()
      // Paint the acknowledgement and placeholders before preparing large edit guides.
      await new Promise<void>(resolve=>{
        const fallback=setTimeout(resolve,50)
        requestAnimationFrame(()=>{clearTimeout(fallback);setTimeout(resolve,0)})
      })
      if (attempt.stopRequested) return
      await session.flush()
      if (attempt.stopRequested) return
      session.acceptImageSubmission(attempt)
      let guidePng:string|undefined
      if (target&&guideMode!=='whole') {
        const ctx=guideLayer(guide,guideMode==='mask'?'area':'sketch',target.width,target.height)
        if (guidePercent(ctx)===0) throw new Error(w.guideMode==='mask'?'Paint an edit area before sending.':'Draw a sketch before sending.')
        guidePng=ctx.canvas.toDataURL('image/png').split(',')[1]
      }
      const axis=regionalEdit?'freeform':studyAxis(studyMode,variation)
      const plan=!needsPlan?null:recoveryOnly?await client.recoverPlan(submissionIds[0]):await client.planCompositions({
        contractVersion:BATCH_PLAN_CONTRACT_VERSION,regionalEdit,id:submissionIds[0],count:studyPreviews.length,inputs:selected,userBrief,
        ...(axis==='composition'?{}:{axis}),
        prompt:[`Output format: ${w.settings.size} (${SIZES[w.settings.size]}). Compose every alternative within this aspect ratio.`,...(regionalEdit?['These are local edits around the painted area. Coordinate different ways to apply the requested local change; preserve the rest of the source composition.']:[]),...parts.map(part=>part.text)].join('\n')})
      if (attempt.stopRequested) return
      if (needsPlan && !plan) {
        if (currentDraft()) setUnavailableBatch(batchId)
        session.setSubmissions(previous=>previous.filter(job=>!submissionIds.includes(job.id)))
        clearReceipt()
        return
      }
      for (const [index,study] of studyPreviews.entries()) {
        const id=submissionIds[index]
        const current=session.snapshot()
        if (current.boot.runs.some(run=>run.id===id)) continue
        const run=await client.submit({id,prompt:plan?renderComposition(study.prompt,plan,index,axis,studyMode):study.prompt,inputs:selected,target:w.target,
          guideMode,guide,guidePng,settings:study.settings,style:snapshot,rect:current.workspace.positions[id]??drafts[index].rect})
        if (attempt.stopRequested) return
        // Polling can observe an accepted or finished run before this response reaches the composer.
        setBoot(prev=>prev.runs.some(existing=>existing.id===run.id)?prev:{...prev,runs:[...prev.runs,run]})
        if ((run.status==='failed'||run.status==='uncertain')&&currentDraft()) setDetails(run.id)
      }
      // A new draft typed during submission should remain immediately sendable.
      if (!currentDraft()) return
      if (Object.keys(w.styleStore.overrides).length) setWorkspace(prev=>{
        if (prev.styleStore.overrides!==w.styleStore.overrides) return prev
        const next={...prev,styleStore:{...prev.styleStore,overrides:{}}}
        return prev.pendingSubmission?.ids[0]===batchId&&draftKey(prev)===fingerprint
          ? {...next,pendingSubmission:{...batch,fingerprint:draftKey(next)}} : next
      })
    } catch (err) {
      if (attempt.stopRequested) return
      const error=message(err)
      session.setSubmissions(previous=>previous.map(job=>submissionIds.includes(job.id)?{...job,status:'failed',error}:job))
      clearReceipt()
      if (currentDraft()) setError(error)
    }
    finally { session.endImageSubmission(attempt) }
  }

  async function stopImages() {
    const {imageSubmissions,stoppingImageIds}=session.snapshot()
    if (!stopIds.length||stoppingImageIds) return
    const attempt=imageSubmissions.find(submission=>submission.ids[0]===stopIds[0])
    if (attempt) attempt.stopRequested=true
    session.setStoppingImageIds(stopIds)
    setError('')
    try {
      const {runs:stopped}=await client.stopRuns(stopIds)
      const results=new Map(stopped.map(run=>[run.id,run]))
      setBoot(prev=>{
        const runs=prev.runs.map(run=>results.get(run.id)??run)
        const known=new Set(runs.map(run=>run.id))
        return {...prev,runs:[...runs,...stopped.filter(run=>!known.has(run.id))]}
      })
      session.setSubmissions(previous=>previous.filter(job=>!stopIds.includes(job.id)))
      setWorkspace(prev=>{
        const kept=new Set(session.snapshot().boot.runs.filter(run=>run.candidates.length).map(run=>run.id))
        const positions={...prev.positions}
        for (const id of stopIds) if (!kept.has(id)) delete positions[id]
        return withImageBatches({...prev,positions},imageBatches(prev).filter(batch=>batch.ids[0]!==stopIds[0]))
      })
      setSentBatch(current=>current===stopIds[0]?undefined:current)
      if (attempt) session.endImageSubmission(attempt)
      await refresh()
      await session.flush()
    } catch (err) {
      setError(message(err))
    } finally {
      session.setStoppingImageIds(null)
    }
  }

  function changeStudy(mode:StudyMode) {
    patch({studyMode:mode,...(mode==='composition'?{target:null,guideMode:'whole',attachments:selected}:{})})
  }
  function togglePin(id:string) {
    setWorkspace(prev=>({...prev,pinnedIds:prev.pinnedIds?.includes(id)
      ? prev.pinnedIds.filter(item=>item!==id) : [...(prev.pinnedIds??[]),id]}))
  }

  async function candidateAction(action:CandidateAction) {
    if (!layerRun||!candidate) return
    try { await client.candidate(layerRun.id,candidate.id,action); await refresh() }
    catch (err) { setError(message(err));throw err }
  }
  function revise(prompt:string) {
    if (!candidate||!layerRun) return
    const id=candidate.id
    const refs=layerRun.inputs.filter((a)=>a!==layerRun.target)
    const original=w.runBriefs?.[layerRun.id]
    const brief=prompt===layerRun.prompt&&original?original.prompt:prompt
    patch({target:id,guideMode:layerRun.guideMode,prompt:layerRun.target?brief.replaceAll(imageMention(layerRun.target),imageMention(id)):brief,
      referenceDirections:original?.referenceDirections??w.referenceDirections,promptBlockIds:[],attachments:refs.slice(0,7),
      guides:{...w.guides,[id]:layerRun.guide},active:null,studyMode:'illustration'})
    if (refs.length>7) setNotice('The revision has seven references plus its edit target. Remove a reference to restore the eighth.')
    setLayer(null);setMetaphorMode(false)
    requestAnimationFrame(()=>frame.current?.querySelector<HTMLElement>('#prompt')?.focus())
  }

  async function openProject(file:File) {
    board.current?.finishWheel()
    await session.openProject(file)
    setLayer(null);setDetails(null);setError('');setShowReferences(false);setMetaphorSelection(null);setMetaphorMode(false);setArticleInput(null);setArticleStatus({})
  }

  return <main className={`frame${dragging?' dropping':''}`} id="frame" ref={frame}
    onPointerDown={()=>{document.documentElement.dataset.modality='pointer'}}
    onDragOverCapture={(e)=>{if ((e.target as Element).closest('.reference-library')) setDragging(false)}}
    onDragOver={(e)=>{
      if (!e.dataTransfer.types.includes('Files')) return
      e.preventDefault()
      if (!projectToOpen&&!imageToRename) setDragging(true)
    }}
    onDragLeave={(e)=>{if (!e.currentTarget.contains(e.relatedTarget as Node))setDragging(false)}}
    onDrop={(e)=>{
      if (!e.dataTransfer.files.length) return
      e.preventDefault();setDragging(false)
      if (!projectToOpen&&!imageToRename) void importBoard(Array.from(e.dataTransfer.files),board.current?.clientToWorld(e.clientX,e.clientY))
    }}>
    <Board key={projectVersion} ref={board} history={session.history} items={items} positions={positions} savedPositions={w.positions} deletedImageIds={w.deletedImageIds}
      pinnedIds={w.pinnedIds} onTogglePin={togglePin}
      camera={w.camera} annotations={w.annotations}
      metaphorStatus={metaphorStatus} selectedMetaphor={metaphorMode?selectedMetaphorId??null:null} onSelectMetaphor={selectMetaphor}
      promptBlockIds={w.promptBlockIds} onTogglePromptBlock={togglePromptBlock}
      attachments={selected} active={w.active} target={w.target} highlighted={highlight} disabled={!!layer}
      jobs={[...canvasRuns.map((r)=>({
        id:r.id,label:r.label,status:r.status,rect:w.positions[r.id]??r.rect,onOpen:()=>setDetails(r.id),
        onDelete:r.status==='failed'||r.status==='uncertain'?()=>deleteRun(r.id):undefined,
      })),...submissions.filter(job=>!deletedRunIds.has(job.id)).map(job=>({...job,
        rect:w.positions[job.id]??job.rect,
        onOpen:()=>{if(job.error)setError(job.error)},
        onDelete:job.status==='failed'?()=>deleteRun(job.id):undefined,
      }))]}
      onChange={(p)=>patch(p)} onActive={(active)=>{patch({active});if(active)setMetaphorMode(false)}} onHighlight={setHighlight}
      onToggle={(id)=>selected.includes(id)?remove(id):attachMany([id])} onAttachMany={attachMany} onDetachMany={detachMany}
      onEdit={(id)=>open(id,'edit')} onDelete={deleteSelection} onReview={(id)=>open(id,'review')} onFlatten={(file,point)=>importBoard([file],point,true)}/>
    {items.every((item)=>deletedIds.has(item.id))&&!w.annotations.length&&!canvasRuns.length&&!submissions.length&&<button type="button" className="btn lead empty-import" onClick={()=>files.current?.click()}><Icon name="upload"/>Import images</button>}
    <div className="frame-navigation" inert={!!layer || undefined}>
      <button ref={referencesButton} className="btn" type="button" aria-haspopup="dialog"
        aria-expanded={showReferences} onClick={()=>{setShowReferences(!showReferences);setShowPins(false)}}>References</button>
      <button ref={pinsButton} className="btn" type="button" aria-haspopup="dialog"
        aria-expanded={showPins} onClick={()=>{setShowPins(!showPins);setShowReferences(false)}}>Pinned{w.pinnedIds?.length ? ` (${w.pinnedIds.length})` : ''}</button>
      <button className="btn lead import" type="button" onClick={()=>files.current?.click()} data-tip="Or drop images anywhere"><Icon name="upload"/>Import</button>
      <WorkspaceMenu catalogue={catalogue} focusOnMount={focusWorkspace}
        provider={boot.provider} sessionKey={Boolean(boot.sessionKey)}
        onSelect={(id)=>{board.current?.finishWheel();return onBoardSelect(id)}}
        onCreate={(name)=>{board.current?.finishWheel();return onBoardCreate(name)}} onRename={onBoardRename}
        onSetArchived={(id,archived)=>{board.current?.finishWheel();return onBoardSetArchived(id,archived)}}
        onSaveApiKey={async(apiKey)=>{
          const status=await providerCredentials.save(apiKey)
          setBoot((prev)=>({...prev,provider:status.provider,sessionKey:status.sessionKey}))
        }}
        onClearApiKey={async()=>{
          const status=await providerCredentials.clear()
          setBoot((prev)=>({...prev,provider:status.provider,sessionKey:status.sessionKey}))
        }}
        onRuns={()=>setDetails('all')} onOpenProject={()=>projectFile.current?.click()}
        onExport={()=>{
          board.current?.finishWheel()
          void session.flush().then(()=>{
            const link=document.createElement('a')
            link.href=client.exportUrl;link.download='charcoal-project.json';link.click()
          }).catch((err)=>setError(message(err)))
        }}/>
    </div>
    {showReferences && !layer && <ReferenceLibrary assets={references} attachedIds={selected} canvasIds={canvasIds}
      onUpload={uploadReferences} onAttach={(id)=>selected.includes(id)?remove(id):attachMany([id])}
      onPlace={placeReference} onRename={showRenameImage} onRemove={removeReference} onClose={()=>setShowReferences(false)} triggerRef={referencesButton}/>}
    {showPins && !layer && <PinnedImages assets={(w.pinnedIds??[]).flatMap(id=>image(id)??[])} onUnpin={togglePin}
      onRefine={id=>{setShowPins(false);open(id,'edit')}} onLocate={id=>{
        if (!canvasIds.includes(id)) placeReference(id)
        else board.current?.locate(id)
      }} onClose={()=>setShowPins(false)} triggerRef={pinsButton} />}
    <input type="file" ref={files} aria-label="Import images" accept="image/*" multiple hidden onChange={(e)=>{void importBoard(Array.from(e.target.files??[]));e.target.value=''}}/>
    <input type="file" ref={projectFile} aria-label="Open project" accept="application/json,.json" hidden onChange={(e)=>{
      const file=e.target.files?.[0]
      if (file) setProjectToOpen(file)
      e.target.value=''
    }}/>
    <Composer key={`composer-${projectVersion}`} onMode={setMetaphorMode} onClear={clearIllustration}
      metaphor={metaphorMode?{
        data:selectedMetaphor,context,status:shownStatus,optionCount:matchingOptions.length,
        canAppend,pendingRequest:!!shownMetaphor?.request,
        article:selectedMetaphor?selectedMetaphor.article:draft.article,
        articleImport:!selectedMetaphor?{input:articleInput,status:articleStatus,
          onInput:value=>{setArticleInput(value);setArticleStatus({})},
          onImport:()=>void importArticle()}:undefined,
        sourceAvailable:!!metaphorSource,hasPrompt:!!w.annotations.find(mark=>mark.id===selectedMetaphor?.promptId&&mark.kind==='prompt'),
        onContext:context=>selectedMetaphorId?metaphors.edit(selectedMetaphorId,{context}):patch({metaphorDraft:{...draft,context}}),
        onEdit:update=>{if(selectedMetaphorId)metaphors.edit(selectedMetaphorId,update)},
        onClear:clearMetaphor,
        onSubmit:()=>selectedMetaphorId?void metaphors.explore(selectedMetaphorId):metaphors.submitDraft(),
        onStop:()=>{if(shownId)void metaphors.stop(shownId)},
        onAdd:()=>{if(shownId)void metaphors.explore(shownId)},
        onRestart:()=>{if(shownId)void metaphors.explore(shownId,true)},
        onDelete:deleteMetaphor,
        onLocate:()=>{if(shownId)board.current?.locateGroup([shownId,...matchingOptions.map(mark=>mark.id)])},
        onDraft:()=>selectMetaphor(null),onSource:()=>{if(metaphorSource)selectMetaphor(metaphorSource.id)},
        onPrompt:()=>{
          const id=metaphorSelection&&metaphors.useAsPrompt(metaphorSelection)
          if(!id)return
          setWorkspace(prev=>prev.promptBlockIds?.includes(id)?prev:{...prev,promptBlockIds:[...(prev.promptBlockIds??[]),id]})
          setMetaphorMode(false)
          board.current?.locate(id)
          requestAnimationFrame(()=>frame.current?.querySelector<HTMLElement>('#prompt')?.focus({preventScroll:true}))
        },
      }:undefined}
      assets={assets} attachments={selected} target={w.target} guideMode={w.guideMode}
      studyMode={studyMode} onStudyMode={changeStudy}
      studyPreviews={studyPreviews} sending={sending} generating={!!stopIds.length} stopping={!!stoppingImageIds} sent={sent}
      canSend={canSend&&!recoveryUnavailable} missingReferences={missingReferences}
      onStartFresh={recoveryUnavailable&&canSend?()=>void send(true):undefined}
      variation={variation} suggestedVariation={suggestedVariation} isSuggested={!w.variationAxis} pauseStyle={pauseStyle}
      onVariation={variationAxis=>patch({variationAxis})}
      prompt={w.prompt} promptBlocks={promptBlocks} onRemovePromptBlock={removePromptBlock}
      onLocatePromptBlock={id=>board.current?.locate(id)} onReorderPromptBlocks={promptBlockIds=>patch({promptBlockIds})}
      settings={w.settings} styleStore={w.styleStore} parts={parts} checks={rules.filter((r)=>r.check.trim()).map((r)=>r.title)}
      notice={lengthNotice||notice||undefined} highlighted={highlight} onPrompt={(prompt)=>{setSentBatch(undefined);patch({prompt})}}
      onSettings={(settings)=>patch({settings})} onStyleStore={(styleStore)=>patch({styleStore})}
      onSend={()=>void send()} onStop={()=>void stopImages()} onRemove={remove}
      onHighlight={setHighlight} onReorder={(ids)=>patch({attachments:ids.filter((id)=>id!==w.target)})}
      onImportExamples={(batch)=>session.runAssetImport(()=>upload(batch))} onGuideMode={(guideMode:GuideMode)=>patch({guideMode})}/>
    {layer?.mode==='edit'&&layerImage&&<Edit key={layer.id} asset={layerImage} guides={w.guides[layer.id]??[]} mode={w.guideMode}
      initialLayer={layer.initialLayer}
      origin={layer.origin} onClose={closeLayer} onChange={(guides,guideMode)=>patch({guides:{...w.guides,[layer.id]:guides},guideMode})}/>}
    {layer?.mode==='review'&&layerImage&&layerRun&&candidate&&<Review key={layer.id} asset={layerImage} assets={assets}
      run={layerRun} candidate={candidate} action={candidateAction} onClose={closeLayer} onRevise={revise}
      onDetails={()=>setDetails(layerRun.id)} origin={layer.origin}/>}
    {projectToOpen&&<ReplaceBoardDialog
      boardName={catalogue.boards.find(({id})=>id===catalogue.activeId)?.name??'this board'} filename={projectToOpen.name}
      onConfirm={()=>openProject(projectToOpen)} onClose={()=>setProjectToOpen(null)}/>}
    {imageToRename&&<RenameImageDialog name={imageToRename.name} trigger={imageToRename.trigger}
      onSave={(name)=>renameImage(imageToRename.id,name)} onClose={()=>setImageToRename(null)}/>}
    {details&&<RunDialog value={details} runs={runs} assets={assets} onClose={()=>setDetails(null)}
      onRetry={(run,confirmed)=>void client.retry(run,confirmed).then((next)=>{
        setBoot((prev)=>({...prev,runs:[...prev.runs.filter((r)=>r.id!==next.id),next]}));setDetails(next.id)
      }).catch((e)=>setError(message(e)))} onReview={(id)=>open(id,'review')}/>}
    {(error||saveError)&&<div className="status-toast" role="alert"><span>{error||saveError}</span><button className="btn icon" aria-label="Dismiss message" onClick={()=>{setError('');session.clearSaveError()}}><Icon name="x"/></button></div>}
    {!(error||saveError)&&clipboardNotice&&<div className="status-toast status-toast-quiet" role="status"><span>{clipboardNotice.text}</span></div>}
    <Tooltip frame={frame}/>
  </main>
}
