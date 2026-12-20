import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {setTimeout as delay} from 'node:timers/promises';
import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
export async function probe(profile, resources, electronPid) {
  assert.equal(process.env.GITHUB_ACTIONS,'true');
  const conn=JSON.parse(readFileSync(join(profile,'cua-connection.json'),'utf8'));
  assert.equal(conn.mode,'embedded');
  assert.equal(resolve(conn.mcpCommand).toLowerCase(),resolve(resources,'cua-driver.exe').toLowerCase());
  const title='QA '+randomUUID();
  const fixture=spawn(resolve('probe.exe'),[String(electronPid),title],{stdio:'inherit'});
  const proxy=join(process.env.RUNNER_TEMP,'unpacked','resources','cua-driver.exe');
  assert(readFileSync(proxy).equals(readFileSync(conn.mcpCommand)));
  const client=spawn(proxy,conn.mcpArgs,{env:{...process.env,...conn.mcpEnv},windowsHide:true});
  client.on('error',err=>console.error('client failed',err.message));
  const lines=createInterface({input:client.stdout});
  let id=0;
  const send=data=>client.stdin.write(JSON.stringify({jsonrpc:'2.0',...data})+'\n');
  function rpc(method,params){
    const key=++id;
    return new Promise((ok,no)=>{
      const listener=line=>{
        let response;
        try{response=JSON.parse(line)}catch{return}
        if(response.id!==key)return;
        clearTimeout(timer);lines.off('line',listener);
        if(response.error)no(new Error(response.error.message));else ok(response.result);
      };
      const timer=setTimeout(()=>{lines.off('line',listener);no(Error(method+' timeout'))},7000);
      lines.on('line',listener);send({method,params,id:key});
    });
  }
  const call=(name,args)=>rpc('tools/call',{name,arguments:args});
  try{
    await rpc('initialize',{protocolVersion:'2024-11-05',capabilities:{},clientInfo:{name:'msix-qa',version:'1'}});
    send({method:'notifications/initialized'});
    const pid=fixture.pid;
    assert(pid);
    const windows=async()=> (await call('list_windows',{pid,on_screen_only:false})).structuredContent.windows.filter(w=>w.pid===pid);
    let win;
    for(let n=0;n<20&&!win;n++){await delay(250);win=(await windows()).find(w=>w.title===title)}
    assert(win,'fixture missing');
    const target={pid,window_id:win.window_id};
    assert(target.window_id);
    const read=(include_screenshot=false)=>call('get_window_state',{...target,include_screenshot,tree_format:'elements'});
    const shot=await read(true);
    const screenshot=shot.content.some(c=>c.type==='image'&&c.data?.length>250);
    console.log('QA screenshot',screenshot,shot.content.map(c=>c.type));
    const elements=async()=> (await read()).structuredContent.elements;
    const find=async name=>(await elements()).find(e=>e.name===name||e.label===name);
    const edit=await find('Trial input');
    assert(edit?.element_token,'editable field missing');
    const text='Trial714';
    const schema=(await rpc('tools/list',{})).tools.filter(t=>['type_text','press_key'].includes(t.name));
    console.log('QA advertised keyboard',JSON.stringify(schema.map(t=>[t.name,Object.keys(t.inputSchema.properties),t.inputSchema.required,t.inputSchema.properties.delivery_mode?.enum])));
    const diagnostic=r=>[r.isError,r.structuredContent?.effect,r.content?.find(c=>c.type==='text')?.text?.slice(0,350)];
    const typed=await call('type_text',{...target,element_token:edit.element_token,text,delivery_mode:'background'});
    await delay(350);
    let field=await find('Trial input');
    let keyboard=field?.value===text;
    console.log('QA type_text targeted',keyboard,...diagnostic(typed));
    if(!keyboard&&field?.value===''){
      const second=await call('type_text',{...target,text,element_token:field.element_token});
      await delay(300);
      field=await find('Trial input');
      keyboard=field?.value===text;
      console.log('QA type_text default',keyboard,...diagnostic(second));
    }
    if(!keyboard && field?.element_token){
      await call('set_value',{...target,element_token:field.element_token,value:text,delivery_mode:'background'});
      field=await find('Trial input');
    }
    for(const delivery_mode of ['background','foreground']){
      const key=await call('press_key',{...target,key:'F6',delivery_mode});
      await delay(300);
      const received=(await windows()).some(w=>w.title===title+' key F6');
      console.log('QA key F6',delivery_mode,received,...diagnostic(key));
      if(received)break;
    }
    const button=await find('Check entry');
    assert(button?.element_token);
    await call('click',{...target,element_token:button.element_token,delivery_mode:'background'});
    await delay(400);
    const after=await windows();
    const clicked=after.some(w=>w.title.startsWith(title+' clicked '));
    console.log('QA app-owned driver',JSON.stringify({screenshot,keyboard,entered:field?.value===text,clicked,verified:after.some(w=>w.title===title+' clicked '+text)}));
    assert(clicked && keyboard && screenshot && after.some(w=>w.title===title+' clicked '+text));
  }finally{fixture.kill();lines.close();client.kill()}
}
