import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createStyleLibrary,mergeStyleLists} from '../src/style-library.ts'

const style = (id,name=id) => ({id,name,version:1,rules:[],examples:[],dirty:false})
const conflict = () => Object.assign(new Error('Styles changed on another board.'),{status:409})

test('a style list merge keeps local edits and adds styles made elsewhere', () => {
  const merged = mergeStyleLists([style('a','Edited')],[style('a','Old'),style('b')])
  assert.deepEqual(merged.map(s=>[s.id,s.name]),[['a','Edited'],['b','b']])
})

test('the style library loads the shared list for any board and tracks its revision', async () => {
  const seen=[]
  const library=createStyleLibrary({
    load:async(board)=>{seen.push(board);return {styles:[style('a')],revision:4}},
    save:async()=>{throw new Error('unused')},
  })
  assert.deepEqual((await library.load('second')).map(s=>s.id),['a'])
  assert.equal(library.revision(),4)
  assert.deepEqual(seen,['second'])
})

test('the style library sends saves in order with the latest revision', async () => {
  let revision=1
  const sent=[]
  const library=createStyleLibrary({
    load:async()=>({styles:[],revision}),
    save:async(_board,state)=>{
      sent.push(state.revision)
      if (state.revision!==revision) throw conflict()
      revision++
      return {styles:state.styles,revision}
    },
  },1)
  await Promise.all([library.save('a',[style('x')]),library.save('b',[style('x'),style('y')])])
  assert.deepEqual(sent,[1,2])
  assert.equal(library.revision(),3)
})

test('a save that loses a race reloads and keeps styles from both boards', async () => {
  let remote={styles:[style('other')],revision:7}
  const library=createStyleLibrary({
    load:async()=>remote,
    save:async(_board,state)=>{
      if (state.revision!==remote.revision) throw conflict()
      remote={styles:state.styles,revision:remote.revision+1}
      return remote
    },
  },3)
  const saved=await library.save('a',[style('mine')])
  assert.deepEqual(saved.map(s=>s.id),['mine','other'])
  assert.equal(library.revision(),8)
})

test('a failed save does not block later saves', async () => {
  let fail=true
  const library=createStyleLibrary({
    load:async()=>({styles:[],revision:0}),
    save:async(_board,state)=>{
      if (fail) {fail=false;throw new Error('offline')}
      return {styles:state.styles,revision:state.revision+1}
    },
  })
  await assert.rejects(library.save('a',[style('x')]),/offline/)
  assert.deepEqual((await library.save('a',[style('x')])).map(s=>s.id),['x'])
})
