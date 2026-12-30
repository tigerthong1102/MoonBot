import { describe, expect, it } from "vitest";
import { encodeMemoryBundle, readMemoryBundle, MAX_BUNDLE_COUNT, MAX_BUNDLE_BYTES } from "./memory-transfer.ts";

const note = {scope:"twin", name:"Lịch hẹn", kind:"text", text:"Thứ năm ☀️"} as const;
const skill = {...note, kind:"skill", name:"SKILL.md", text:"Giữ câu ngắn."} as const;
const bundle = () => JSON.parse(encodeMemoryBundle("twin",[note,skill]));

describe("portable device memory", () => {
  it("preserves order and kind without transferring account, transcript or row identifiers", () => {
    const original = {...note,owner:"private",id:"row"};
    const data = encodeMemoryBundle("twin",[original,skill]);
    expect(data).not.toContain("owner");
    expect(data).not.toContain("row");
    expect(readMemoryBundle(JSON.parse(data),"twin")).toEqual([note,skill]);
  });
  it("checks both scope levels and rejects the entire package on a bad member", () => {
    expect(()=>readMemoryBundle(bundle(),"ken")).toThrow("scope");
    for (const changes of [{scope:"personal"},{kind:"action"},{format:"next"},{text:"token=synthetic"},{name:"../x"}]) {
      const data = bundle();
      Object.assign(data.sources[1],changes);
      expect(()=>readMemoryBundle(data,"twin")).toThrow();
    }
  });
  it("bounds lists, escaped bytes and individual text", () => {
    expect(()=>encodeMemoryBundle("twin",[])).toThrow("size");
    expect(()=>encodeMemoryBundle("twin",Array(MAX_BUNDLE_COUNT+1).fill(note))).toThrow("size");
    expect(()=>encodeMemoryBundle("twin",[{...note,text:"x".repeat(MAX_BUNDLE_BYTES)}])).toThrow("size");
  });
});
