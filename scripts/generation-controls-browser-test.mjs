import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {chromium} from 'playwright'

const work=await mkdtemp(join(tmpdir(),'charcoal-generation-controls-'))
const port=process.env.CHARCOAL_TEST_PORT??'4375'
const base='http://127.0.0.1:'+port
let service,browser
const json=(method,value)=>({method,headers:{'Content-Type':'application/json'},body:JSON.stringify(value)})
async function api(path,options) {
  const response=await fetch(base+'/api/'+path,options)
  assert.ok(response.ok,await response.clone().text())
  return response.json()
}
async function until(predicate) {
  for(let i=0;i<220;i++) {
    const value=await predicate()
    if(value)return value
    await delay(70)
  }
  assert.fail('Timed out waiting for generation controls')
}
function gate() {
  let arrive,release
  const reached=new Promise((resolve,reject)=>{
    const timeout=setTimeout(()=>reject(new Error('Expected generation request did not reach its gate')),15000)
    arrive=()=>{clearTimeout(timeout);resolve()}
  })
  const released=new Promise(resolve=>{release=resolve})
  return {arrive,release,reached,released}
}

try {
  service=spawn(process.execPath,['server/index.mjs'],{env:{...process.env,CHARCOAL_PORT:port,
    CHARCOAL_DATA_DIR:work,CHARCOAL_DEMO:'1',CHARCOAL_FIXTURE:'1'},stdio:['ignore','pipe','pipe']})
  await new Promise((resolve,reject)=>{
    let errors=''
    service.stderr.on('data',chunk=>{errors+=chunk})
    service.stdout.on('data',chunk=>{if(String(chunk).includes('Charcoal on'))resolve()})
    service.once('exit',()=>reject(new Error(errors)))
  })
  browser=await chromium.launch({channel:'chrome'})
  const page=await browser.newPage({viewport:{width:1248,height:800},reducedMotion:'reduce'})
  const errors=[]
  page.on('pageerror',error=>errors.push(error.message))
  const workspace=()=>api('state').then(state=>state.workspace)
  const button=name=>page.getByRole('button',{name,exact:true})
  await page.goto(base)
  const initial=await until(workspace)
  await api('workspace',json('PUT',{...initial,imageIds:['layout'],attachments:['layout'],active:null,target:null,
    styleStore:{...initial.styleStore,activeId:null},
    camera:{x:-5000,y:-5000,zoom:1},positions:{layout:{x:24,y:92,width:144,height:96}},
    prompt:'A lighthouse in a square of fog.',settings:{...initial.settings,count:'3'},annotations:[]}))
  await page.reload()

  const plan=gate(),lateRun=gate()
  await page.route('**/api/composition-plans?*',async route=>{
    plan.arrive()
    await plan.released
    await route.continue()
  },{times:1})
  let submitted=0
  await page.route('**/api/runs?*',async route=>{
    if(route.request().method()==='POST'&&++submitted===2) {
      lateRun.arrive()
      await lateRun.released
    }
    await route.continue()
  })
  await page.locator('#send').click()
  await plan.reached
  const submittedBatch=(await workspace()).pendingSubmission
  const ids=submittedBatch.ids
  assert.equal(ids.length,3)
  const loading=id=>page.locator(`[data-board-job="${id}"]`)
  const bounds=await Promise.all(ids.map(id=>loading(id).boundingBox()))
  assert.ok(bounds.every(box=>box&&box.x>=0&&box.y>=0&&box.x+box.width<=1248&&box.y+box.height<=680),
    'loading tiles are visible even with an offscreen reference')
  const first=bounds[0]
  const center={x:first.x+first.width/2,y:first.y+first.height/2}
  await page.mouse.move(center.x,center.y)
  await page.mouse.down()
  await page.mouse.move(center.x+68,center.y+43,{steps:6})
  const moved=await loading(ids[0]).boundingBox()
  assert.ok(Math.abs(moved.x-first.x-68)<=2&&Math.abs(moved.y-first.y-43)<=2,'the loading tile moves with the pointer')

  plan.release()
  await lateRun.reached
  const firstRun=await until(async()=> (await api('runs')).runs.find(run=>run.id===ids[0]&&run.status==='done'))
  const finished=page.locator(`[data-board-image="${firstRun.candidates[0].id}"]`)
  await finished.waitFor()
  const landed=await finished.boundingBox()
  assert.ok(Math.abs(landed.x-moved.x)<=2&&Math.abs(landed.y-moved.y)<=2,'the image inherits the pointer position during the drag')
  await page.mouse.move(center.x+82,center.y+56,{steps:3})
  await page.mouse.up()
  const released=await finished.boundingBox()
  assert.ok(Math.abs(released.x-first.x-82)<=2&&Math.abs(released.y-first.y-56)<=2,'the finished image stays where the gesture ends')
  await until(async()=>Math.abs((await workspace()).positions[ids[0]].x-(released.x+5000))<=2)
  await page.getByRole('button',{name:/^Stop .*imag/i}).click()
  await until(async()=>!(await workspace()).pendingSubmission)
  const lateRunResult=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/runs'&&response.request().method()==='POST')
  lateRun.release()
  assert.equal((await lateRunResult).status(),409,'a late submission is blocked by the saved Stop')
  await loading(ids[1]).waitFor({state:'detached'})
  await loading(ids[2]).waitFor({state:'detached'})
  assert.equal(await finished.count(),1,'Stop keeps the completed image')
  assert.equal((await api('runs')).runs.filter(run=>ids.slice(1).includes(run.id)).flatMap(run=>run.candidates).length,0)
  await until(()=>page.locator('#send').isEnabled())
  await api('workspace',json('PUT',{...await workspace(),pendingSubmission:submittedBatch}))
  assert.equal((await workspace()).pendingSubmission,undefined,'a stale workspace save cannot revive a stopped batch')

  await page.getByRole('radio',{name:'Metaphor',exact:true}).click()
  const lateMetaphor=gate()
  await page.route('**/api/metaphors?*',async route=>{
    lateMetaphor.arrive()
    await lateMetaphor.released
    await route.continue()
  },{times:1})
  const context='A shared library makes tools available to more people.'
  await page.getByRole('textbox',{name:'Brief context'}).fill(context)
  await button('Explore metaphors').click()
  await lateMetaphor.reached
  const stoppedCard=(await workspace()).annotations.find(mark=>mark.metaphor?.request)
  const stopMetaphor=page.getByRole('button',{name:/^Stop .*metaphor/i})
  await stopMetaphor.focus()
  await stopMetaphor.press('Enter')
  await until(async()=>{
    const cards=(await workspace()).annotations.filter(mark=>mark.metaphor)
    return cards.length===1&&cards[0].metaphor.context===context&&!cards[0].metaphor.request
  })
  const lateMetaphorResult=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/metaphors')
  lateMetaphor.release()
  assert.equal((await lateMetaphorResult).status(),409)
  const stoppedWorkspace=await workspace()
  await api('workspace',json('PUT',{...stoppedWorkspace,annotations:stoppedWorkspace.annotations.map(mark=>mark.id===stoppedCard.id?stoppedCard:mark)}))
  assert.equal((await workspace()).annotations.find(mark=>mark.id===stoppedCard.id).metaphor.request,undefined)
  assert.equal(await button('Explore metaphors').isEnabled(),true,'the stopped brief can be explored again')

  const nextMetaphor=gate()
  await page.route('**/api/metaphors?*',async route=>{
    nextMetaphor.arrive()
    await nextMetaphor.released
    await route.continue()
  },{times:1})
  const atSend=(await workspace()).camera
  await button('Explore metaphors').click()
  await nextMetaphor.reached
  await page.mouse.move(1160,150)
  await page.mouse.wheel(1700,0)
  await until(async() => (await workspace()).camera.x<atSend.x-1200)
  nextMetaphor.release()
  const options=await until(async()=>{
    const cards=(await workspace()).annotations.filter(mark=>mark.metaphor?.kind==='option')
    return cards.length===3&&cards
  })
  assert.ok(options.every(mark=>{
    const screenX=mark.points[0].x*atSend.zoom+atSend.x
    return screenX>=0&&screenX+224*atSend.zoom<=1248
  }),'metaphor options use the viewport captured before panning')
  assert.deepEqual(errors,[])
  console.log('Generation controls passed: viewport placement, pending drag, result continuity, partial batch Stop and metaphor Stop.')
} finally {
  await browser?.close()
  if(service&&!service.killed)service.kill('SIGTERM')
  await rm(work,{recursive:true,force:true})
}
