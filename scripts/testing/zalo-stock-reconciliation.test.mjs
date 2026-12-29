import {afterEach,beforeEach,describe,expect,it,vi} from "vitest";
import {shopFixture} from "./zalo-shop-fixture.mjs";
import {stockReplyStatus} from "../../apps/ai-pilot/zalo-care.mjs";

const chicken="Cơm gà",vegan="Cơm chay";
const q="Khi nào có đủ 2 suất cơm gà báo em nhé";
let test,now;
const sync=()=>test.command("sync");
async function count(name,amount){
  const row=await sync();
  return test.command("inventory",{operation:"count",amount,name,authority:row.authority,consent:true},row);
}
async function say(text,user="first"){
  expect((await test.hook(test.event(user,text,{date:++now}))).status).toBe(200);
  return sync();
}
async function reply(text){
  const row=await sync(),ticket=row.tickets[0];
  return test.command("ticketReply",{id:ticket.id,ticketVersion:ticket.version,authority:row.authority,text,consent:true},row);
}
const messages=()=>test.bot.sent.filter(m=>m.chat_id==="room-first").map(m=>m.text);

describe("stock checks for a returning customer",()=>{
  beforeEach(async()=>{
    vi.stubEnv("STARTUPBOT_ZALO_OFFICIAL_PILOT","1");
    vi.stubEnv("STARTUPBOT_ZALO_OFFICIAL_WEBHOOK_PILOT","1");
    now=Date.now();
    test=await shopFixture();
    test.f.settings.zaloShop.clock=()=>now;
    test.f.settings.zaloInboxDesk=true;
    await test.f.reopen();
    const row=await test.activate();
    await test.command("inventory",{operation:"enable",authority:row.authority,consent:true,name:chicken},row);
    await count(chicken,0);
  });
  afterEach(async()=>{try{await test?.f.close();}finally{test=undefined;vi.unstubAllEnvs();}});

  it.each(["recount","correction"])("retains the shop's denial after delivery until a matching %s",async mode=>{
    await say(q);
    const original=(await count(chicken,2)).tickets[0];
    const answer="Dạ bên chị hết cơm gà rồi em nhé.";
    await reply(answer);
    await vi.waitFor(()=>expect(messages()).toContain(answer));
    await test.f.reopen();
    now+=4000;
    await count(vegan,2);
    const next=await say(q);
    expect(next.tickets[0]).toMatchObject({id:original.id,state:"open"});
    expect(next.tickets[0].check.vi).toContain(chicken);
    expect(await test.command("attention")).toMatchObject({count:1});
    expect(messages().at(-1)).toBe(answer);
    expect(next.orders).toHaveLength(0);
    await say(q,"second");
    await vi.waitFor(()=>expect(test.bot.sent.some(m=>m.chat_id==="room-second" && m.text.includes("Hiện có đủ 2"))).toBe(true));
    if(mode==="recount")await count(chicken,2);
    else{
      const correction="Dạ cơm gà có đủ 2 suất rồi.";
      await reply(correction);
      await vi.waitFor(()=>expect(messages()).toContain(correction));
      now+=16*60_000;
    }
    await say(q);
    await vi.waitFor(()=>expect(messages().at(-1)).toContain("Hiện có đủ 2 Cơm gà"));
  });
});

it.each([
  ["Cơm gà","Dạ bên chị hết cơm gà rồi em nhé.","review"],
  ["Cơm gà","Cơm gà, cơm chay đều hết rồi.","review"],
  ["Cơm gà","Cơm gà, cơm chay đều có rồi.","confirmed"],
  ["Cơm gà","Cơm chay, có rồi.",undefined],
  ["Cơm gà","Hết cơm chay rồi, cơm gà có rồi.","confirmed"],
  ["Cơm gà","Cơm gà có rồi. Không có chỗ đậu xe.","confirmed"],
  ["Cơm gà","Cơm gà hết 45.000 đồng.",undefined],
  ["Bia","Bia không cồn có rồi.",undefined],
  ["Bia không cồn","Bia không cồn có rồi.","confirmed"],
  ["Cà phê","Dạ cà phê đã hết rồi ạ.","review"],
  ["Trà không đường","Dạ trà không đường có hàng rồi ạ.","confirmed"],
  ["Cơm gà","Cơm gà đã hết nên không nhận thêm đơn.","review"],
  ["Cơm gà","Cơm gà có rồi, đúng không?",undefined],
  ["Cơm chay","Nếu cơm gà và cơm chay có rồi, mình sẽ báo.",undefined],
  ["Coffee","Coffee is sold out and not available until Friday.","review"],
  ["Tea","If coffee and tea are in stock, I will let you know.",undefined],
])("identifies the stock clause for %s in %s",(name,text,expected)=>{
  const item={name,explicit:true,count:1};
  const products=[...new Set([name,"Cơm gà","Cơm chay","Bia không cồn","Bia","Tea","Coffee"])].map(name=>({name}));
  expect(stockReplyStatus(text,"",item,products)).toBe(expected);
});

it.each([
  ["Coffee","Coffee and tea are available."],
  ["Cơm gà","Cả cơm gà và cơm chay đều có rồi nhé."],
])("recognizes a shared predicate with a single tracked item · %s",(name,text)=>{
  const item={name,count:1,explicit:true};
  expect(stockReplyStatus(text,"",item,[item])).toBe("confirmed");
});
