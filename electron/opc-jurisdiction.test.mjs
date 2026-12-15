import {execFileSync} from "node:child_process";
import {it,expect,vi} from "vitest";
import {companyLocation,localBrief} from "./opc-jurisdiction.mjs";
import {forms,references} from "./opc-place.js";

it("loads the desktop store in Node without importing renderer components",()=>{
  execFileSync(process.execPath,["--input-type=module","-e",'await import("./opc-store.mjs")'],{
    cwd:new URL(".",import.meta.url),stdio:"pipe",
  });
});

const place={country:"Việt Nam",state:"Hà Nội",city:"Hà Nội",form:"Công ty TNHH một thành viên",operates:"Remote studio"};
const signal=new AbortController().signal;
it("does not infer a jurisdiction, invent entity types, or look up a city in the wrong state",async()=>{
  const http=vi.fn();
  expect(forms("Việt Nam")).toContain(place.form);
  expect(forms("US")).toContain("LLC");
  expect(forms("unknown")).toEqual([]);
  expect(references({...place,country:"US",state:"NY",city:"San Francisco"}).map(r=>r.id)).toEqual(["us"]);
  expect(references({...place,country:"US",state:"California",city:"San Francisco"}).map(r=>r.id)).toEqual(["us","ca","sf"]);
  await companyLocation({place},http,signal);
  await companyLocation({place:{...place,country:"unknown"},lookup:true},http,signal);
  await expect(companyLocation({place:{...place,city:""},lookup:true},http,signal)).rejects.toThrow("opc_invalid");
  expect(http).not.toHaveBeenCalled();
});

it("keeps the local record out of public requests and separates failed and stale sources",async()=>{
  const http=vi.fn(async(url,options)=>{
    expect(url).not.toContain("Remote");
    expect(options).toMatchObject({redirect:"error",credentials:"omit"});
    expect(options.body).toBeUndefined();
    if (url.includes("hanoi")) return new Response("",{status:202});
    return new Response("<title>Nghị định 168/2025/NĐ-CP</title>",{headers:{"Content-Type":"text/html"}});
  });
  const location=await companyLocation({place,lookup:true},http,signal);
  expect(http).toHaveBeenCalledTimes(2);
  expect(location.evidence[1].title).toBeUndefined();
  expect(localBrief(location,true).sources).toHaveLength(1);
  location.evidence[0].at-=86400001;
  expect(localBrief(location,true).sources).toEqual([]);
});

it("does not infer a US location or contact US sources for the Malaysia country code",async()=>{
  const http=vi.fn();
  const malaysia={...place,country:"MY",state:"Selangor",city:"Shah Alam"};
  const location=await companyLocation({place:malaysia,lookup:true},http,signal);
  expect(http).not.toHaveBeenCalled();
  expect(location.evidence).toEqual([]);
  expect(forms("MY")).toEqual([]);
  for (const country of ["Mỹ","MỸ","Mỹ".normalize("NFD"),"Hoa Kỳ","U.S."]) {
    expect(forms(country)).toContain("LLC");
    expect(references({...malaysia,country}).map(r=>r.id)).toEqual(["us"]);
  }
});

it("keeps local verification questions and ordinary business instructions available",async()=>{
  const {requiresLocalReview}=await import("./opc-jurisdiction.mjs");
  for (const text of ["Check which permits apply.","Cần hỏi ai về địa điểm bán hàng?",
    "Compare two product prices.","Test the file import.","Check the required file format for CSV import.",
    "Test whether the file import requires a header row.","Check the required state column in the file.","Verify local registration fees."])
    expect(requiresLocalReview(text)).toBe(false);
  for (const text of ["California imposes an annual filing fee.","An annual filing fee is due.","You must register.",
    "Businesses must file an annual report.","You are required to file articles of incorporation.",
    "You must file a return with the tax office.","Nộp lệ phí đăng ký.","Pay the filing fee."])
    expect(requiresLocalReview(text)).toBe(true);
});
