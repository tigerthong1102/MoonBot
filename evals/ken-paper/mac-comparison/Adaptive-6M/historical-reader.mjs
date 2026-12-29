// Read-only transport for market history, isolated from the pinned execution monitor.
import {spawn} from 'node:child_process'
import {createInterface} from 'node:readline'
import {join} from 'node:path'
export async function historicalReader(){
 const cli=spawn(join(process.env.HOME,'.local/bin/codex'),['app-server','--listen','stdio://'],{stdio:['pipe','pipe','ignore']})
 const pending=new Map()
 let n=0
 function close(){
  for(const [,reject] of pending.values())reject(new Error('connector stopped'))
  pending.clear();cli.stdin.end();cli.kill()
 }
 cli.once('error',close);cli.once('exit',close);cli.stdin.on('error',()=>{})
 const send=o=>cli.stdin.write(JSON.stringify(o)+'\n')
 const rpc=(method,params)=>new Promise((ok,bad)=>{
  const id=++n
  const timeout=setTimeout(()=>{pending.delete(id);bad(Error('timeout '+method))},25000)
  pending.set(id,[x=>{clearTimeout(timeout);ok(x)},err=>{clearTimeout(timeout);bad(err)}])
  send({id,method,params})
 })
 createInterface({input:cli.stdout}).on('line',line=>{
  try{
   const x=JSON.parse(line)
   if(x.method){if(x.id!=null)send({id:x.id,error:{code:-32601,message:'Interactive operation unavailable'}});return}
   const cb=pending.get(x.id);if(!cb)return
   pending.delete(x.id)
   if(x.error)cb[1](Error(String(x.error.message).slice(0,155)));else cb[0](x.result)
  }catch{}
 })
 try{
  await rpc('initialize',{clientInfo:{name:'ken-paper-history',version:'1.0.0'},capabilities:{experimentalApi:true}})
  send({method:'initialized'})
  const {thread}=await rpc('thread/start',{ephemeral:true,cwd:process.cwd(),sandbox:'read-only'})
  const threadId=thread.id
  const {data}=await rpc('mcpServerStatus/list',{threadId,serverName:'codex_apps'})
  const server=data.find(x=>x.name==='codex_apps')
  if(!Object.keys(server?.tools??{}).some(k=>k.includes('alpaca')))throw Error('Paper market data unavailable')
  const read=async(tool,args={})=>{
   if(!['get_stock_bars','get_calendar','get_corporate_actions','get_clock'].includes(tool))throw Error('Historical data only')
   const result=await rpc('mcpServer/tool/call',{threadId,server:'codex_apps',tool:'alpaca_paper_trading.'+tool,arguments:args})
   if(result.isError){
    const message=result.content?.[0]?.text??''
    throw Error('Alpaca '+tool+' unavailable '+(message.match(/HTTP error [0-9]+/)?.[0]??''))
   }
   return result.structuredContent?.data??result.content
  }
  return {read,close}
 }catch(e){close();throw e}
}
