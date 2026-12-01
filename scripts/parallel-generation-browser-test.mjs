import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {chromium} from 'playwright'

const work=await mkdtemp(join(tmpdir(),'charcoal-parallel-generation-'))
const port=process.env.CHARCOAL_TEST_PORT??'4376'
const url='http://127.0.0.1:'+port
let service,browser

function gate() {
  let open
  const closed=new Promise(resolve=>{open=resolve})
  return {closed,open}
}
async function until(predicate) {
  for(let attempt=0;attempt<220;attempt++) {
    const result=await predicate()
    if(result)return result
    await delay(60)
  }
  assert.fail('Timed out waiting for parallel requests')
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
  const api=async path=>{
    const response=await fetch(url+'/api/'+path)
    assert.ok(response.ok)
    return response.json()
  }
  await page.goto(url)
  const editor=page.getByRole('textbox',{name:'Prompt',exact:true})
  const send=page.locator('#send')
  await page.locator('#setBtn').click()
  await page.getByRole('radiogroup',{name:'Variations',exact:true}).getByRole('radio',{name:'2',exact:true}).click()
  await page.keyboard.press('Escape')
  const firstPlan=gate(),secondPlan=gate()
  const plans=[]
  await page.route('**/api/composition-plans?*',async route=>{
    if(route.request().method()==='POST') {
      plans.push(route.request().postDataJSON())
      if(plans.length===1) await firstPlan.closed
      else if(plans.length===2) await secondPlan.closed
    }
    await route.continue()
  })
  const jobs=()=>page.locator('[data-board-job]').evaluateAll(nodes=>nodes.map(node=>node.dataset.boardJob))
  const firstPrompt='A lighthouse half lost in fog.'
  const thirdPrompt='An empty kite caught in an apple tree.'
  await editor.fill(firstPrompt)
  await send.click()
  await until(()=>plans.length===1)
  const firstIds=await jobs()
  assert.equal(firstIds.length,2)
  await send.click({timeout:6500})
  await until(()=>plans.length===2)
  const secondIds=(await jobs()).filter(id=>!firstIds.includes(id))
  assert.equal(secondIds.length,2)
  assert.notEqual(plans[0].id,plans[1].id)
  assert.equal(plans[0].userBrief,plans[1].userBrief,'a deliberate repeat freezes a new request for the same prompt')
  await editor.fill(thirdPrompt)
  await send.click({timeout:6500})
  await until(()=>plans.length===3)
  const finished=await until(async()=>{
    const {runs}=await api('runs')
    return runs.length===2&&runs.every(run=>run.status==='done')&&runs
  })
  assert.match(plans[2].userBrief,/An empty kite caught in an apple tree\./)
  assert.ok(finished.some(run=>run.id===plans[2].id)&&finished.every(run=>![...firstIds,...secondIds].includes(run.id)),
    'a later batch can render while both earlier planners are still blocked')
  assert.equal(await editor.innerText(),thirdPrompt)
  await until(async()=> (await jobs()).length===4)
  await page.getByRole('button',{name:'Stop image generation',exact:true}).click()
  await until(async()=> (await jobs()).length===2)
  assert.deepEqual((await jobs()).sort(),firstIds.sort(),'Stop removes the latest unfinished batch only')
  const blocked=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/composition-plans')
  secondPlan.open()
  assert.equal((await blocked).status(),409)
  firstPlan.open()
  await until(async()=>{
    const {runs}=await api('runs')
    return firstIds.every(id=>runs.some(run=>run.id===id&&run.status==='done'))
  })

  await page.getByRole('radio',{name:'Metaphor',exact:true}).click()
  const firstMetaphor=gate()
  await page.route('**/api/metaphors?*',async route=>{
    await firstMetaphor.closed
    await route.continue()
  },{times:1})
  const brief=page.getByRole('textbox',{name:'Brief context',exact:true})
  const explore=page.getByRole('button',{name:'Explore metaphors',exact:true})
  const briefs=async()=> (await api('state')).workspace.annotations.filter(mark=>mark.metaphor)
  await brief.fill('Sharing tools means each neighbour can own fewer of them.')
  await explore.click()
  await until(async()=> (await briefs()).some(mark=>mark.metaphor.kind==='brief'&&mark.metaphor.request))
  await page.getByRole('button',{name:'Clear brief draft',exact:true}).click()
  await brief.fill('A complex approval process makes small decisions slow.')
  await explore.click()
  await until(async()=> (await briefs()).filter(mark=>mark.metaphor.kind==='option').length===3)
  firstMetaphor.open()
  const cards=await until(async()=>{
    const marks=await briefs()
    return marks.filter(mark=>mark.metaphor.kind==='option').length===6&&marks
  })
  assert.equal(new Set(cards.filter(mark=>mark.metaphor.kind==='option').map(mark=>mark.metaphor.briefId)).size,2)
  assert.deepEqual(errors,[])
  console.log('Parallel generation passed: repeat and edited batches accepted during planning, out-of-order completion, scoped Stop, separate metaphor briefs.')
} finally {
  await browser?.close()
  if(service&&!service.killed)service.kill('SIGTERM')
  await rm(work,{recursive:true,force:true})
}
