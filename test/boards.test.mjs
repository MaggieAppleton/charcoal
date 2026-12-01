import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {mkdtemp,readFile,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as pause} from 'node:timers/promises'
import {test} from 'node:test'
import {copyAssets,importAsset,MAX_COPY_ASSETS} from '../server/assets.mjs'
import {DEFAULT_BOARD,openBoards} from '../server/boards.mjs'
import {openStore} from '../server/store.mjs'
import {BACKUP_KEY} from '../server/styles.mjs'

const style=(id,name)=>{
  const version={name,version:1,rules:[{id:'rule',title:'Rule',on:true,prompt:'Keep it simple.',check:'',ex:[]}]}
  return {...version,id,dirty:false,history:[structuredClone(version)]}
}
const styleStore=(...styles)=>({activeId:styles[0].id,styles,overrides:{}})

test('opening a multi-board workspace preserves legacy data and keeps background writes on their own boards',async()=>{
  const path=await mkdtemp(join(tmpdir(),'charcoal-boards-'))
  const image=await readFile(new URL('../public/samples/s1.png',import.meta.url))
  const settings={quality:'Low',complexity:'Low',size:'Wide',count:'1'}
  const legacy=openStore(path)
  await importAsset(legacy,{name:'Existing image',bytes:image},{id:'existing',normalized:true})
  legacy.set('workspace',{prompt:'Legacy prompt',referenceIds:['existing'],styleStore:styleStore(style('legacy-style','Legacy style'))})
  legacy.close()

  let finish
  const engine={generate:()=>new Promise((resolve)=>{finish=resolve})}
  const options={demo:true,provider:'fixture',engine}
  let boards=openBoards(path,options)
  try {
    assert.equal(boards.list().activeId,DEFAULT_BOARD)
    assert.throws(()=>boards.setArchived(DEFAULT_BOARD,true),{status:409})
    const first=boards.get(DEFAULT_BOARD)
    const {id}=boards.create('New work')
    const second=boards.get(id)
    assert.equal(first.demo,true)
    assert.equal(second.demo,false)
    assert.equal(second.store.get('workspace',null),null)
    assert.deepEqual(second.store.listAssets(),[])
    assert.equal(first.store.get('workspace').prompt,'Legacy prompt')
    // Opening the boards moved the legacy board's styles into the shared library.
    assert.deepEqual(boards.styles.read().styles.map((item)=>item.name),['Legacy style'])
    assert.deepEqual(first.store.get('workspace').styleStore,{activeId:'legacy-style',styles:[],overrides:{}})
    assert.equal(first.store.get(BACKUP_KEY).styles[0].name,'Legacy style')

    first.jobs.submit({id:'first-run',prompt:'Generate on the first board',inputs:[],target:null,
      guideMode:'whole',guide:[],settings,rect:{x:0,y:0,width:176,height:99}})
    const backgroundUpload=importAsset(first.store,{name:'Background asset',bytes:image},{id:'async-import'})
    assert.equal(boards.setArchived(DEFAULT_BOARD,true).activeId,id)
    assert.throws(()=>boards.activate(DEFAULT_BOARD),{status:409})
    boards.rename(id,'Editorial')
    second.store.set('workspace',{prompt:'Second draft',referenceIds:[],styleStore:styleStore(style('second-style','Second style'))})
    await backgroundUpload
    finish({images:[image]})
    const deadline=Date.now()+3000
    while (first.jobs.busy&&Date.now()<deadline) await pause(10)
    assert.equal(first.jobs.get('first-run').status,'done')
    assert.equal(second.jobs.list().length,0)
    assert.equal(second.store.getAsset('existing'),undefined)
    assert.equal(second.store.getAsset('async-import'),undefined)
    assert.equal(first.store.getAsset('async-import').name,'Background asset')
    assert.throws(()=>boards.get('../charcoal'),{status:404})
    boards.close()
    boards=openBoards(path,options)
    assert.equal(boards.list().activeId,id)
    assert.equal(boards.list().boards.find((board)=>board.id===id).name,'Editorial')
    assert.equal(boards.list().boards.find((board)=>board.id===DEFAULT_BOARD).archived,true)
    assert.equal(boards.setArchived(DEFAULT_BOARD,false).activeId,id)
    assert.equal(boards.activate(DEFAULT_BOARD).activeId,DEFAULT_BOARD)
    // Styles written by an older build after migration are absorbed when the board loads.
    assert.deepEqual(boards.get(id).store.get('workspace').styleStore,{activeId:'second-style',styles:[],overrides:{}})
    assert.deepEqual(boards.styles.read().styles.map((item)=>item.name),['Legacy style','Second style'])
    const restored=boards.get(DEFAULT_BOARD)
    assert.equal(restored.store.get('workspace').styleStore.activeId,'legacy-style')
    assert.deepEqual(restored.store.get('workspace').referenceIds,['existing'])
    assert.equal(restored.jobs.get('first-run').candidates.length,1)
  } finally {
    boards.close()
    await rm(path,{recursive:true,force:true})
  }
})

test('runtime provider updates apply to open boards without restarting',async()=>{
  const path=await mkdtemp(join(tmpdir(),'charcoal-runtime-'))
  const image=await readFile(new URL('../public/samples/s1.png',import.meta.url))
  const settings={quality:'Low',complexity:'Low',size:'Wide',count:'1'}
  const runtime={provider:'unconfigured',engine:null}
  const boards=openBoards(path,{demo:false,runtime})
  try {
    const board=boards.get(DEFAULT_BOARD)
    board.jobs.submit({id:'unconfigured-run',prompt:'Try before key',inputs:[],target:null,
      guideMode:'whole',guide:[],settings,rect:{x:0,y:0,width:176,height:99}})
    const firstDeadline=Date.now()+3000
    while (board.jobs.busy&&Date.now()<firstDeadline) await pause(10)
    assert.equal(board.jobs.get('unconfigured-run').status,'failed')

    runtime.provider='live'
    runtime.engine={generate:async()=>({images:[image]}),reviewer:{model:'gpt-5.4-mini',instruction:'test'}}
    board.jobs.submit({id:'configured-run',prompt:'Try after key',inputs:[],target:null,
      guideMode:'whole',guide:[],settings,rect:{x:0,y:0,width:176,height:99}})
    const secondDeadline=Date.now()+3000
    while (board.jobs.busy&&Date.now()<secondDeadline) await pause(10)
    assert.equal(board.jobs.get('configured-run').status,'done')
    assert.equal(board.jobs.get('configured-run').provider,'live')
    assert.equal(board.jobs.get('configured-run').candidates.length,1)
  } finally {
    boards.close()
    await rm(path,{recursive:true,force:true})
  }
})

test('copyAssets copies bytes across boards and within a board with fresh IDs and atomic validation',async()=>{
  const path=await mkdtemp(join(tmpdir(),'charcoal-copy-assets-'))
  const s1=await readFile(new URL('../public/samples/s1.png',import.meta.url))
  const s2=await readFile(new URL('../public/samples/s2.png',import.meta.url))
  const boards=openBoards(path,{demo:false,provider:'unconfigured',engine:null})
  try {
    const source=boards.get(DEFAULT_BOARD)
    const {id:targetId}=boards.create('Board 2')
    const target=boards.get(targetId)
    const a1=await importAsset(source.store,{name:'First sketch',bytes:s1},{id:'first-sketch',normalized:true})
    const a2=await importAsset(source.store,{name:'Second sketch',bytes:s2},{id:'second-sketch',normalized:true})

    const copied=copyAssets(source.store,target.store,[a1.id,a2.id])
    assert.equal(copied.length,2)
    assert.notEqual(copied[0].id,a1.id)
    assert.notEqual(copied[1].id,a2.id)
    assert.deepEqual(copied.map(a=>({name:a.name,width:a.width,height:a.height})),[
      {name:'First sketch',width:a1.width,height:a1.height},
      {name:'Second sketch',width:a2.width,height:a2.height},
    ])
    assert.deepEqual(target.store.readAsset(copied[0].id,'normalized').bytes,s1)
    assert.deepEqual(target.store.readAsset(copied[1].id,'original').bytes,s2)

    // Same-board copy creates a distinct asset ID while sharing the blob content.
    const sameBoard=copyAssets(source.store,source.store,[a1.id])
    assert.equal(sameBoard.length,1)
    assert.notEqual(sameBoard[0].id,a1.id)
    assert.deepEqual(source.store.readAsset(sameBoard[0].id,'normalized').bytes,s1)

    // Validation and atomicity: if one asset is missing, nothing is written to target.
    const countBefore=target.store.listAssets().length
    assert.throws(()=>copyAssets(source.store,target.store,[a1.id,'missing-asset']),{status:404})
    assert.equal(target.store.listAssets().length,countBefore)
    assert.throws(()=>copyAssets(source.store,target.store,[]),{status:400})
    assert.throws(()=>copyAssets(source.store,target.store,['../bad']),{status:400})
    assert.throws(()=>copyAssets(source.store,target.store,Array.from({length:MAX_COPY_ASSETS+1},()=>a1.id)),{status:400})
  } finally {
    boards.close()
    await rm(path,{recursive:true,force:true})
  }
})

test('POST /api/assets/copy copies assets across boards over HTTP with board-scoped URLs',async()=>{
  const path=await mkdtemp(join(tmpdir(),'charcoal-copy-http-'))
  const s1=await readFile(new URL('../public/samples/s1.png',import.meta.url))
  const s2=await readFile(new URL('../public/samples/s2.png',import.meta.url))
  const port=String(4410+Math.floor(Math.random()*400))
  const base=`http://127.0.0.1:${port}`
  const service=spawn(process.execPath,['server/index.mjs'],{
    stdio:['ignore','pipe','pipe'],
    env:{...process.env,CHARCOAL_DATA_DIR:path,CHARCOAL_PORT:port,CHARCOAL_FIXTURE:'1'},
  })
  let log=''
  service.stderr.on('data',(c)=>{log+=c})
  try {
    await new Promise((resolve,reject)=>{
      service.stdout.on('data',(c)=>{if(String(c).includes('Charcoal on')) resolve()})
      service.once('exit',()=>reject(new Error(log)))
    })
    const up1=await fetch(`${base}/api/assets?board=${DEFAULT_BOARD}&name=Alpha.png`,{method:'POST',body:s1})
    assert.equal(up1.status,201)
    const alpha=await up1.json()
    const up2=await fetch(`${base}/api/assets?board=${DEFAULT_BOARD}&name=Beta.png`,{method:'POST',body:s2})
    assert.equal(up2.status,201)
    const beta=await up2.json()

    const created=await fetch(`${base}/api/boards`,{
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:'Target board'}),
    })
    assert.equal(created.status,201)
    const targetBoard=await created.json()

    const copyRes=await fetch(`${base}/api/assets/copy?board=${encodeURIComponent(targetBoard.id)}`,{
      method:'POST',
      headers:{'Content-Type':'application/json'},
      body:JSON.stringify({sourceBoardId:DEFAULT_BOARD,assetIds:[alpha.id,beta.id]}),
    })
    assert.equal(copyRes.status,201)
    const copied=await copyRes.json()
    assert.equal(copied.length,2)
    assert.equal(copied[0].name,'Alpha.png')
    assert.equal(copied[1].name,'Beta.png')
    assert.notEqual(copied[0].id,alpha.id)
    assert.ok(copied[0].url.includes(`board=${encodeURIComponent(targetBoard.id)}`))

    const imgRes=await fetch(`${base}${copied[0].url}`)
    assert.equal(imgRes.status,200)
    assert.equal(imgRes.headers.get('content-type'),'image/png')
    const imgBytes=Buffer.from(await imgRes.arrayBuffer())
    assert.ok(imgBytes.length>0)

    const missingBoard=await fetch(`${base}/api/assets/copy?board=${encodeURIComponent(targetBoard.id)}`,{
      method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({sourceBoardId:'no-such-board',assetIds:[alpha.id]}),
    })
    assert.equal(missingBoard.status,404)

    const missingAsset=await fetch(`${base}/api/assets/copy?board=${encodeURIComponent(targetBoard.id)}`,{
      method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({sourceBoardId:DEFAULT_BOARD,assetIds:['missing-id']}),
    })
    assert.equal(missingAsset.status,404)

    const emptyIds=await fetch(`${base}/api/assets/copy?board=${encodeURIComponent(targetBoard.id)}`,{
      method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({sourceBoardId:DEFAULT_BOARD,assetIds:[]}),
    })
    assert.equal(emptyIds.status,400)
  } finally {
    if (service.exitCode===null) {
      const stopped=new Promise((resolve)=>service.once('exit',resolve))
      service.kill()
      await stopped
    }
    await rm(path,{recursive:true,force:true})
  }
})
