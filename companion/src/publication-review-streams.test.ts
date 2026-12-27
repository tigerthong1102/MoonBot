import {describe,it,expect} from "vitest";
import {createConnectedDeviceTracker} from "./connected-devices.ts";
import {createSseScrubber} from "./wire.ts";
import {denyReason} from "./routes.ts";
describe("review stream authority and strict path surface",()=>{
  it("requires genuine complete greeting and invalidates overlap/closed epochs",()=>{
    const t=createConnectedDeviceTracker(),a=t.open("phone");expect(t.reviewEpochs()).toEqual([]);
    const scrub=createSseScrubber(v=>{const x=v as {kind:string;cursor:string;resumed:boolean};if(x.kind==="hello"&&typeof x.cursor==="string"&&typeof x.resumed==="boolean")a.hello();});
    const hello='data: {"kind":"hello","cursor":"fixture:2","resumed":false}\n\n';
    scrub(hello.slice(0,-2)+"\ndata: invalid\n\n");expect(t.reviewEpochs()).toEqual([]);
    scrub(hello.slice(0,-1));expect(t.reviewEpochs()).toEqual([]);scrub(hello.slice(-1));const old=t.reviewEpochs()[0]!.epoch;
    const b=t.open("phone");b.hello();expect(t.reviewEpochs()).toEqual([]);b();expect(t.reviewEpochs()[0]!.epoch).not.toBe(old);
    a();expect(t.reviewEpochs()).toEqual([]);const c=t.open("phone");c.hello();expect(t.reviewEpochs()[0]!.epoch).not.toBe(old);t.disconnect("phone");expect(t.reviewEpochs()).toEqual([]);
  });
  it("allows only exact paired candidate/queue/receipt methods",()=>{
    const page="/api/companion/threads/t/messages/m/page-publication-requests",receipt="/api/companion/page-publication-requests/de305d54-75b4-431b-adb2-eb6b9e546014";
    for(const [method,path] of [["GET",page],["POST",page],["GET",receipt]]){
      expect(denyReason({method:method!,path:path!,authenticated:true})).toBeNull();expect(denyReason({method:method!,path:path!,authenticated:false})).not.toBeNull();
    }
    for(const [method,path] of [["POST",receipt],["POST",page+"/review"],["GET","/api/local/page-publication-review"],["POST","/api/local/page-publication-review/devices/phone"],["POST","/api/threads/t/messages/m/app/publish"]])expect(denyReason({method:method!,path:path!,authenticated:true})).not.toBeNull();
  });

  it("private publication is separate, no phone preview or decide",()=>{
    const p="/api/companion/threads/t/messages/m/private-page-publication-requests",r="/api/companion/private-page-publication-requests/de305d54-75b4-431b-adb2-eb6b9e546014";
    for(const [method,path] of [["GET",p],["POST",p],["GET",r]]){expect(denyReason({method:method!,path:path!,authenticated:true})).toBeNull();expect(denyReason({method:method!,path:path!,authenticated:false})).not.toBeNull();}
    for(const [method,path] of [["POST",r],["POST",p+"/publish"],["GET",r+"/preview"],["POST","/api/local/private-page-publication/requests/de305d54-75b4-431b-adb2-eb6b9e546014/publish"],["GET","/api/local/private-page-publication/requests/de305d54-75b4-431b-adb2-eb6b9e546014/preview"]])expect(denyReason({method:method!,path:path!,authenticated:true})).not.toBeNull();
  });
});
