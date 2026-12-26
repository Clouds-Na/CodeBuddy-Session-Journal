'use strict'
const vscode = require('vscode')
const path = require('node:path')
const fs = require('node:fs/promises')
const crypto = require('node:crypto')
const {markdown} = require('./journal')
const {readPreview,related,inLibrary,bookmark,destination}=require('./fork')
const render = require('./view')
const {numberMessages,select}=require('./export')
const ui = vscode.window
const message = e=>ui.showErrorMessage('会话拾记 · '+e.message)

async function choose() {
  const option = await ui.showQuickPick(['从本机 CodeBuddy 会话库选择','打开单个 JSONL 文件'],{title:'会话拾记 · 仅读取所选会话'})
  if (!option) return
  if (option.startsWith('打开')) {
    const result = await ui.showOpenDialog({canSelectMany:false,filters:{'会话文件':['jsonl']}})
    return result?.[0]?.fsPath
  }
  const root = path.join(require('node:os').homedir(),'.codebuddy','projects')
  const dirs = await fs.readdir(root,{withFileTypes:true})
  const project = await ui.showQuickPick(dirs.filter(d=>d.isDirectory()).map(d=>d.name).sort(),{title:'选择项目',placeHolder:'输入项目名筛选'})
  if (!project) return
  const folder = path.join(root,project)
  return require('./history').chooseSession(ui,folder)
}

async function saveSelection(body) {
  const uri=await ui.showSaveDialog({filters:{Markdown:['md']},saveLabel:'另存选段'})
  if(!uri) return
  if(uri.scheme!=='file'||path.extname(uri.fsPath).toLowerCase()!=='.md')
    throw Error('请使用本地 Markdown 文件。')
  const dir=await fs.realpath(path.dirname(uri.fsPath))
  if(dir.split(path.sep).includes('会话日志')) throw Error('请将选段保存到自动日志目录以外。')
  try {await fs.writeFile(uri.fsPath,body,{flag:'wx',mode:0o600})}
  catch(e) {
    if(e.code==='EEXIST') throw Error('文件已存在，请选择新文件名。')
    throw e
  }
  ui.showInformationMessage('已另存 Markdown 选段。分享前请检查敏感信息。')
}

async function open(source,library=path.join(require('node:os').homedir(),'.codebuddy','projects')) {
  let file = source || await choose()
  if (!file) return
  const log = await readPreview(file)
  if (!log.messages.length) return void ui.showWarningMessage('未读取到可展示的会话正文，请检查文件格式。')
  const panel = ui.createWebviewPanel('journal.session','会话拾记',vscode.ViewColumn.Active,{enableScripts:true,localResourceRoots:[]})
  const available=inLibrary(file,library)
  async function readLabels(source) {
    if(!available) return
    return require('./identity').projectIds(source).catch(()=>undefined)
  }
  let snapshot,rows,revision=0,loading,disposed=false,sequence=0
  const history=[]
  let targets=new Map()
  panel.onDidDispose?.(()=>{disposed=true})
  function update(next,source,labels,position,marked=false,depth=history.length) {
    const title = next.title || next.messages.find(m=>m.role==='user')?.body.split('\n')[0].slice(0,60) || '会话记录'
    if(labels) next.branch.labels=labels
    const numbered=numberMessages(next.messages)
    const html=render(next,title,crypto.randomBytes(18).toString('hex'),numbered,revision+1,available,
      {back:depth>0,position,marked})
    file=source
    snapshot=next
    rows=numbered
    revision++
    targets.clear()
    const short=labels?.get(next.branch.id)
    panel.title='会话拾记 · '+title.slice(0,36)+(short?' · '+short:'')
    panel.webview.html=html
  }

  function location(input) {
    // Pass only bounded numbers and booleans back into the next page.
    const turn=Number.isSafeInteger(input?.turn)?Math.min(rows.at(-1).turn,Math.max(0,input.turn)):0
    const offset=Number.isFinite(input?.offset)?Math.max(-1e7,Math.min(input.offset,1e7)):0
    return {turn,offset,expanded:input?.expanded===true}
  }

  async function navigate(action) {
    const back=action.type==='back',refresh=action.type==='refresh'
    const target=back?history.at(-1):targets.get(action.id)
    if(!refresh && (!available || !target)) return
    const ticket=++sequence
    const active=()=>!disposed && ticket===sequence
    try {
      const {next,source}=refresh?{next:await readPreview(file),source:file}:
        await destination(file,snapshot,library,target)
      const labels=await readLabels(source)
      if(!active()) return
      if(!next.messages.length) return ui.showWarningMessage('未读到正文，保留之前的预览。')
      let position=location(action.position)
      let previous
      if(back) position=target.position
      else if(!refresh) {
        previous={...bookmark(snapshot.branch.id,snapshot),position}
        const parent=target.group==='parent'
        const empty=!parent && !next.branch.added
        position={turn:target.point+(parent||empty?0:1),offset:0,empty}
      }
      update(next,source,labels,position,!!previous,history.length+(back?-1:previous?1:0))
      if(back) history.pop()
      if(previous) {
        history.push(previous)
        if(history.length>50) history.shift()
      }
    } catch {
      if(active()) ui.showWarningMessage('会话已变化或无法读取，保留当前预览。请刷新后重试。')
    }
  }

  panel.webview.onDidReceiveMessage(async action=>{
    try {
      if(disposed || !action || action.revision!==revision) return
      const {type}=action
      if(['jump','back','refresh'].includes(type)) return await navigate(action)
      if(type==='related') {
        if(!available || loading===revision) return
        const version=loading=revision
        const cancelled=()=>disposed || version!==revision
        const reply={type:'related',revision}
        const links=new Map()
        try {
          reply.data=await related(file,snapshot,library,cancelled,links)
          if(!cancelled()) targets=links
        } catch {reply.error='会话已变化或无法读取，请刷新预览后重试。'}
        finally {if(loading===version) loading=undefined}
        if(!cancelled()) await panel.webview.postMessage(reply)
        return
      }
      if(type==='pick') return await open()
      if(type==='copy') {
        await vscode.env.clipboard.writeText(markdown(snapshot))
        return ui.showInformationMessage('已复制 Markdown 正文。分享前请检查敏感信息。')
      }
      if(type==='save') {
        const body = markdown(snapshot)
        const uri = await ui.showSaveDialog({filters:{Markdown:['md']},saveLabel:'保存会话'})
        if (!uri || disposed || action.revision!==revision) return
        if (!uri.path.toLowerCase().endsWith('.md')) throw Error('请选择 .md 文件。')
        await vscode.workspace.fs.writeFile(uri,Buffer.from(body,'utf8'))
        return ui.showInformationMessage('会话已保存。分享前请检查敏感信息。')
      }
      if(!['estimate','copySelection','saveSelection','users'].includes(type)) return
      const options=type==='users'?{mode:'all',role:'user'}:action.options
      let result
      try {result=select(snapshot,rows,options)}
      catch(e) {
        if(type!=='estimate') throw e
        return panel.webview.postMessage({revision,seq:action.seq,error:e.message})
      }
      if(type==='estimate') return panel.webview.postMessage({revision,seq:action.seq,summary:result.summary})
      if(type==='saveSelection') return await saveSelection(result.body)
      await vscode.env.clipboard.writeText(result.body)
      const what=type==='users'?'条用户发言':'条消息'
      ui.showInformationMessage('已复制 '+result.summary.messages+' '+what+'，保留原轮号。分享前请检查敏感信息。')
    } catch(e){message(e)}
  })
  const labels=await readLabels(file)
  if(!disposed) update(log,file,labels)
}
function logTarget(uri) {
  if (uri?.scheme!=='file' || !uri.fsPath) return
  const project=vscode.workspace.getWorkspaceFolder(uri)
  if (project?.uri.scheme!=='file') return
  const {fold}=require('./auto')
  const root=project.uri.fsPath
  const file=uri.fsPath
  if (fold(path.dirname(file))===fold(path.join(root,'会话日志','日志')) && path.extname(file)==='.md')
    return {root,file}
}

async function chooseLog(label) {
  const {identity}=require('./state')
  const items=[]
  for (const project of vscode.workspace.workspaceFolders || []) {
    if (project.uri.scheme!=='file') continue
    const root=project.uri.fsPath
    const base=path.join(root,'会话日志'),dir=path.join(base,'日志')
    if (!await identity(base) || !await identity(dir)) continue
    for (const entry of await fs.readdir(dir,{withFileTypes:true})) {
      if (!entry.isFile() || !entry.name.endsWith('.md')) continue
      items.push({label:entry.name,description:project.name,detail:root,
        root,file:path.join(dir,entry.name)})
    }
  }
  if (!items.length) {
    ui.showWarningMessage('当前工作区没有找到会话日志。请打开已生成「会话日志 → 日志」的本地项目。')
    return
  }
  // A preview label is not a file identity, especially in multi-root workspaces.
  items.sort((a,b)=>Number(b.label===label)-Number(a.label===label) || a.label.localeCompare(b.label,'zh-CN'))
  return ui.showQuickPick(items,{title:'会话拾记 · 选择要检查的日志',
    placeHolder:'当前页面未提供日志路径，请按文件名或项目选择',matchOnDescription:true,matchOnDetail:true})
}

async function check(uri,signal) {
  const ws=vscode.workspace
  const tab=ui.tabGroups?.activeTabGroup?.activeTab
  // A custom Markdown tab can be active while activeTextEditor is stale.
  const target=logTarget(uri) || logTarget(tab ? tab.input?.uri : ui.activeTextEditor?.document.uri)
    || await chooseLog(tab?.label)
  if (!target) return
  const {root,file}=target
  const {inspect,report}=require('./check')
  const {fold}=require('./auto')
  const dirty=pathName=>ws.textDocuments.some(d=>d.isDirty && d.uri.scheme==='file' && fold(d.uri.fsPath)===fold(pathName))
  const options={root,file,library:path.join(require('node:os').homedir(),'.codebuddy','projects'),
    dirty:()=>dirty(file),tableDirty:dirty}
  const result=await ui.withProgress({
    location:vscode.ProgressLocation.Notification,title:'会话拾记 · 正在核对 '+path.basename(file)
  },()=>inspect(options))
  signal(fold(file),'检查',result.status)
  const nonce=result.snapshot?crypto.randomBytes(18).toString('hex'):undefined
  const panel=ui.createWebviewPanel('journal.integrity','完整性检查 · '+result.status,
    vscode.ViewColumn.Active,{enableScripts:!!nonce,localResourceRoots:[]})
  panel.webview.html=report(path.basename(file),result,nonce)
  if (!nonce) return
  let running=false,finished=false
  panel.webview.onDidReceiveMessage(async action=>{
    if(running || finished) return
    running=true
    try {
      const {repair,saveCopy}=require('./repair')
      if(action==='diff') await showDiff(result.snapshot)
      if(action==='copy') {
        const dest=await ui.showSaveDialog({filters:{Markdown:['md']},saveLabel:'另存重建副本',
          defaultUri:vscode.Uri.file(path.join(root,result.snapshot.data.name+'-重建副本.md'))})
        if (!dest) return
        if (dest.scheme!=='file') throw Error('请保存到本地文件。')
        await saveCopy(dest.fsPath,result.snapshot.expected,root)
        ui.showInformationMessage('副本已保存，原文件和续写进度未变。')
      }
      if(action==='repair' && !result.blocked) {
        const answer=await repair(options,result,async name=>{
          const choice=await ui.showWarningMessage('确认替换「'+name+'」的全部正文？',
            {modal:true,detail:'手写批注将从正文移除。先备份原件至会话日志/.backup，每个会话保留最近 3 份。用量表不变。'},
            '备份并修复')
          if(choice==='备份并修复') signal(fold(file),'忙碌','正在修复',{root})
          return choice==='备份并修复'
        })
        if (!answer) return
        signal(fold(file),'检查',answer.result.status)
        finished=true
        panel.title='修复后复检 · '+answer.result.status
        panel.webview.html=report(path.basename(file),answer.result)
        const notice=answer.result.status==='一致'?'修复完成，复检一致。':'已写入，请重新检查。'
        const notify=answer.warning || answer.result.status!=='一致'?ui.showWarningMessage:ui.showInformationMessage
        if(await notify(notice+answer.warning+' 备份位于 '+answer.backup,'查看备份')==='查看备份')
          await vscode.commands.executeCommand('revealFileInOS',vscode.Uri.file(answer.backup))
      }
    } catch(e){message(e)} finally {if(action==='repair') signal(fold(file),'结束');running=false}
  })
}

const comparisons=new Map()
async function showDiff(s) {
  const id=crypto.randomUUID()
  const pair=['当前日志','重建预览'].map(label=>vscode.Uri.from({scheme:'journal-compare',path:'/'+id+'/'+label+'.md'}))
  comparisons.set(pair[0].toString(),s.actual)
  comparisons.set(pair[1].toString(),s.expected)
  try {
    await vscode.commands.executeCommand('vscode.diff',pair[0],pair[1],s.data.name+' · 当前日志 ↔ 重建预览')
  } catch(e) {
    for(const uri of pair) comparisons.delete(uri.toString())
    throw e
  }
}

exports.activate = context=>{
  const ws=vscode.workspace
  context.subscriptions.push(ws.registerTextDocumentContentProvider('journal-compare',{
    provideTextDocumentContent:uri=>comparisons.get(uri.toString())
  }),ws.onDidCloseTextDocument(d=>comparisons.delete(d.uri.toString())))
  const {signal}=require('./status').start(vscode,context,undefined,open)
  context.subscriptions.push(
    vscode.commands.registerCommand('journal.projectUsage',()=>require('./projectView').openProject(
      vscode,path.join(require('node:os').homedir(),'.codebuddy','projects')).catch(message)),
    vscode.commands.registerCommand('journal.check',uri=>check(uri,signal).catch(message)),
    vscode.commands.registerCommand('journal.open',()=>open().catch(message)))
  require('./auto').start(vscode,context,signal)
}
