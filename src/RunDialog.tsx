import {useEffect,useLayoutEffect,useRef,useState} from 'react'
import {Icon} from './Icon.js'
import type {Asset,Candidate,Run} from './model'
import './runs.css'

const STATUS:Record<Run['status'],string> = {pending:'Generating',done:'Ready',failed:'Failed',uncertain:'Interrupted',stopped:'Stopped'}

function when(value:string) {
  const date=new Date(value)
  if(Number.isNaN(date.getTime())) return ''
  const today=new Date()
  const time=date.toLocaleTimeString([], {hour:'numeric',minute:'2-digit'})
  if(date.toDateString()===today.toDateString()) return `Today, ${time}`
  return `${date.toLocaleDateString([], {month:'short',day:'numeric',year:date.getFullYear()===today.getFullYear()?undefined:'numeric'})}, ${time}`
}

function review(candidate:Candidate) {
  if(candidate.reviewStatus==='pending') return {state:'pending',text:'Checking'}
  if(candidate.reviewStatus==='failed') return {state:'unavailable',text:'Checks unavailable'}
  const open=candidate.checks.filter(check=>check.status!=='pass'&&!check.override).length
  return open ? {state:'warn',text:`${open} to look at`} : {state:'pass',text:'Checks passed'}
}

function headline(run:Run) {
  const prompt=run.prompt.trim()
  if (run.label && !prompt.startsWith(run.label.trim())) return run.label
  return prompt.split(/\n\s*\n/)[0]?.trim() || run.label || 'Untitled run'
}

function label(key:string) {
  const text=key.replace(/_/g,' ').replace(/([a-z])([A-Z])/g,'$1 $2').toLowerCase()
  return text.charAt(0).toUpperCase()+text.slice(1)
}

export function usageRows(value:unknown, prefix=''):[string,string][] {
  if(value===null||value===undefined) return []
  if(typeof value!=='object') return [[prefix||'Value', typeof value==='number'?value.toLocaleString():String(value)]]
  return Object.entries(value as Record<string,unknown>).flatMap(([key,item])=>
    usageRows(item, prefix?`${prefix}, ${label(key).toLowerCase()}`:label(key)))
}

export function RunDialog({value,runs,assets,onClose,onRetry,onReview}:{
  value:string; runs:Run[]; assets:Asset[]
  onClose:()=>void
  onRetry:(run:Run,confirmed:boolean)=>void; onReview:(id:string)=>void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const detail = useRef<HTMLDivElement>(null)
  const ordered = [...runs].reverse()
  const [selected,setSelected] = useState(value==='all' ? ordered[0]?.id ?? null : value)
  const [confirmed,setConfirmed] = useState(false)
  useLayoutEffect(()=>{dialog.current?.showModal()},[])
  useEffect(()=>{if(value!=='all')setSelected(value)},[value])
  useEffect(()=>{setConfirmed(false);detail.current?.scrollTo?.({top:0})},[selected])
  const run = runs.find((r)=>r.id===selected)
  const confirm = run?.status === 'uncertain' || run?.retryNeedsConfirmation
  const asset = (id:string) => assets.find((a)=>a.id===id)
  const thumb = (r:Run) => asset(r.candidates[0]?.id ?? '')?.url
  const usage = run ? usageRows(run.usage) : []
  const raws = run ? run.rawIds ?? run.candidates.map((c)=>c.rawId) : []
  return <dialog className="run-dialog runs-panel" ref={dialog} onCancel={onClose}
    onClick={(e)=>e.target===e.currentTarget&&onClose()} aria-label="Runs">
    <header className="runs-head">
      <h2 className="rv-title">Runs</h2>
      {!!runs.length && <span className="muted">{runs.length} on this board</span>}
      <span className="spacer"/>
      <button type="button" className="btn icon" aria-label="Close runs" data-tip="Close" onClick={onClose}><Icon name="x"/></button>
    </header>
    {runs.length ? <div className="runs-body">
      <nav className="runs-list" aria-label="Run history">
        {ordered.map((r)=>{
          const src=thumb(r)
          return <button key={r.id} type="button" className="runs-row" aria-current={r.id===selected||undefined}
            onClick={()=>setSelected(r.id)}>
            <span className="runs-thumb" data-status={r.status}>
              {src ? <img src={src} alt=""/> : <Icon name={r.status==='pending'?'clock':r.status==='done'||r.status==='stopped'?'image':'alertCircle'}/>}
            </span>
            <span className="runs-row-text">
              <span className="runs-row-title">{headline(r)}</span>
              <span className="runs-row-meta"><span className="runs-dot" data-status={r.status}/>{STATUS[r.status]} · {when(r.createdAt)}</span>
            </span>
          </button>
        })}
      </nav>
      {run ? <div className="runs-detail" ref={detail} aria-label="Run record" role="region">
        <div className="runs-detail-head">
          <span className="runs-badge" data-status={run.status}><span className="runs-dot" data-status={run.status}/>{STATUS[run.status]}</span>
          <span className="muted">{when(run.createdAt)} · {run.provider==='fixture'?'Browser fixture':'Sunburst 2.6'}</span>
        </div>
        <h3 className="runs-prompt">{headline(run)}</h3>
        {run.error && <p className="runs-error" role="alert">{run.error}</p>}
        {['failed','uncertain'].includes(run.status) && <div className="runs-retry">
          {confirm && <label><input type="checkbox" checked={confirmed} onChange={(e)=>setConfirmed(e.target.checked)}/> I accept a possible additional charge</label>}
          <button type="button" className="btn primary" disabled={confirm&&!confirmed}
            onClick={()=>{onRetry(run,confirmed);setConfirmed(false)}}>Retry generation</button>
        </div>}
        {!!run.candidates.length && <section className="runs-section">
          <h4>Results</h4>
          <div className="runs-results">
            {run.candidates.map((candidate)=>{
              const item=asset(candidate.id), state=review(candidate)
              return <button key={candidate.id} type="button" className="runs-result" data-tip="Open in Review"
                aria-label={`Review ${item?.name ?? 'image'}, ${state.text}`} onClick={()=>onReview(candidate.id)}>
                {item && <img src={item.url} alt=""/>}
                <span className="runs-result-status" data-review={state.state}>{state.text}</span>
              </button>
            })}
          </div>
        </section>}
        {run.prompt.trim()!==headline(run) && <section className="runs-section">
          <h4>Prompt</h4>
          <p className="runs-prompt-full">{run.prompt.trim()}</p>
        </section>}
        <section className="runs-section">
          <h4>Settings</h4>
          <dl className="runs-settings">
            <div><dt>Quality</dt><dd>{run.settings.quality}</dd></div>
            <div><dt>Complexity</dt><dd>{run.settings.complexity}</dd></div>
            <div><dt>Size</dt><dd>{run.settings.size}</dd></div>
            <div><dt>Variations</dt><dd>{run.settings.count}</dd></div>
          </dl>
        </section>
        {!!run.inputs.length && <section className="runs-section">
          <h4>References</h4>
          <ul className="runs-inputs">{run.inputs.map((id)=>{
            const item=asset(id)
            return <li key={id}>{item ? <img src={item.url} alt=""/> : <span className="runs-input-missing"/>}<span>{item?.name ?? 'Removed image'}</span></li>
          })}</ul>
        </section>}
        {run.style && <section className="runs-section">
          <h4>Style <span className="muted">{run.style.name} · saved version {run.style.version}</span></h4>
          {run.style.rules.length ? <ul className="runs-rules">{run.style.rules.map((rule)=><li key={rule.id}>
            <b>{rule.title}</b><span className="muted">{rule.check || rule.prompt}</span></li>)}</ul>
            : <p className="muted">No rules</p>}
        </section>}
        <details className="runs-technical">
          <summary><Icon name="chevRight"/>Technical details</summary>
          <div className="runs-technical-body">
            <h4>Prompt sent to the model</h4>
            <p className="runs-full-prompt">{run.effectivePrompt}</p>
            {run.reviewer && <><h4>Reviewer</h4><p className="muted">{run.reviewer.model}. {run.reviewer.instruction}</p></>}
            {!!usage.length && <><h4>Provider usage</h4>
              <dl className="runs-usage">{usage.map(([key,val])=><div key={key}><dt>{key}</dt><dd>{val}</dd></div>)}</dl></>}
            {!!raws.length && <><h4>Raw responses</h4><div className="runs-raws">{raws.map((id,i)=>
              <a key={id} className="btn" href={asset(id)?.originalUrl} download><Icon name="download"/>Response {i+1}</a>)}</div></>}
          </div>
        </details>
      </div> : <div className="runs-detail runs-empty muted">Choose a run to see its details</div>}
    </div> : <div className="runs-empty muted">No runs yet. Each generation appears here with its prompt, settings and results.</div>}
  </dialog>
}
