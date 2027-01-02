// @vitest-environment happy-dom
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Bot, ConfigStatus, InstanceInfo } from "@/state/store";
import type { PaidTranscript } from "./paid-transcript";
import { confirmedLimit, recoveryRoute, usePaidRecovery } from "./paid-recovery";

const fixture = vi.hoisted(() => ({ read:vi.fn() }));
vi.mock("@/state/store", () => ({api:fixture.read}));
const email = "owner@example.test";
const plan = {ready:true, accountId:"buyer", email, plan:"plus" as const, ends:Date.now()+86400000, sessionScope:"a", remaining:0, exhausted:true};
const sub: InstanceInfo = {instanceId:"claude", driverKind:"claudeAgent", access:"subscription", displayName:"Sub",
  snapshot:{state:"available",authenticated:true,account:{email}},models:{default:"m",options:[{id:"m",label:"m"}]}};
const key: InstanceInfo = {...sub,instanceId:"openai",access:"api",driverKind:"openai-compat",displayName:"OpenAI",
  snapshot:{state:"available",authenticated:true,billing:"metered"}};
const config = {openai:{configured:true,last4:"abcd"}} as ConfigStatus;
const withBackup = {...config,automaticRecovery:{enabled:true,backup:{instanceId:"openai",model:"m"}}};
const instances = [sub,key];
let serial = 0;
let root:Root;
let bot:Bot;
let result:ReturnType<typeof usePaidRecovery>;
const leave = vi.fn();
const refresh = vi.fn();
type Props = { empty?:boolean; status?:Partial<typeof plan> & {settling?:boolean; checkedAt?:number}; membership?:string; revision?:number; settings?:ConfigStatus };
function Probe({empty=true,status,membership="membership-a",revision=0,settings=config}: Props) {
  const transcript:PaidTranscript = {
    scope:"chat", paidMode:true, setPaidMode:vi.fn(), owner:plan.accountId, history:[], update:vi.fn(), remove:vi.fn(),
    plan:{snapshot:{...plan,checkedAt:Date.now(),...status},membership,refresh,accountRevision:revision,requiresSignIn:false,failed:false,busy:false},
  };
  result = usePaidRecovery({bot, transcript, empty, leave, config:settings, instances});
  return null;
}
const render = (props:Props = {}) => flushSync(() => root.render(createElement(Probe,props)));
const enable = () => flushSync(() => result.option!.toggle());
const settle = () => new Promise(resolve=>setTimeout(resolve,0));
beforeEach(() => {
  root = createRoot(document.createElement("div"));
  bot = {id:"bot"+ ++serial,modelSelection:{instanceId:"claude",model:"m"}} as Bot;
  vi.clearAllMocks();
  fixture.read.mockImplementation(async (path:string)=>path==="/api/config"?config:{instances});
});
afterEach(() => flushSync(()=>root.unmount()));

it("only accepts a verified final limit with no unsettled work", () => {
  expect(confirmedLimit(plan)).toBe(true);
  expect(confirmedLimit({...plan,creditAvailable:true})).toBe(false);
  for (const extra of [{remaining:0.01},{exhausted:undefined},{exhausted:false},{settling:true},{pending:true},{receiptReview:true},{reconciling:true},{ready:false},{ends:1},{next:1}])
    expect(confirmedLimit({...plan,...extra})).toBe(false);
});

it("requires a verified subscription or an explicitly identified metered connection", () => {
  expect(recoveryRoute(bot,instances,config,email)?.label).toContain("Sub");
  expect(recoveryRoute(bot,instances,config,"different@test")).toBeUndefined();
  for (const snapshot of [{unverified:true},{busy:true},{authenticated:false},{authenticated:undefined},{account:{}}])
    expect(recoveryRoute(bot,[{...sub,snapshot:{...sub.snapshot,...snapshot}} as InstanceInfo],config,email)).toBeUndefined();
  bot.modelSelection = {instanceId:"openai",model:"m"};
  expect(recoveryRoute(bot,instances,config,email)?.label).toContain("API");
  expect(recoveryRoute(bot,instances,{...config,openai:undefined},email)).toBeUndefined();
  expect(recoveryRoute(bot,instances,{...config,openai:{configured:true,last4:"abcd"}},email)?.id)
    .not.toBe(recoveryRoute(bot,instances,{...config,openai:{configured:true,last4:"efgh"}},email)?.id);
});

it("never probes a private source before consent or for a nonempty or pending chat", async () => {
  render();
  expect(result.option?.checked).toBe(false);
  expect(fixture.read).not.toHaveBeenCalled();
  render({empty:false});
  enable();
  render({status:{exhausted:false}});
  render({status:{settling:true}});
  render({status:{checkedAt:Date.now()-60_000}});
  await settle();
  expect(leave).not.toHaveBeenCalled();
  expect(fixture.read).not.toHaveBeenCalled();
  render();
  await vi.waitFor(()=>expect(leave).toHaveBeenCalledTimes(1));
  expect(fixture.read.mock.calls.map(([path])=>path)).toEqual(["/api/instances?fresh=1","/api/config"]);
  expect(fixture.read.mock.calls.every(([,init])=>!init.body&&!init.method)).toBe(true);
});

it("invalidates consent if an enabled ACP backup changes on the server", async () => {
  render({settings:withBackup});
  enable();
  await vi.waitFor(()=>expect(result.option?.checked).toBe(false));
  expect(leave).not.toHaveBeenCalled();
});

it("gives bot-specific backups priority and invalidates permission if their target changes", () => {
  bot.fallback=[{instanceId:"openai",model:"m"}];
  render({empty:false,settings:withBackup});
  enable();
  render({empty:false});
  expect(result.option?.checked).toBe(true);
  bot={...bot,fallback:[]};
  render();
  expect(result.option?.checked).toBe(false);
  expect(leave).not.toHaveBeenCalled();
});

it.each(["typing","session","account","dismiss"])("ignores an old provider check after %s", async change => {
  let resume!:()=>void;
  const wait = new Promise<void>(resolve=>{resume=resolve;});
  fixture.read.mockImplementationOnce(async()=>{await wait; return {instances};});
  render();
  enable();
  expect(fixture.read).toHaveBeenCalledTimes(2);
  if(change==="typing") render({empty:false});
  else if(change==="session") render({membership:"new"});
  else if(change==="account") render({revision:1});
  else enable();
  resume();
  await settle();
  expect(leave).not.toHaveBeenCalled();
});
