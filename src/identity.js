'use strict'
const fs=require('node:fs/promises')
const path=require('node:path')

// Only adjacent sorted IDs can share the longest prefix. Never use these labels for lookup.
function shortIds(input) {
  const ids=[...new Set(input)].sort()
  function common(id,other='') {
    let n=0
    while(n<id.length && id[n]===other[n]) n++
    return n
  }
  return new Map(ids.map((id,i)=>{
    const length=Math.max(8,common(id,ids[i-1])+1,common(id,ids[i+1])+1)
    return [id,id.slice(0,length)]
  }))
}

const stamp=s=>[s.dev,s.ino,s.size,s.mtimeMs,s.ctimeMs].join(':')
const idsOf=entries=>entries.filter(e=>e.isFile() && e.name.endsWith('.jsonl')).map(e=>e.name.slice(0,-6))

// Cache only the current directory listing for status polling, never the conversations.
let last
async function projectIds(file) {
  const dir=path.dirname(file)
  const stat=await fs.lstat(dir)
  if(!stat.isDirectory()) throw Error('会话目录不可用。')
  const version=stamp(stat)
  if(last?.dir===dir && last.version===version && last.labels.has(path.basename(file,'.jsonl')))
    return last.labels
  const labels=shortIds(idsOf(await fs.readdir(dir,{withFileTypes:true})))
  last={dir,version,labels}
  return labels
}

module.exports={shortIds,stamp,idsOf,projectIds}
