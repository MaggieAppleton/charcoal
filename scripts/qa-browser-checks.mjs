import assert from 'node:assert/strict'

export async function checkMarqueeLimit(page,{savedWorkspace,attachmentIds,tile,detachAll}) {
  const selectionCanvas=page.getByRole('region',{name:'Canvas',exact:true})
  for (let i=0;i<3;i++) await selectionCanvas.press('-')
  await savedWorkspace((w)=>w.camera.zoom<.6)
  const boxes=await page.locator('.board-tile').evaluateAll((tiles)=>tiles.map((tile)=>{
    const {left,top,right,bottom}=tile.getBoundingClientRect()
    return {left,top,right,bottom}
  }))
  assert.ok(boxes.length>8)
  await page.mouse.move(Math.max(...boxes.map(b=>b.right))+6,Math.max(...boxes.map(b=>b.bottom))+6)
  await page.mouse.down()
  await page.mouse.move(Math.min(...boxes.map(b=>b.left))-6,Math.min(...boxes.map(b=>b.top))-6,{steps:10})
  await page.mouse.up()
  assert.equal(await page.locator('.board-tile.sel').count(),boxes.length)
  assert.deepEqual(await attachmentIds(page),[])
  await page.getByRole('toolbar',{name:`${boxes.length} selected images`}).getByRole('button',{name:'Add to prompt',exact:true}).click()
  assert.equal((await attachmentIds(page)).length,8)
  assert.equal(await page.locator('.board-tile.sel').count(),boxes.length)
  const viewport=page.viewportSize()
  const editor=page.getByRole('textbox',{name:'Prompt',exact:true})
  const fullPrompt=page.getByRole('button',{name:'Full prompt',exact:true})
  await editor.fill('A long prompt with a sequence of attached images. '.repeat(36))
  await page.setViewportSize({width:390,height:568})
  await fullPrompt.click()
  const select=page.getByRole('button',{name:'Select',exact:true})
  await select.click({trial:true})
  await page.getByRole('button',{name:'Workspace, Board 1',exact:true}).click()
  await page.getByRole('button',{name:'Export project',exact:true}).click({trial:true})
  await page.keyboard.press('Escape')
  const thumbs=page.locator('#tray .thumb')
  await thumbs.first().focus()
  for(let i=0;i<14;i++)await page.keyboard.press('Tab')
  assert.ok(await thumbs.last().evaluate(thumb=>{
    const tray=thumb.closest('#tray')
    const outer=tray.getBoundingClientRect(), inner=thumb.getBoundingClientRect()
    return document.activeElement===thumb && tray.scrollTop>0 && inner.top>=outer.top && inner.bottom<=outer.bottom
  }),'keyboard selection scrolls the last attachment into view')
  await fullPrompt.click()
  await editor.fill('')
  await page.setViewportSize(viewport)
  // Attaching images now places the writing caret beside their inline mentions.
  await selectionCanvas.focus()
  await page.keyboard.press('Delete')
  await tile(page,'s1').waitFor({state:'detached',timeout:3000})
  assert.equal(await page.locator('.board-tile').count(),0)
  await page.keyboard.press('Meta+z')
  await tile(page,'s1').waitFor()
  assert.equal(await page.locator('.board-tile').count(),boxes.length)
  const promptIds=await attachmentIds(page)
  const tileIds=await page.locator('.board-tile').evaluateAll((tiles)=>tiles.map((tile)=>tile.dataset.id))
  const unattached=tile(page,tileIds.find((id)=>!promptIds.includes(id)))
  await unattached.click()
  assert.equal(await unattached.getAttribute('aria-pressed'),'true')
  await page.keyboard.press('Delete')
  await unattached.waitFor({state:'detached',timeout:3000})
  assert.equal(await page.locator('.board-tile').count(),boxes.length-1)
  assert.deepEqual(await attachmentIds(page),promptIds)
  await page.keyboard.press('Meta+z')
  await unattached.waitFor()
  await detachAll(page)
  await selectionCanvas.press('0')
  console.log('Canvas deletion passed for all 12 marquee tiles and for one unattached tile with a full prompt.')
}

export async function checkPlacementHistoryAndDrag(page,{referenceButton,library,references,tile,savedWorkspace,attachmentIds}) {
  await page.waitForFunction((id)=>document.activeElement?.dataset.boardImage===id,references[0])
  await page.keyboard.press('Meta+z')
  await tile(page,references[0]).waitFor({state:'detached',timeout:3000})
  await savedWorkspace((w)=>!w.imageIds.includes(references[0]) && w.referenceIds.includes(references[0]))
  await page.keyboard.press('Meta+Shift+z')
  await tile(page,references[0]).waitFor()
  await referenceButton.click()
  await library.getByRole('button',{name:/^Attach .* to prompt$/}).last().click()
  await page.keyboard.press('Escape')
  await page.locator(`.att[data-id="${references[0]}"] .thumb`).click()
  const placed=tile(page,references[0])
  const positionBefore=(await savedWorkspace((w)=>w.imageIds.includes(references[0]))).positions[references[0]]
  const body=await placed.boundingBox()
  await page.mouse.move(body.x+body.width/2,body.y+body.height/2)
  await page.mouse.down()
  await page.mouse.move(body.x+body.width/2+30,body.y+body.height/2+25,{steps:5})
  await page.mouse.up()
  await savedWorkspace((w)=>w.positions[references[0]].x!==positionBefore.x)
  assert.ok((await attachmentIds(page)).includes(references[1]))
  console.log('Undo and redo of reference placement and dragging with off-canvas references passed.')
}

export async function checkImageRename(page,{referenceButton,library,references,tile,ctx,detachAll}) {
  const renameImage=page.getByRole('dialog',{name:'Rename image',exact:true})
  await referenceButton.click()
  await library.getByRole('button',{name:'Rename layout.png',exact:true}).click()
  await renameImage.getByRole('textbox',{name:'Image name'}).fill('Client layout')
  await renameImage.getByRole('button',{name:'Save name',exact:true}).click()
  await library.getByRole('button',{name:'Rename Client layout',exact:true}).waitFor()
  await page.keyboard.press('Escape')
  await detachAll(page)
  await tile(page,references[0]).click()
  const toolbar=ctx(page,references[0])
  await toolbar.getByRole('button',{name:'Edit',exact:true}).waitFor()
  for (const removed of ['Rename image','Annotate','Edit area'])
    assert.equal(await toolbar.getByRole('button',{name:removed,exact:true}).count(),0,`${removed} left the image toolbar`)
  await page.keyboard.press('Escape')
  await referenceButton.click()
  await library.getByRole('button',{name:'Rename Client layout',exact:true}).click()
  await renameImage.getByRole('textbox',{name:'Image name'}).fill('Final layout reference')
  await renameImage.getByRole('button',{name:'Save name',exact:true}).click()
  await page.keyboard.press('Escape')
  await page.getByRole('button',{name:'Final layout reference',exact:true}).waitFor()
  await page.reload()
  await page.getByRole('button',{name:'Final layout reference',exact:true}).waitFor()
  await referenceButton.click()
  await library.getByRole('button',{name:'Rename Final layout reference',exact:true}).waitFor()
  await page.keyboard.press('Escape')
  console.log('Asset rename passed from the reference library, survived reload, and stays off the image toolbar.')
}

export async function checkNoteDraft(page,tools) {
  const noteTool=tools.getByRole('button',{name:'Note',exact:true})
  const noteEditor=page.getByRole('textbox',{name:'Note',exact:true})
  await noteTool.click()
  await page.mouse.click(675,467)
  await noteEditor.fill('Discard this draft')
  await noteEditor.press('Escape')
  assert.equal(await page.locator('.board-note').count(),0)
  await noteTool.click()
  await page.mouse.click(675,467)
  await noteEditor.fill('Keep this note')
  await page.getByRole('button',{name:'Done',exact:true}).click()
  const note=page.getByRole('button',{name:'Note: Keep this note',exact:true})
  await note.waitFor()
  await page.keyboard.press('Meta+z')
  await note.waitFor({state:'detached',timeout:3000})
  await page.keyboard.press('Meta+Shift+z')
  await note.waitFor()
  await page.getByRole('button',{name:'Edit note',exact:true}).click()
  await noteEditor.fill('Updated note')
  await page.getByRole('button',{name:'Done',exact:true}).click()
  await page.getByRole('button',{name:'Note: Updated note',exact:true}).waitFor()
  console.log('Note cancellation, creation undo/redo, and pointer reopening next to the composer passed.')
}

export async function checkBoardArchive(page,{catalogButton,firstBoard,references,tile}) {
  await catalogButton.focus()
  await page.keyboard.press('Enter')
  const boardRows=page.getByRole('group',{name:'Boards'})
  assert.equal(await boardRows.locator(':focus').innerText(),'Second illustration')
  await page.keyboard.press('ArrowUp')
  assert.equal((await boardRows.locator(':focus').innerText()).trim(),firstBoard.trim())
  await page.keyboard.press('Escape')
  assert.ok(await catalogButton.evaluate(el=>el===document.activeElement))
  await catalogButton.click()
  const generic=page.locator('#workspace-menu .workspace-project-actions')
  for (const removed of [/Rename board/,/Archive board/])
    assert.equal(await generic.getByRole('button',{name:removed}).count(),0,'board actions live on the board row')
  await page.keyboard.press('ArrowRight')
  assert.equal(await page.evaluate(()=>document.activeElement?.getAttribute('aria-label')),'More options for Second illustration')
  await page.keyboard.press('Enter')
  const options=page.getByRole('menu',{name:'Second illustration options'})
  await options.getByRole('menuitem',{name:'Rename',exact:true}).click()
  await page.getByRole('textbox',{name:'Rename Second illustration'}).fill('Second illustration draft')
  await page.getByRole('button',{name:'Save',exact:true}).click()
  await boardRows.getByRole('button',{name:'Second illustration draft',exact:true}).waitFor()
  await page.getByRole('button',{name:'More options for Second illustration draft',exact:true}).click()
  await page.getByRole('menu',{name:'Second illustration draft options'}).getByRole('menuitem',{name:'Rename',exact:true}).click()
  await page.getByRole('textbox',{name:'Rename Second illustration draft'}).fill('Second illustration')
  await page.getByRole('button',{name:'Save',exact:true}).click()
  await boardRows.getByRole('button',{name:'Second illustration',exact:true}).waitFor()
  await page.getByRole('button',{name:'More options for Second illustration',exact:true}).click()
  await options.getByRole('menuitem',{name:'Archive',exact:true}).click()
  assert.match(await page.locator('.workspace-archive-copy').innerText(),/Second illustration/)
  await page.getByRole('button',{name:'Archive',exact:true}).click()
  await tile(page,references[0]).waitFor()
  await catalogButton.click()
  assert.equal(await boardRows.getByRole('button',{name:'Second illustration',exact:true}).count(),0)
  await page.getByRole('button',{name:/^Archived/}).click()
  await page.getByRole('button',{name:'More options for Second illustration',exact:true}).click()
  await options.getByRole('menuitem',{name:'Restore board',exact:true}).click()
  await page.locator('#workspace-menu').waitFor({state:'detached'})
  await catalogButton.click()
  await boardRows.getByRole('button',{name:'Second illustration',exact:true}).click()
  await page.waitForFunction(()=>document.querySelector('#prompt')?.textContent==='Second board draft')
  console.log('Board archive and keyboard navigation passed: focus, fallback board, restore, and retained draft.')
}

export async function checkStyleLifecycle(page) {
  await page.locator('#styleBtn').click()
  const styleSwitch=page.locator('#styleSwitch')
  await styleSwitch.click()
  await page.getByRole('menuitem',{name:'New style',exact:true}).click()
  const styleName=page.getByRole('textbox',{name:'Style name',exact:true})
  await styleName.fill('QA rule set')
  await styleName.press('Enter')
  await page.getByRole('button',{name:'New rule',exact:true}).click()
  await page.getByRole('textbox',{name:'Name',exact:true}).fill('Vintage washes')
  await page.getByRole('button',{name:'Save as version 1',exact:true}).click()
  await page.getByRole('button',{name:'Remove rule',exact:true}).click()
  assert.equal(await page.getByRole('button',{name:'Vintage washes',exact:true}).count(),0)
  await page.getByRole('button',{name:'Version history',exact:true}).click()
  await page.getByRole('button',{name:/^Version 1/}).click()
  await page.getByRole('button',{name:'Restore as draft',exact:true}).click()
  await page.getByRole('button',{name:'Vintage washes',exact:true}).click()
  await page.getByRole('button',{name:'Remove rule',exact:true}).click()
  await page.getByRole('button',{name:'Save as version 2',exact:true}).click()
  await page.getByRole('button',{name:'Version history',exact:true}).click()
  await page.getByRole('button',{name:/^Version 1/}).click()
  assert.match(await page.locator('.style-version-view').innerText(),/Vintage washes/)

  await styleSwitch.click()
  await page.getByRole('menuitem',{name:'Archive style',exact:true}).click()
  const archive=page.getByRole('group',{name:'Archive style'})
  assert.match(await archive.innerText(),/QA rule set/)
  await archive.getByRole('button',{name:'Archive style',exact:true}).click()
  assert.equal(await page.locator('#styleName').innerText(),'No style')
  await styleSwitch.click()
  await page.getByRole('menuitem',{name:/^Archived styles/}).press('ArrowRight')
  await page.getByRole('menuitem',{name:'Restore QA rule set',exact:true}).click()
  assert.equal(await page.locator('#styleName').innerText(),'QA rule set')
  await page.getByRole('button',{name:'Version history',exact:true}).click()
  await page.getByRole('button',{name:/^Version 2/}).waitFor()
  await page.getByRole('button',{name:/^Version 1/}).waitFor()
  console.log('Style lifecycle passed: remove rule, retained prior version, archive and restore.')
}

export async function checkCrossBoardCopyPaste(page,{catalogButton,firstBoard,tile,samplePng}) {
  const switchBoard=async(name)=>{
    await catalogButton.click()
    await page.getByRole('group',{name:'Boards'}).getByRole('button',{name:name.trim(),exact:true}).click()
  }
  const tileMeta=async()=>page.locator('.board-tile').evaluateAll((tiles)=>tiles.map((el)=>{
    const rect=el.getBoundingClientRect()
    const hit=el.querySelector('.board-tile-hit')
    const img=el.querySelector('img')
    return {
      id:el.dataset.id,
      name:hit?.getAttribute('data-tip')??'',
      selected:el.classList.contains('sel'),
      x:rect.x,y:rect.y,width:rect.width,height:rect.height,
      loaded:Boolean(img?.complete && img.naturalWidth>0),
    }
  }))

  // 1. Multi-image Ctrl+C on Board 1 -> Ctrl+V on Board 2 (macOS Ctrl shortcuts)
  await tile(page,'walkers').click()
  await tile(page,'leaves').click({modifiers:['Shift']})
  assert.equal(await page.locator('.board-tile.sel').count(),2)
  const sourceCtrl=(await tileMeta()).filter((item)=>item.selected)
  assert.equal(sourceCtrl.length,2)
  const ctrlDx=sourceCtrl[1].x-sourceCtrl[0].x
  const ctrlDy=sourceCtrl[1].y-sourceCtrl[0].y

  await page.keyboard.press('Control+c')
  await page.locator('.status-toast-quiet').waitFor()
  assert.equal(await page.locator('.status-toast-quiet').innerText(),'Copied 2 images')

  await switchBoard('Second illustration')
  await page.getByRole('button',{name:'Import images',exact:true}).waitFor()

  const [ctrlCopyRes]=await Promise.all([
    page.waitForResponse((res)=>new URL(res.url()).pathname==='/api/assets/copy'&&res.request().method()==='POST'),
    page.keyboard.press('Control+v'),
  ])
  assert.equal(ctrlCopyRes.status(),201)
  await page.waitForFunction(()=>document.querySelectorAll('.board-tile').length===2)
  await page.waitForFunction(()=>Array.from(document.querySelectorAll('.board-tile img')).every((img)=>img.complete && img.naturalWidth>0))
  const pastedCtrl=await tileMeta()
  assert.equal(pastedCtrl.length,2)
  assert.ok(pastedCtrl.every((item)=>item.selected && item.loaded))
  assert.deepEqual(pastedCtrl.map((item)=>item.name),sourceCtrl.map((item)=>item.name))
  assert.ok(Math.abs((pastedCtrl[1].x-pastedCtrl[0].x)-ctrlDx)<1.5)
  assert.ok(Math.abs((pastedCtrl[1].y-pastedCtrl[0].y)-ctrlDy)<1.5)
  assert.ok(Math.abs(pastedCtrl[0].width-sourceCtrl[0].width)<1.5)
  assert.ok(Math.abs(pastedCtrl[1].height-sourceCtrl[1].height)<1.5)

  // Verify persistence across reload on Board 2
  await page.waitForTimeout(250)
  await page.reload()
  await page.waitForFunction(()=>document.querySelectorAll('.board-tile').length===2)
  const reloaded=await tileMeta()
  assert.deepEqual(reloaded.map((item)=>item.name),sourceCtrl.map((item)=>item.name))

  // 2. Multi-image Cmd+C on Board 1 -> Cmd+V on Board 2 (native clipboard events) + single-step Undo/Redo
  await switchBoard(firstBoard)
  await tile(page,'walkers').waitFor()
  const firstBoardTiles=await tileMeta()
  const resultTile=firstBoardTiles.find((item)=>item.id!=='walkers'&&item.id!=='leaves')
  assert.ok(resultTile,'expected an additional image on the first board')
  await tile(page,resultTile.id).click()
  await tile(page,'walkers').click({modifiers:['Shift']})
  assert.equal(await page.locator('.board-tile.sel').count(),2)
  const sourceCmd=(await tileMeta()).filter((item)=>item.selected)
  await page.keyboard.press('Meta+c')
  await page.waitForFunction(()=>document.querySelector('.status-toast-quiet')?.textContent==='Copied 2 images')

  await switchBoard('Second illustration')
  await page.waitForFunction(()=>document.querySelectorAll('.board-tile').length===2)
  const [cmdCopyRes]=await Promise.all([
    page.waitForResponse((res)=>new URL(res.url()).pathname==='/api/assets/copy'&&res.request().method()==='POST'),
    page.keyboard.press('Meta+v'),
  ])
  assert.equal(cmdCopyRes.status(),201)
  await page.waitForFunction(()=>document.querySelectorAll('.board-tile').length===4)
  const afterCmdPaste=await tileMeta()
  assert.equal(afterCmdPaste.filter((item)=>item.selected).length,2)
  const newlyPasted=afterCmdPaste.filter((item)=>item.selected)
  assert.deepEqual(newlyPasted.map((item)=>item.name),sourceCmd.map((item)=>item.name))

  // Single undo removes both pasted images cleanly; redo restores both
  await page.keyboard.press('Meta+z')
  await page.waitForFunction(()=>document.querySelectorAll('.board-tile').length===2)
  await page.keyboard.press('Meta+Shift+z')
  await page.waitForFunction(()=>document.querySelectorAll('.board-tile').length===4)

  // 3. Same-board copy/paste offsets by (+24, +24) when in view, and Cut + Undo works
  const firstTile=afterCmdPaste[0]
  await tile(page,firstTile.id).click()
  await page.keyboard.press('Control+c')
  const [sameRes]=await Promise.all([
    page.waitForResponse((res)=>new URL(res.url()).pathname==='/api/assets/copy'&&res.request().method()==='POST'),
    page.keyboard.press('Control+v'),
  ])
  assert.equal(sameRes.status(),201)
  await page.waitForFunction(()=>document.querySelectorAll('.board-tile').length===5)
  const sameCopied=(await tileMeta()).find((item)=>item.selected)
  assert.ok(sameCopied)
  assert.ok(Math.abs(sameCopied.x-(firstTile.x+24))<2)
  assert.ok(Math.abs(sameCopied.y-(firstTile.y+24))<2)

  // Cut selected image with Control+x, verify removed, then undo restores it
  await page.keyboard.press('Control+x')
  await page.waitForFunction(()=>document.querySelectorAll('.board-tile').length===4)
  await page.keyboard.press('Meta+z')
  await page.waitForFunction(()=>document.querySelectorAll('.board-tile').length===5)

  // Cut with Meta+x and verify editable focus does not hijack Ctrl+V
  await tile(page,sameCopied.id).click()
  await page.keyboard.press('Meta+x')
  await page.waitForFunction(()=>document.querySelectorAll('.board-tile').length===4)
  await page.locator('#prompt').focus()
  await page.keyboard.press('Control+v')
  await page.waitForTimeout(150)
  assert.equal(await page.locator('.board-tile').count(),4)

  // 4. External OS image in native paste takes precedence over stale internal Charcoal clipboard
  await page.getByRole('region',{name:'Canvas',exact:true}).focus()
  const [uploadRes]=await Promise.all([
    page.waitForResponse((res)=>new URL(res.url()).pathname==='/api/assets'&&res.request().method()==='POST'),
    page.evaluate((bytes)=>{
      const dt=new DataTransfer()
      dt.items.add(new File([new Uint8Array(bytes)],'external-clipboard.png',{type:'image/png'}))
      const event=new ClipboardEvent('paste',{clipboardData:dt,bubbles:true,cancelable:true})
      window.dispatchEvent(event)
    },Array.from(samplePng)),
  ])
  assert.equal(uploadRes.status(),201)
  await page.waitForFunction(()=>document.querySelectorAll('.board-tile').length===5)
  assert.ok((await tileMeta()).some((item)=>item.name==='external-clipboard.png'))

  // Return to Board 1 cleanly
  await switchBoard(firstBoard)
  await tile(page,'walkers').waitFor()
  console.log('Cross-board copy/cut/paste passed: Ctrl and Cmd shortcuts, relative layout, reload, undo/redo, same-board offset, editable guard, and external clipboard precedence.')
}
