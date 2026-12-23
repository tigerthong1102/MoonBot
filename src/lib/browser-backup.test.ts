import {expect,it} from "vitest";
import {readConversations} from "./browser-backup";
const sample=(parentId:string|null=null)=>JSON.stringify({
  format:"startupbot-workspace",version:1,tables:{meta:[{owner:"fixture"}],
    agents:[{data:JSON.stringify({name:"Ken",tasks:[{threadId:"a",title:"Main",webLeaf:"1"}]})}],
    messages:["1","2"].map(id=>({thread:"a",data:JSON.stringify({id,parentId,at:1,role:"user",kind:"text",text:id,tools:["discard"]})}))}
});
it("keeps the selected branch and only portable fields",()=>{
  expect(readConversations(sample())).toEqual([{owner:"fixture",label:"Ken · Main",title:"Main",messages:[{text:"1",at:1,role:"user"}]}]);
});
it("rejects invalid, cyclic and incomplete files",()=>{
  for(const text of ["{}",sample("1"),sample("missing")])expect(()=>readConversations(text)).toThrow();
});
