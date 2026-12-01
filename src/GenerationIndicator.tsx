import {useLayoutEffect,useRef} from 'react'
import {Icon} from './Icon.js'

export function GenerationIndicator({activity,action,stopping,onStop}:{
  activity:string; action:string; stopping?:boolean; onStop?:()=>void
}) {
  const trigger=useRef<HTMLButtonElement>(null)
  useLayoutEffect(()=>{
    const button=trigger.current
    return ()=>{
      if (!button || document.activeElement!==button) return
      const composer=button.closest('.composer')
      requestAnimationFrame(()=>{
        if (document.activeElement!==document.body) return
        composer?.querySelector<HTMLElement>('#prompt, #metaphor-input')?.focus({preventScroll:true})
      })
    }
  },[])

  return <>
    <span className="sr-only" role="status" aria-label={stopping?'Stopping…':activity}/>
    <button ref={trigger} type="button" className="btn icon composer-generation-action" aria-label={action}
      aria-disabled={stopping||!onStop||undefined} data-tip={stopping?'Stopping…':onStop?action:activity}
      onClick={()=>{if(!stopping)onStop?.()}}>
      <span className="composer-generation-indicator" aria-hidden="true"/>
      <Icon name="square"/>
    </button>
  </>
}
