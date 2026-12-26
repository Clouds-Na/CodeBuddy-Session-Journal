'use strict'
const path=require('node:path')
const fs=require('node:fs/promises')
const streams=require('node:fs')
const {parse}=require('./journal')
const {identify}=require('./fork')
const {shortIds,stamp,idsOf}=require('./identity')

const cache=new Map()
const batchSize=20
async function snapshot(file) {
  const stat=await fs.lstat(file)
  if(!stat.isFile() || !stat.size) return
  return {version:stamp(stat),time:stat.mtimeMs}
}

async function metadata(item,signal) {
  const {file,id,version}=item
  const hit=cache.get(file)
  if(hit?.version===version) return hit
  const log=await parse(streams.createReadStream(file,{encoding:'utf8',signal}))
  if((await snapshot(file))?.version!==version) throw Error('会话已变化')
  const {kind,parentId,inherited,added}=identify(log,id)
  const title=log.title?.replace(/\s+/g,' ').trim().slice(0,256) || '未命名会话'
  const value={version,title,kind,parentId,inherited,added}
  cache.delete(file)
  cache.set(file,value)
  if(cache.size>512) cache.delete(cache.keys().next().value)
  return value
}

function describe(meta,labels) {
  if(meta.kind==='root') return '原会话 · 共 '+meta.added+' 轮'
  if(meta.kind!=='fork') return '来源待确认'
  const parent=labels.get(meta.parentId)||meta.parentId
  const added=meta.added?'新增 '+meta.added+' 轮':'暂无新增'
  return '父 '+parent+' · 第 '+meta.inherited+' 轮后分叉 · '+added+'（本地标记）'
}

async function chooseSession(ui,folder) {
  if(!(await fs.lstat(folder)).isDirectory()) throw Error('会话目录不可用。')
  const ids=idsOf(await fs.readdir(folder,{withFileTypes:true}))
  const labels=shortIds(ids)
  const entries=[]
  for(let i=0;i<ids.length;i+=64) {
    const batch=await Promise.all(ids.slice(i,i+64).map(async id=>{
      const file=path.join(folder,id+'.jsonl')
      const info=await snapshot(file).catch(()=>null)
      if(!info) return
      return {id,file,...info,label:'正在读取标题…',description:labels.get(id)+'  ·  '+new Date(info.time).toLocaleString('zh-CN'),
        detail:'按完整 ID 或短 ID 搜索'}
    }))
    entries.push(...batch.filter(Boolean))
  }
  if(!entries.length) {
    await ui.showInformationMessage('此项目暂无非空的会话记录。')
    return
  }
  entries.sort((a,b)=>b.time-a.time || a.id.localeCompare(b.id))
  const controller=new AbortController()
  const picker=ui.createQuickPick()
  picker.title='选择会话 · '+path.basename(folder)
  picker.matchOnDescription=true
  picker.matchOnDetail=true
  picker.keepScrollPosition=true
  let closed=false,loaded=0
  function publish(keepSelection=true) {
    if(closed) return
    const active=keepSelection && picker.activeItems[0]?.file
    const query=picker.value.trim().toLowerCase()
    const items=entries.map(item=>({...item,alwaysShow:!!query && item.id.toLowerCase().includes(query)}))
    picker.items=items
    if(active) {
      const match=items.find(i=>i.file===active)
      if(match) picker.activeItems=[match]
    }
    picker.busy=loaded<entries.length
    picker.placeholder='搜索标题、ID 或分叉轮次'+(picker.busy?' · 已读取 '+loaded+' / '+entries.length:'')
  }
  async function populate() {
    // Limit concurrent readers and publish the newest batch before older sessions.
    for(let start=0;start<entries.length && !closed;start+=batchSize) {
      const batch=entries.slice(start,start+batchSize)
      for(let i=0;i<batch.length && !closed;i+=3) {
        await Promise.all(batch.slice(i,i+3).map(async item=>{
          try {
            const meta=await metadata(item,controller.signal)
            item.label=meta.title
            item.detail=describe(meta,labels)
          } catch {
            item.label='会话已变化或无法读取'
            item.detail='请重新打开历史列表'
          }
        }))
      }
      loaded+=batch.length
      publish()
    }
  }
  const selected=await new Promise((resolve,reject)=>{
    function finish(item,error) {
      if(closed) return
      closed=true
      controller.abort()
      picker.dispose()
      if(error) reject(error)
      else resolve(item)
    }
    picker.onDidChangeValue(()=>publish(false))
    picker.onDidAccept(()=>{
      const item=picker.selectedItems[0]||picker.activeItems[0]
      if(item) finish(item)
    })
    picker.onDidHide(()=>finish())
    publish()
    picker.show()
    populate().catch(e=>finish(undefined,e))
  })
  if(!selected) return
  if((await snapshot(selected.file).catch(()=>null))?.version!==selected.version) {
    await ui.showWarningMessage('会话已变化或被移除，请重新打开历史列表。')
    return
  }
  return selected.file
}

module.exports={chooseSession}
