import type {Style} from './styles.ts'

export type StyleLibraryState = {styles:Style[];revision:number}
type Transport = {
  load:(boardId:string)=>Promise<StyleLibraryState>
  save:(boardId:string,state:StyleLibraryState)=>Promise<StyleLibraryState>
}

const conflict = (error:unknown)=>error instanceof Error && (error as Error & {status?:number}).status===409

// Styles are shared by every board. A save that loses a race keeps the user's
// edits and adds any styles another board created meanwhile, so none are lost.
export function mergeStyleLists(local:Style[],remote:Style[]) {
  const ids=new Set(local.map(style=>style.id))
  return [...local,...remote.filter(style=>!ids.has(style.id))]
}

export function createStyleLibrary(transport:Transport,revision=0) {
  let current=revision
  let queue:Promise<unknown>=Promise.resolve()
  const run=<T>(task:()=>Promise<T>)=>{
    const next=queue.catch(()=>{}).then(task)
    queue=next
    return next
  }
  return {
    revision:()=>current,
    observe(next:number|undefined) {
      if (Number.isSafeInteger(next) && next!>current) current=next!
    },
    load(boardId:string) {
      return run(async()=>{
        const state=await transport.load(boardId)
        current=state.revision
        return state.styles
      })
    },
    save(boardId:string,styles:Style[]) {
      return run(async()=>{
        try {
          const saved=await transport.save(boardId,{styles,revision:current})
          current=saved.revision
          return saved.styles
        } catch (error) {
          if (!conflict(error)) throw error
          const latest=await transport.load(boardId)
          const saved=await transport.save(boardId,{styles:mergeStyleLists(styles,latest.styles),revision:latest.revision})
          current=saved.revision
          return saved.styles
        }
      })
    },
    flush:()=>queue.catch(()=>{}),
  }
}
export type StyleLibrary = ReturnType<typeof createStyleLibrary>
