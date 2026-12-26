'use strict'
const path=require('node:path')
const fs=require('node:fs/promises')
const {sessionKey,projectName}=require('./auto')
const {store,identity}=require('./state')
const {outputs}=require('./increment')
const command='genie.chat.getActiveConversationId'

// This is a private CodeBuddy command. A missing command must never block recording.
async function activeId(commands,timeout=1200) {
  let timer
  try {
    const id=await Promise.race([
      commands.executeCommand(command),
      new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('timeout')),timeout)})
    ])
    if(!id) return {reason:'等待对话'}
    if(typeof id!=='string'||!/^[a-zA-Z0-9_-]{1,160}$/.test(id)) return {reason:'会话未匹配'}
    return {id}
  } catch {return {reason:'会话不可用'}}
  finally {clearTimeout(timer)}
}

async function regular(file) {
  try {
    const s=await fs.lstat(file)
    if(s.isFile()) return s
  } catch(e) {if(e.code!=='ENOENT') throw e}
}

async function locate(roots,library,id) {
  const matches=[]
  for(const root of roots) {
    const folder=path.join(library,projectName(root))
    if(!await identity(folder)) continue
    const source=path.join(folder,id+'.jsonl')
    const stat=await regular(source)
    if(stat) matches.push({root,source,stat,key:sessionKey(root,path.basename(source))})
  }
  if(matches.length!==1) return {reason:matches.length?'会话归属不明':'等待会话记录'}
  return matches[0]
}

async function details(session) {
  const {root,key,stat}=session
  const base=path.join(root,'会话日志')
  const state=await store(root)
  const data=await state.get(key)
  if(!data) return {...session,reason:'等待记录'}
  const dirs=['日志','Token消费记录'].map(name=>path.join(base,name))
  const files=dirs.map(dir=>path.join(dir,data.name+'.md'))
  const result={...session,data,files:[]}
  for(const [i,dir] of dirs.entries()) {
    if(await identity(dir) && await regular(files[i])) result.files[i]=files[i]
  }
  if(!result.files[0]||!result.files[1]) return {...result,reason:'文件缺失'}
  if(data.pending) return {...result,reason:'写入待确认'}
  const stamps=await outputs(files)
  if(stamps.some((s,i)=>s.stamp!==data.outputs[i]?.stamp)) return {...result,reason:'文件有变动'}
  if(data.sourceMark!==stat.mtimeMs+':'+stat.size) return {...result,reason:'等待同步'}
  return result
}

module.exports={activeId,locate,details,command}
