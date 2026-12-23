import {expect,it} from "vitest";
import {feedEdition,headlinesFor} from "./browser-whats-new";
it("keeps UI automatic, changes explicit editions and does not substitute English",()=>{
 expect(feedEdition("auto","vi")).toBe("vi");
 expect(feedEdition("AL","vi")).toBeNull();
 expect(feedEdition("JP","vi")).toBe("ja");
 expect(feedEdition("FR","vi")).toBe("fr");
 expect(feedEdition("VN","fr")).toBe("vi");
 expect(feedEdition("TW","vi")).toBe("zh-tw");
 expect(feedEdition("CA","fr")).toBe("fr");
});
it("filters stale and foreign links while merging two publications and keeping pins",()=>{
 const a={title:"A",pinned:true,href:"https://blog.startupbot.ai/fr/blog/a/"};
 const b={title:"B",href:"https://news.startupbot.ai/fr/news/b/"};
 expect(headlinesFor({stories:[a,b,b,{title:"C",href:b.href.replace("/fr/","/vi/")}]},"fr").map(x=>[x.title,x.pinned])).toEqual([["A",true],["B",false]]);
});
