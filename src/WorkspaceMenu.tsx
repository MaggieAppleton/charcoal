import {Accordion} from '@base-ui/react/accordion'
import {useEffect,useRef,useState,type FormEvent,type KeyboardEvent as ReactKeyboardEvent} from 'react'
import {Icon} from './Icon.js'
import type {BoardList} from './client'
import type {Boot} from './model'
import './workspace-menu.css'

type Props = {
  catalogue:BoardList
  focusOnMount:boolean
  provider:Boot['provider']
  sessionKey:boolean
  onSelect:(id:string)=>Promise<void>
  onCreate:(name:string)=>Promise<void>
  onRename:(id:string,name:string)=>Promise<void>
  onSetArchived:(id:string,archived:boolean)=>Promise<void>
  onSaveApiKey:(apiKey:string)=>Promise<void>
  onClearApiKey:()=>Promise<void>
  onRuns:()=>void
  onOpenProject:()=>void
  onExport:()=>void
}

type Mode = {kind:'new'}|{kind:'apiKey'}|{kind:'rename',id:string}|{kind:'archive',id:string}|null

export function WorkspaceMenu({catalogue,focusOnMount,provider,sessionKey,onSelect,onCreate,onRename,onSetArchived,onSaveApiKey,onClearApiKey,onRuns,onOpenProject,onExport}:Props) {
  const [open,setOpen]=useState(false)
  const [mode,setMode]=useState<Mode>(null)
  const [options,setOptions]=useState<string|null>(null)
  const [name,setName]=useState('')
  const [apiKey,setApiKey]=useState('')
  const [error,setError]=useState('')
  const [pending,setPending]=useState(false)
  const used=useRef(false)
  const box=useRef<HTMLDivElement>(null)
  const trigger=useRef<HTMLButtonElement>(null)
  const active=useRef<HTMLButtonElement>(null)
  const input=useRef<HTMLInputElement>(null)
  const cancelArchive=useRef<HTMLButtonElement>(null)
  const firstOption=useRef<HTMLButtonElement>(null)
  const optionsTrigger=useRef<HTMLButtonElement|null>(null)

  function dismiss(restoreFocus=false) {
    setOpen(false)
    setMode(null)
    setOptions(null)
    setApiKey('')
    setError('')
    if (restoreFocus) trigger.current?.focus({preventScroll:true})
  }

  function back() {
    setMode(null)
    setError('')
  }

  useEffect(()=>{
    if (!open) return
    const pointer=(event:PointerEvent)=>{
      const target=event.target as Node
      if (!box.current?.contains(target)) dismiss()
      else if (options&&!(target instanceof Element&&target.closest('.workspace-board-options,.workspace-board-more'))) setOptions(null)
    }
    const key=(event:KeyboardEvent)=>{
      if (event.key!=='Escape' || event.defaultPrevented) return
      event.preventDefault()
      if (options) {
        setOptions(null)
        optionsTrigger.current?.focus()
      } else if (mode) back()
      else dismiss(true)
    }
    window.addEventListener('pointerdown',pointer)
    window.addEventListener('keydown',key)
    return ()=>{
      window.removeEventListener('pointerdown',pointer)
      window.removeEventListener('keydown',key)
    }
  },[open,mode,options])

  useEffect(()=>{
    if (focusOnMount) trigger.current?.focus({preventScroll:true})
  },[focusOnMount])

  useEffect(()=>{
    if (!open) return
    if (options) firstOption.current?.focus()
    else if (mode?.kind==='archive') cancelArchive.current?.focus()
    else if (mode) {input.current?.focus();input.current?.select()}
    else active.current?.focus()
  },[open,mode,options])

  function navigate(event:ReactKeyboardEvent<HTMLDivElement>) {
    if (!(event.target instanceof HTMLButtonElement)) return
    const {key}=event
    const inOptions=!!event.target.closest('.workspace-board-options')
    if (!inOptions&&(key==='ArrowRight'||key==='ArrowLeft')) {
      const row=event.target.closest('.workspace-board-row')
      const target=key==='ArrowRight'
        ? event.target.classList.contains('workspace-board')&&row?.querySelector<HTMLButtonElement>('.workspace-board-more:not(:disabled)')
        : event.target.classList.contains('workspace-board-more')&&row?.querySelector<HTMLButtonElement>('button.workspace-board:not(:disabled)')
      if (target) {
        event.preventDefault()
        target.focus()
      }
      return
    }
    if (key!=='ArrowUp'&&key!=='ArrowDown'&&key!=='Home'&&key!=='End') return
    const scope=event.target.closest('.workspace-board-options')??event.currentTarget
    const fromMore=event.target.classList.contains('workspace-board-more')
    const rows=Array.from(scope.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'))
      .filter((button)=>!button.closest('[hidden],[inert],[data-ending-style]')&&button.getClientRects().length>0)
      .filter((button)=>scope!==event.currentTarget||!button.closest('.workspace-board-options'))
      .filter((button)=>inOptions||!button.classList.contains('workspace-board-more'))
    const origin=fromMore
      ? event.target.closest('.workspace-board-row')?.querySelector<HTMLButtonElement>('button.workspace-board') ?? event.target
      : event.target
    const index=rows.indexOf(origin)
    if (index<0) return
    const offset=key==='ArrowUp'?-1:1
    const next=key==='Home'?0:key==='End'?rows.length-1:(index+offset+rows.length)%rows.length
    event.preventDefault()
    event.stopPropagation()
    delete document.documentElement.dataset.modality
    rows[next]?.focus()
  }

  async function perform(action:()=>Promise<void>,close:boolean) {
    if (used.current) return
    used.current=true
    setPending(true)
    setError('')
    try {
      await action()
      if (close) dismiss(true)
      else setMode(null)
    } catch (err) {
      setError(err instanceof Error?err.message:String(err))
    } finally {
      used.current=false
      setPending(false)
    }
  }

  function submit(event:FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (mode?.kind==='apiKey') {
      const value=apiKey.trim()
      if (!value) return
      void perform(async()=>{
        await onSaveApiKey(value)
        setApiKey('')
      },false)
      return
    }
    const value=name.trim()
    if (!value||!mode) return
    if (mode.kind==='rename') void perform(()=>onRename(mode.id,value),false)
    else if (mode.kind==='new') void perform(()=>onCreate(value),true)
  }

  function toggleOptions(id:string,button:HTMLButtonElement) {
    optionsTrigger.current=button
    setMode(null)
    setError('')
    setOptions((current)=>current===id?null:id)
  }

  function startRename(id:string,current:string) {
    setOptions(null)
    setName(current)
    setMode({kind:'rename',id})
  }

  const activeBoards=catalogue.boards.filter((board)=>!board.archived)
  const archivedBoards=catalogue.boards.filter((board)=>board.archived)
  const boardName=activeBoards.find(({id})=>id===catalogue.activeId)?.name ?? 'Workspace'
  const lastBoard=activeBoards.length<2

  function nameForm(label:string,submitLabel:string) {
    return <form className="workspace-name-form" onSubmit={submit}>
      <label className="sr-only" htmlFor="workspace-board-name">{label}</label>
      <input ref={input} id="workspace-board-name" value={name} required maxLength={80} placeholder="Board name"
        onChange={(event)=>setName(event.target.value)}/>
      <div className="workspace-name-actions">
        <button type="submit" className="btn primary" disabled={pending||!name.trim()}>{submitLabel}</button>
        <button type="button" className="btn" disabled={pending} onClick={back}>Cancel</button>
      </div>
    </form>
  }

  function boardRow(id:string,name:string,archived:boolean) {
    const current=id===catalogue.activeId
    if (mode?.kind==='rename'&&mode.id===id) return <div key={id} className="workspace-board-row editing">{nameForm(`Rename ${name}`,'Save')}</div>
    if (mode?.kind==='archive'&&mode.id===id) return <div key={id} className="workspace-board-row editing">
      <div className="workspace-name-form">
        <p className="workspace-archive-copy">Archive <strong>{name}</strong>? You can restore it from Archived.</p>
        <div className="workspace-name-actions">
          <button type="button" className="btn primary" disabled={pending}
            onClick={()=>void perform(()=>onSetArchived(id,true),current)}>Archive</button>
          <button type="button" ref={cancelArchive} className="btn" disabled={pending} onClick={back}>Cancel</button>
        </div>
      </div>
    </div>
    return <div key={id} className="workspace-board-row" data-options={options===id?'':undefined}>
      {archived
        ?<span className="workspace-board workspace-board-archived" title={name}>
          <span className="workspace-board-check" aria-hidden="true"/>
          <span className="workspace-board-name">{name}</span>
        </span>
        :<button className="workspace-board" type="button" title={name} disabled={pending}
          ref={current?active:undefined} aria-current={current?'true':undefined}
          onClick={()=>current?dismiss(true):void perform(()=>onSelect(id),true)}>
          <span className="workspace-board-check" aria-hidden="true">{current&&<Icon name="check"/>}</span>
          <span className="workspace-board-name">{name}</span>
        </button>}
      <button type="button" className="workspace-board-more" aria-label={`More options for ${name}`} data-tip="More options"
        aria-haspopup="menu" aria-expanded={options===id} disabled={pending}
        onClick={(event)=>toggleOptions(id,event.currentTarget)}><Icon name="more"/></button>
      {options===id&&<div className="menu workspace-board-options" role="menu" aria-label={`${name} options`}>
        {archived
          ?<button ref={firstOption} type="button" role="menuitem" disabled={pending}
            onClick={()=>{setOptions(null);void perform(()=>onSetArchived(id,false),true)}}><Icon name="undo"/>Restore board</button>
          :<>
            <button ref={firstOption} type="button" role="menuitem" disabled={pending}
              onClick={()=>startRename(id,name)}><Icon name="pen"/>Rename</button>
            <button type="button" role="menuitem" disabled={pending||lastBoard} title={lastBoard?'Keep at least one board open':undefined}
              onClick={()=>{setOptions(null);setMode({kind:'archive',id})}}><Icon name="archive"/>Archive</button>
          </>}
      </div>}
    </div>
  }

  return <div ref={box} className="workspace-menu">
    <button ref={trigger} className="btn workspace-switch" type="button" aria-label={`Workspace, ${boardName}`}
      aria-expanded={open} aria-controls="workspace-menu" data-tip="Workspace"
      onClick={()=>open?dismiss(true):setOpen(true)}><span>{boardName}</span><Icon name="chevDown"/></button>
    {open&&<div className="menu workspace-menu-content" id="workspace-menu" onKeyDownCapture={navigate}>
      <div className="workspace-section-label" aria-hidden="true">Boards</div>
      <div role="group" aria-label="Boards">
        {activeBoards.map(({id,name})=>boardRow(id,name,false))}
      </div>
      {mode?.kind==='new'
        ?nameForm('New board name','Create board')
        :<button type="button" className="workspace-new-board" disabled={pending}
          onClick={()=>{setOptions(null);setName('');setMode({kind:'new'})}}><Icon name="plus"/>New board</button>}
      {archivedBoards.length>0&&<Accordion.Root>
        <Accordion.Item value="archive">
          <Accordion.Header className="workspace-archive-heading">
            <Accordion.Trigger disabled={pending}>
              <Icon name="archive"/><span className="workspace-board-name">Archived</span>
              <span className="muted">{archivedBoards.length}</span><Icon name="chevRight"/>
            </Accordion.Trigger>
          </Accordion.Header>
          <Accordion.Panel className="disclosure-panel">
            {archivedBoards.map(({id,name})=>boardRow(id,name,true))}
          </Accordion.Panel>
        </Accordion.Item>
      </Accordion.Root>}
      {error&&<div className="workspace-menu-error" role="alert">{error}</div>}
      <div className="workspace-project-actions" role="group" aria-label="Project">
        <button type="button" onClick={()=>{dismiss(true);onRuns()}}><Icon name="clock"/>Runs</button>
        <button type="button" onClick={()=>{dismiss(true);onOpenProject()}}><Icon name="folder"/>Open project…</button>
        <button type="button" onClick={()=>{dismiss(true);onExport()}}><Icon name="download"/>Export project</button>
        {provider!=='fixture'&&(mode?.kind==='apiKey'?<form className="workspace-name-form" onSubmit={submit}>
          <label className="field-l" htmlFor="workspace-api-key">OpenAI API key</label>
          <p className="workspace-key-status">
            {sessionKey?'Saved for this session':provider==='live'?'Using environment key':'Saved for this session only'}
          </p>
          <input ref={input} id="workspace-api-key" type="password" autoComplete="off" spellCheck={false}
            placeholder="sk-..." value={apiKey} onChange={(event)=>setApiKey(event.target.value)}/>
          <div className="workspace-name-actions">
            <button type="submit" className="btn primary" disabled={pending||!apiKey.trim()}>Save key</button>
            {sessionKey&&<button type="button" className="btn" disabled={pending}
              onClick={()=>void perform(async()=>{await onClearApiKey();setApiKey('')},false)}>Clear</button>}
            <button type="button" className="btn" disabled={pending}
              onClick={()=>{back();setApiKey('')}}>Cancel</button>
          </div>
        </form>:<button type="button" disabled={pending}
          onClick={()=>{setOptions(null);setApiKey('');setError('');setMode({kind:'apiKey'})}}>
          <Icon name="key"/><span className="workspace-board-name">OpenAI API key</span>
          <span className="muted">{provider==='live'?'Active':'Not set'}</span>
        </button>)}
      </div>
    </div>}
  </div>
}
