import {expect,it} from "vitest";
import {allowedInputs,roleFor,workKinds,readyFor} from "../../apps/ai-pilot/opc-roles.js";
import {draft} from "../../apps/ai-pilot/opc-drafts.mjs";
import {companyText} from "../../apps/ai-pilot/opc-copy.js";

const input={
  name:"Owner",locale:"en",source:"Owner facts",goal:"Improve retention",stage:"existing",template:"agency",
  product:"A design service",audience:"Local businesses",brand:"Plain language",performance:"Five responses",
  customer:"Mai",question:"Price for a month?",consent:true,quote:"Private terms",priority:"Prepare a trial",
  blocker:"Contact unavailable",deadline:"2026-12-18",updatedAt:1000,cashSource:"December cash book",
  cash:"2026-12,VND,0,450\n2026-12-01,A,in,450",
};
const boundaries={
  brief:"name locale source updatedAt goal stage priority deadline blocker customer question",
  sales:"name locale source customer question consent product quote",
  cash:"name locale cashSource updatedAt cash",
  marketing:"name locale source audience goal brand product performance",
  week:"name locale source template stage goal product audience priority blocker",
};

it.each(Object.entries(boundaries))("reads only permitted scalar fields for %s", (kind,keys)=>{
  const allowed=keys.split(" ");
  const record=new Proxy(input,{
    get(target,key){
      if(!allowed.includes(key))throw new Error("Out of scope field "+String(key));
      return target[key];
    },
    ownKeys(){throw new Error("Full record enumeration");},
  });
  const projected=allowedInputs(kind,record);
  expect(Object.keys(projected)).toEqual(allowed);
  expect(Object.isFrozen(projected)).toBe(true);
  expect(Object.getPrototypeOf(projected)).toBeNull();
  expect(draft(kind,record,1000)).toBe(draft(kind,input,1000));
  const contract=roleFor(kind);
  expect(contract).toMatchObject({kind,version:1,tools:[],model:"none",limitMicros:0,
    concurrencyPerCompany:1,approval:"owner",externalActions:false});
  expect(Object.isFrozen(contract.fields)).toBe(true);
  for(const locale of ["vi","en"]){
    const t=companyText(locale);
    for(const key of [contract.role,contract.approvalCheck,...allowed])expect(t(key)).toBeTruthy();
  }
});

it("does not transfer new fields, nested data or inherited approvals to a renderer",()=>{
  expect(new Set(workKinds)).toEqual(new Set(Object.keys(boundaries)));
  for(const kind of workKinds){
    expect(allowedInputs(kind,{...input,notes:"unreviewed"})).not.toHaveProperty("notes");
    expect(()=>allowedInputs(kind,{...input,name:{notes:"nested"}})).toThrow("Invalid OPC field");
  }
  const {consent,...contact}=input;
  const inherited=Object.assign(Object.create({consent}),contact);
  expect(readyFor("sales",inherited)).toBe(false);
  expect(readyFor("sales",{...input,customer:"  "})).toBe(false);
  expect(readyFor("sales",{...input,question:"  "})).toBe(false);
  expect(()=>draft("sales",inherited,1000)).toThrow("opc_input_required");
  for (const kind of ["other","toString",["sales"],null])expect(()=>roleFor(kind)).toThrow("Unknown OPC draft kind");
});
