'use strict'
const fs = require('node:fs/promises')
const path = require('node:path')
const {randomUUID} = require('node:crypto')
const execFile = require('node:util').promisify(require('node:child_process').execFile)

async function stat(file) {
  try {return await fs.lstat(file)} catch(e) {if(e.code!=='ENOENT') throw e}
}
async function identity(dir) {
  const s=await stat(dir)
  if (!s) return null
  if (!s.isDirectory()) throw Error('日志目录不可用或为链接：'+dir)
  return [s.dev,s.ino,s.birthtimeMs].join(':')
}
function safeName(value) {
  return typeof value==='string' && value.length>0 && !/[<>:"/\\|?*\x00-\x1f]/.test(value)
}

// A store is valid for one scan and one physical output directory only.
async function store(root,active=()=>true) {
  const base=path.join(root,'会话日志')
  const dir=path.join(base,'.state')
  let generation=await identity(base)
  let folder=generation && await identity(dir)
  const filename=key=>{
    if (!/^[a-f0-9]{64}$/.test(key)) throw Error('无效的会话标识')
    return path.join(dir,key+'.json')
  }
  async function guard() {
    if (!active() || await identity(base)!==generation || (generation && await identity(dir)!==folder)) {
      throw Error('日志目录已经变化，已取消旧任务。')
    }
  }
  async function ensure() {
    await guard()
    if (!generation) {
      await fs.mkdir(base)
      generation=await identity(base)
    }
    if (!folder) {
      await fs.writeFile(path.join(base,'.gitignore'),'*\n',{flag:'wx'}).catch(e=>{if(e.code!=='EEXIST') throw e})
      await fs.mkdir(dir)
      folder=await identity(dir)
      await hide(dir)
    }
    await guard()
  }
  async function update(key,value) {
    await guard()
    if (!folder) throw Error('状态目录尚未初始化')
    const file=filename(key)
    const tmp=file+'.'+randomUUID()+'.tmp'
    await fs.writeFile(tmp,JSON.stringify(value),{flag:'wx',mode:0o600})
    try {
      await guard()
      await fs.rename(tmp,file)
    } finally {await fs.rm(tmp,{force:true})}
  }
  async function get(key) {
    await guard()
    const file=filename(key)
    const s=folder && await stat(file)
    if (s) {
      if (!s.isFile() || s.size>4*1024*1024) throw Error('状态文件不可用：'+file)
      const handle=await fs.open(file,'r')
      let data
      try {data=JSON.parse(await handle.readFile('utf8'))} finally {await handle.close()}
      const offset=data?.summaryOffset ?? data?.footerBytes
      if (!safeName(data?.name) || !data.outputs || !Number.isSafeInteger(offset) ||
          offset<0 || offset>data.outputs[1]?.size) throw Error('状态格式异常：'+file)
      return data
    }
  }
  return {get,update,ensure,guard,get generation(){return generation}}
}

async function hide(dir) {
  if (process.platform==='win32') {
    await execFile(path.join(process.env.SystemRoot,'System32','attrib.exe'),['+H',dir],{windowsHide:true})
  }
}

// One extension host per window. A skipped automatic scan retries on its next tick.
const busy=new Set()
async function exclusive(key,task,automatic=false) {
  if (busy.has(key)) {
    if (automatic) return
    throw Error('此会话正在写入，请稍后重新检查。')
  }
  busy.add(key)
  try {return await task()} finally {busy.delete(key)}
}

module.exports={store,identity,hide,exclusive}
