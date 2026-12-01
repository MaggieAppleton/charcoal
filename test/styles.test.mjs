import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {mkdtemp,readFile,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test} from 'node:test'
import {importAsset} from '../server/assets.mjs'
import {DEFAULT_BOARD,openBoards} from '../server/boards.mjs'
import {openStore} from '../server/store.mjs'
import {BACKUP_KEY,LIBRARY_KEY,MIGRATED_KEY} from '../server/styles.mjs'

const settings={quality:'Low',complexity:'Low',size:'Wide',count:'1'}
const sample=(name)=>readFile(new URL(`../public/samples/${name}.png`,import.meta.url))
const rule=(id,prompt,ex=[])=>({id,title:id,on:true,prompt,check:'',ex})
function style(id,name,rules,extra={}) {
  const version={name,version:1,rules}
  return {...version,id,dirty:false,history:[structuredClone(version)],...extra}
}
const workspace=(styleStore)=>({imageIds:[],attachments:[],target:null,active:null,camera:{x:0,y:0,zoom:1},
  guideMode:'whole',guides:{},positions:{},styleStore,settings,prompt:'',annotations:[]})

async function startServer(t,env={}) {
  const path=env.CHARCOAL_DATA_DIR??await mkdtemp(join(tmpdir(),'charcoal-styles-http-'))
  const port=String(4810+Math.floor(Math.random()*400))
  const base=`http://127.0.0.1:${port}`
  const service=spawn(process.execPath,['server/index.mjs'],{stdio:['ignore','pipe','pipe'],
    env:{...process.env,CHARCOAL_DATA_DIR:path,CHARCOAL_PORT:port,CHARCOAL_FIXTURE:'1',CHARCOAL_DEMO:'0',...env}})
  let log=''
  service.stderr.on('data',(c)=>{log+=c})
  await new Promise((resolve,reject)=>{
    service.stdout.on('data',(c)=>{if(String(c).includes('Charcoal on')) resolve()})
    service.once('exit',()=>reject(new Error(log)))
  })
  const stop=async()=>{
    if (service.exitCode!==null||service.signalCode!==null) return
    const stopped=new Promise((resolve)=>service.once('exit',resolve))
    service.kill()
    await stopped
  }
  t.after(stop)
  const call=async(route,{method='GET',body,board=DEFAULT_BOARD,raw}={})=>{
    const separator=route.includes('?')?'&':'?'
    const response=await fetch(`${base}${route}${separator}board=${encodeURIComponent(board)}`,{method,
      ...(raw?{body:raw}:body!==undefined?{headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{})})
    return {status:response.status,data:await response.json().catch(()=>null)}
  }
  return {path,base,call,stop}
}

test('boards share one style library and stale board saves cannot overwrite it',async(t)=>{
  const dir=await mkdtemp(join(tmpdir(),'charcoal-styles-shared-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  const {base,call}=await startServer(t,{CHARCOAL_DATA_DIR:dir})
  const upload=await call('/api/assets?name=Example.png',{method:'POST',raw:await sample('s1')})
  assert.equal(upload.status,201)
  const example=upload.data.id
  const shared=style('shared','Shared ink',[rule('ink','Use dry ink.',[{id:example,kind:'Like this'}])])

  const empty=await call('/api/styles')
  assert.deepEqual(empty.data,{styles:[],revision:0})
  const saved=await call('/api/styles',{method:'PUT',body:{styles:[shared],revision:0}})
  assert.equal(saved.status,200)
  assert.deepEqual(saved.data,{styles:[shared],revision:1})
  assert.equal((await call('/api/styles',{method:'PUT',body:{styles:[],revision:0}})).status,409)
  const missing=style('missing','Missing',[rule('r','x',[{id:'no-such-asset',kind:'Like this'}])])
  assert.equal((await call('/api/styles',{method:'PUT',body:{styles:[missing]}})).status,400)
  assert.equal((await call('/api/styles',{method:'PUT',body:{styles:[shared,shared]}})).status,400)

  const created=await call('/api/boards',{method:'POST',body:{name:'Second'}})
  const second=created.data.id
  const state=await call('/api/state',{board:second})
  assert.equal(state.data.workspace,null)
  assert.deepEqual(state.data.styles,[shared])
  assert.equal(state.data.stylesRevision,1)
  const copied=state.data.assets.find((asset)=>asset.id===example)
  assert.ok(copied,'the example keeps its ID on the second board')
  assert.ok(copied.url.endsWith(`?board=${second}`))
  assert.equal((await fetch(base+copied.url)).status,200)
  const image=await fetch(base+copied.originalUrl)
  assert.equal(image.status,200)
  assert.ok(Buffer.from(await image.arrayBuffer()).equals(await sample('s1')))

  // A stale session saves an older copy of the style; only activeId and overrides persist.
  const stale={...shared,name:'Stale name',rules:[]}
  const put=await call('/api/workspace',{method:'PUT',board:second,
    body:workspace({activeId:'shared',styles:[stale],overrides:{ink:false}})})
  assert.equal(put.status,200)
  assert.deepEqual((await call('/api/styles',{board:second})).data.styles,[shared])
  const reloaded=await call('/api/state',{board:second})
  assert.deepEqual(reloaded.data.workspace.styleStore,{activeId:'shared',styles:[shared],overrides:{ink:false}})
  // Sending the hydrated list back is accepted.
  assert.equal((await call('/api/workspace',{method:'PUT',board:second,body:reloaded.data.workspace})).status,200)

  // A style edited on the second board is visible on the first, and runs on either board can use it.
  const edited={...shared,name:'Shared ink, revised',rules:[...shared.rules,rule('quiet','Keep the sky quiet.')]}
  assert.equal((await call('/api/styles',{method:'PUT',board:second,body:{styles:[edited],revision:1}})).status,200)
  assert.deepEqual((await call('/api/state')).data.styles,[edited])
  const run=await call('/api/runs',{method:'POST',board:second,body:{id:'styled-run',prompt:'A walk',inputs:[],target:null,
    guideMode:'whole',guide:[],settings,rect:{x:0,y:0,width:176,height:99},
    style:{name:edited.name,version:edited.version,rules:edited.rules}}})
  assert.equal(run.status,202)

  // An exported bundle carries the library styles and their example images.
  const exported=await call('/api/project',{board:second})
  assert.deepEqual(exported.data.workspace.styleStore.styles,[edited])
  assert.ok(exported.data.assets.some((asset)=>asset.id===example))
})

test('opening a project merges its styles into the shared library',async(t)=>{
  const dir=await mkdtemp(join(tmpdir(),'charcoal-styles-import-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  const {call}=await startServer(t,{CHARCOAL_DATA_DIR:dir})
  const example=(await call('/api/assets?name=Example.png',{method:'POST',raw:await sample('s2')})).data.id
  const original=style('kept','Kept',[rule('a','Original rule.',[{id:example,kind:'Not this'}])])
  await call('/api/styles',{method:'PUT',body:{styles:[original]}})
  assert.equal((await call('/api/workspace',{method:'PUT',body:workspace({activeId:'kept',styles:[],overrides:{}})})).status,200)
  const bundle=(await call('/api/project')).data

  const changed={...original,name:'Kept, elsewhere',rules:[rule('a','Changed rule.',[{id:example,kind:'Like this'}])]}
  const added=style('added','Added',[rule('b','Another rule.')],{archived:true})
  bundle.workspace.styleStore={activeId:'kept',styles:[original,changed,added].filter((item,index)=>index!==0),overrides:{}}
  const target=(await call('/api/boards',{method:'POST',body:{name:'Imported'}})).data.id
  const opened=await call('/api/project',{method:'POST',board:target,body:bundle})
  assert.equal(opened.status,200)
  const names=opened.data.styles.map((item)=>item.name)
  assert.deepEqual(names,['Kept','Kept, elsewhere','Added'])
  const copy=opened.data.styles[1]
  assert.notEqual(copy.id,'kept')
  assert.equal(opened.data.workspace.styleStore.activeId,copy.id)
  assert.deepEqual(opened.data.workspace.styleStore.styles,opened.data.styles)
  assert.ok(opened.data.assets.some((asset)=>asset.id===example))
  assert.deepEqual((await call('/api/state')).data.styles.map((item)=>item.name),names)

  // Re-opening the same bundle does not duplicate anything.
  const again=await call('/api/project',{method:'POST',board:target,body:bundle})
  assert.deepEqual(again.data.styles.map((item)=>item.name),names)
  assert.equal(again.data.workspace.styleStore.activeId,copy.id)
})

test('the sample board seeds the shared library once with its example images',async(t)=>{
  const dir=await mkdtemp(join(tmpdir(),'charcoal-styles-demo-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  const first=await startServer(t,{CHARCOAL_DATA_DIR:dir,CHARCOAL_DEMO:'1'})
  const state=(await first.call('/api/state')).data
  assert.deepEqual(state.styles.map((item)=>item.id),['field-notes'])
  const board=(await first.call('/api/boards',{method:'POST',body:{name:'Fresh'}})).data.id
  const fresh=(await first.call('/api/state',{board})).data
  assert.deepEqual(fresh.styles.map((item)=>item.id),['field-notes'])
  assert.ok(['walkers','grain','s1','s2'].every((id)=>fresh.assets.some((asset)=>asset.id===id)))
  await first.stop()
  const second=await startServer(t,{CHARCOAL_DATA_DIR:dir,CHARCOAL_DEMO:'1'})
  assert.deepEqual((await second.call('/api/state')).data.styles.map((item)=>item.id),['field-notes'])
})

test('startup migrates every board, including archived ones, into one deduplicated library',async(t)=>{
  const path=await mkdtemp(join(tmpdir(),'charcoal-styles-migrate-'))
  t.after(()=>rm(path,{recursive:true,force:true}))
  const s1=await sample('s1')
  const s2=await sample('s2')
  const s3=await sample('s3')
  const legacy=openStore(path)
  const old=openStore(join(path,'boards','old'))
  const two=openStore(join(path,'boards','two'))
  legacy.set('boards',{activeId:DEFAULT_BOARD,boards:[{id:DEFAULT_BOARD,name:'Board 1'},
    {id:'old',name:'Old',archived:true},{id:'two',name:'Two'}]})
  await importAsset(legacy,{name:'A example',bytes:s1},{id:'ex-a',normalized:true})
  await importAsset(old,{name:'A example',bytes:s1},{id:'ex-a',normalized:true})
  await importAsset(two,{name:'B example',bytes:s2},{id:'ex-b',normalized:true})
  // Same ID as the library copy but different bytes.
  await importAsset(two,{name:'Clashing',bytes:s3},{id:'ex-a',normalized:true})

  const styleA=style('style-a','Alpha',[rule('a','Alpha rule.',[{id:'ex-a',kind:'Like this'},{id:'gone',kind:'Not this'}])])
  styleA.history.push({name:'Alpha',version:0,rules:[rule('a','Earlier alpha.',[{id:'ex-a',kind:'Focal area',area:[0,0,0.5,0.5]}])]})
  const archivedStyle=style('style-z','Zed',[rule('z','Zed rule.')],{archived:true})
  legacy.set('workspace',{prompt:'Default',styleStore:{activeId:'style-a',styles:[styleA,archivedStyle],overrides:{a:false}}})
  old.set('workspace',{prompt:'Old',styleStore:{activeId:'style-a',styles:[{...styleA,dirty:true}],overrides:{}}})
  const alphaPrime=style('style-a','Alpha',[rule('a','A different alpha.',[{id:'ex-a',kind:'Like this'}])])
  const styleB=style('style-b','Alpha',[rule('b','Beta rule.',[{id:'ex-b',kind:'Like this'}])])
  two.set('workspace',{prompt:'Two',styleStore:{activeId:'style-a',styles:[alphaPrime,styleB,{name:'Broken'}],overrides:{}}})
  const originals={[DEFAULT_BOARD]:legacy.get('workspace').styleStore,old:old.get('workspace').styleStore,two:two.get('workspace').styleStore}
  legacy.close(); old.close(); two.close()

  const options={demo:false,provider:'unconfigured',engine:null}
  let boards=openBoards(path,options)
  const library=boards.styles.read()
  assert.deepEqual(library.styles.map((item)=>[item.id,item.name]),[
    ['style-a','Alpha'],['style-z','Zed'],[library.styles[2].id,'Alpha'],['style-b','Alpha']])
  const [alpha,zed,copy,beta]=library.styles
  assert.notEqual(copy.id,'style-a')
  // The dangling example is dropped while its rule and the history stay intact.
  assert.deepEqual(alpha.rules[0].ex,[{id:'ex-a',kind:'Like this'}])
  assert.equal(alpha.rules[0].prompt,'Alpha rule.')
  assert.equal(alpha.history.length,2)
  assert.deepEqual(alpha.history[1].rules[0].ex,[{id:'ex-a',kind:'Focal area',area:[0,0,0.5,0.5]}])
  assert.equal(zed.archived,true)
  assert.equal(beta.rules[0].ex[0].id,'ex-b')
  // The clashing image is stored under a new ID instead of replacing the library copy.
  const clashId=copy.rules[0].ex[0].id
  assert.notEqual(clashId,'ex-a')
  const libraryStore=boards.styles.store
  assert.deepEqual(libraryStore.readAsset('ex-a').bytes,s1)
  assert.deepEqual(libraryStore.readAsset('ex-b').bytes,s2)
  assert.deepEqual(libraryStore.readAsset(clashId).bytes,s3)
  assert.equal(libraryStore.getAsset('ex-b').name,'B example')
  assert.ok(libraryStore.get(MIGRATED_KEY))

  const boardTwo=boards.get('two')
  assert.equal(boardTwo.store.get('workspace').styleStore.activeId,copy.id)
  assert.equal(boardTwo.store.get('workspace').prompt,'Two')
  assert.deepEqual(boards.get(DEFAULT_BOARD).store.get('workspace').styleStore,{activeId:'style-a',styles:[],overrides:{a:false}})
  const archived=boards.get('old')
  for (const [id,saved] of Object.entries(originals)) {
    assert.deepEqual(boards.get(id).store.get(BACKUP_KEY),saved)
    assert.deepEqual(boards.get(id).store.get('workspace').styleStore.styles,[])
  }

  // Providing styles to a board copies missing examples with the same IDs.
  assert.equal(archived.store.getAsset('ex-b'),undefined)
  boards.styles.provide(archived.store)
  assert.deepEqual(archived.store.readAsset('ex-b').bytes,s2)
  assert.deepEqual(archived.store.readAsset(clashId).bytes,s3)
  boards.close()

  boards=openBoards(path,options)
  assert.deepEqual(boards.styles.read(),library)
  // Replaying a board after an interrupted migration finds the earlier copies instead of duplicating them.
  boards.get('two').store.set('workspace',{prompt:'Two',styleStore:originals.two})
  boards.styles.store.set(MIGRATED_KEY,null)
  boards.close()
  boards=openBoards(path,options)
  try {
    assert.deepEqual(boards.styles.read(),library)
    assert.equal(boards.get('two').store.get('workspace').styleStore.activeId,copy.id)
    assert.deepEqual(boards.get('two').store.get(BACKUP_KEY),originals.two)
    assert.ok(boards.styles.store.get(MIGRATED_KEY))
    assert.ok(boards.styles.store.get(LIBRARY_KEY))
  } finally {
    boards.close()
  }
})
