'use strict'
const path=require('node:path')
const os=require('node:os')
const {activeId,locate,details}=require('./session')
const {fold}=require('./auto')
const {projectIds}=require('./identity')

const num=v=>Number.isFinite(v)?v.toLocaleString('zh-CN',{maximumFractionDigits:6}):'未知'
function display(s,enabled,activity,review) {
  const c=s.data?.cursor,u=c?.usage||{}
  const rate=u.prompt_tokens>0 && Number.isFinite(u.prompt_cache_hit_tokens)?
    (100*u.prompt_cache_hit_tokens/u.prompt_tokens).toFixed(1)+'%':'未知'
  let label=s.reason||'等待对话',icon='book'
  if(c&&!s.reason) {label='已同步 '+c.turns+' 轮';icon='check'}
  if(['文件有变动','文件缺失','写入待确认','状态读取失败'].includes(s.reason)) icon='warning'
  if(review==='有差异') {label='存在差异';icon='warning'}
  if(activity?.kind==='错误') {label='记录失败';icon='error'}
  if(activity?.kind==='忙碌') {label=activity.text;icon='sync~spin'}
  if(!enabled) {label='已暂停';icon='debug-pause'}
  const text='$('+icon+') 会话拾记 · '+(s.recent?'最近 · ':'')+label
  const lines=['会话拾记 · '+label]
  if(s.recent) lines.push('无法识别当前会话，以下为最近同步的会话。')
  if(s.root) lines.push('项目  '+path.basename(s.root))
  if(s.id) lines.push('会话 ID  '+s.id)
  if(s.data) {
    lines.push((s.recent?'最近同步':'当前会话')+'  '+s.data.title+(s.short && s.short!==s.id?' · '+s.short:''))
    if(c) lines.push('已记录  '+num(c.turns)+' 轮','累计 Token  '+num(u.total_tokens),
      '累计积分  '+num(u.credit),'缓存命中率  '+rate)
    if(c?.partial) lines.push('用量记录不完整，仅汇总可用数据。')
    if(s.data.syncedAt) lines.push('最后同步  '+new Date(s.data.syncedAt).toLocaleString('zh-CN'))
    if(review) lines.push('最近一次完整性检查  '+review)
  }
  if(activity?.kind==='错误') lines.push(activity.text)
  if(!enabled) lines.push('自动记录已关闭，适用于所有项目。')
  lines.push('单击打开快捷菜单')
  return {text,tooltip:lines.join('\n')}
}

function start(vscode,context,library=path.join(os.homedir(),'.codebuddy','projects'),preview) {
  const ws=vscode.workspace,ui=vscode.window
  const item=ui.createStatusBarItem(vscode.StatusBarAlignment.Right,30)
  item.name='会话拾记'
  item.command='journal.menu'
  const jobs=new Map(),reviews=new Map()
  let alive=true,current={},recent,flight,again=false
  const roots=()=> (ws.workspaceFolders||[]).filter(f=>f.uri.scheme==='file').map(f=>f.uri.fsPath)
  const enabled=()=>ws.getConfiguration('journal').get('autoSave',true)
  const paint=()=>{
    if(!alive) return
    const review=current.files?.[0] && reviews.get(fold(current.files[0]))
    const activity=jobs.get(current.files?.[0] && fold(current.files[0])) || jobs.get(current.key) || jobs.get(current.root)
    const view=display(current,enabled(),activity,review)
    if(item.text!==view.text) item.text=view.text
    if(item.tooltip!==view.tooltip) item.tooltip=view.tooltip
  }
  function signal(key,kind,text,ref) {
    if(!alive || !ws.isTrusted) return
    if(kind==='历史') {
      if(!recent || recent.time<ref.time) recent=ref
      return
    }
    if(kind==='清空') {
      if(recent?.root===key) recent=undefined
      if(current.root===key) current={}
      for(const [id,x] of jobs) if(x.root===key) jobs.delete(id)
      for(const file of reviews.keys()) if(file.startsWith(fold(key+path.sep))) reviews.delete(file)
    } else if(kind==='同步') {
      jobs.delete(key)
      jobs.delete(ref.root)
      recent={...ref,time:Date.now()}
      if(ref?.file) reviews.delete(fold(ref.file))
    } else if(kind==='检查') {
      jobs.delete(key)
      if(text==='一致' && current.files?.[0] && fold(current.files[0])===key) jobs.delete(current.key)
      reviews.set(key,text)
    } else if(kind==='结束') jobs.delete(key)
    else jobs.set(key,{kind,text,root:ref?.root})
    paint()
    if(kind!=='忙碌') void refresh()
  }

  async function update() {
    let next={reason:'等待对话'}
    const folders=roots()
    if(!folders.length) next.reason='等待项目'
    else {
      const {id,reason}=await activeId(vscode.commands)
      if(!alive) return
      const fallback=!id && reason==='会话不可用' && folders.includes(recent?.root)
      if(id||fallback) {
        const hit=await locate(fallback?[recent.root]:folders,library,id||recent.id)
        if(hit.key) {
          try {next=await details(hit)}
          catch {next={...hit,reason:'状态读取失败'}}
          next.id=path.basename(hit.source,'.jsonl')
          const labels=await projectIds(hit.source).catch(()=>null)
          next.short=labels?.get(next.id)||next.id
          if(fallback) next.recent=true
        } else next=hit
      } else next={reason}
    }
    if(!alive) return
    current=next
    paint()
  }
  function refresh() {
    if(!alive) return
    if(flight) {again=true;return flight}
    flight=(async()=>{
      do {
        again=false
        try {await update()} catch {current={reason:'状态读取失败'};paint()}
      } while(again && alive)
    })().finally(()=>{flight=undefined})
    return flight
  }

  async function menu() {
    await refresh()
    const target=current
    const wasEnabled=enabled()
    const choices=[]
    const add=(id,label)=>choices.push({id,label})
    const prefix=target.recent?'最近同步的':'当前'
    if(target.source && preview) add('preview','预览与导出'+prefix+'会话')
    if(target.files?.[0]) add('body','打开'+prefix+'会话日志')
    if(target.files?.[1]) add('stats','打开'+prefix+' Token 消费记录')
    if(target.files?.[0]) {
      add('folder','在文件管理器中显示日志')
      add('check','检查日志完整性')
    }
    add('history','查看历史会话')
    add('project','查看项目用量')
    add('toggle',enabled()?'暂停自动记录（所有项目）':'恢复自动记录（所有项目）')
    add('settings','打开插件设置')
    const choice=await ui.showQuickPick(choices,{title:'会话拾记 · '+(target.data?.title||target.reason||'快捷操作')+(target.short?' · '+target.short:'')})
    if(!choice) return
    const run=(...args)=>vscode.commands.executeCommand(...args)
    switch(choice.id) {
      case 'history':return run('journal.open')
      case 'project':return run('journal.projectUsage')
      case 'toggle':
        await ws.getConfiguration('journal').update('autoSave',!wasEnabled,vscode.ConfigurationTarget.Global)
        return refresh()
      case 'settings':return run('workbench.action.openSettings','@ext:local-journal.codebuddy-session-journal')
    }
    await refresh()
    if(current.key!==target.key || current.recent!==target.recent ||
        current.files?.[0]!==target.files[0] || current.files?.[1]!==target.files[1])
      return ui.showWarningMessage('会话或文件已经变化，请重新打开快捷菜单。')
    if(choice.id==='preview') return preview(target.source)
    const uri=vscode.Uri.file(target.files[choice.id==='stats'?1:0])
    if(choice.id==='check') return run('journal.check',uri)
    if(choice.id==='folder') return run('revealFileInOS',uri)
    return run('vscode.open',uri)
  }

  context.subscriptions.push(item,vscode.commands.registerCommand('journal.menu',()=>menu().catch(e=>ui.showErrorMessage(e.message))))
  item.text='$(book) 会话拾记'
  item.show()
  if(ws.isTrusted) {
    const timer=setInterval(()=>{if(ui.state?.focused!==false&&!flight) void refresh()},1500)
    context.subscriptions.push({dispose(){alive=false;clearInterval(timer)}},
      ws.onDidChangeWorkspaceFolders(()=>{recent=undefined;jobs.clear();reviews.clear();void refresh()}),
      ws.onDidChangeConfiguration(e=>{if(e.affectsConfiguration('journal.autoSave')) {jobs.clear();paint();void refresh()}}),
      ui.onDidChangeWindowState(e=>{if(e.focused) void refresh()}))
    void refresh()
  }
  return {signal,refresh,menu}
}
module.exports={start,display}
