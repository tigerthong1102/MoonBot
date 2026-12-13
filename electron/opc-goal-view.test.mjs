// @vitest-environment happy-dom
import {expect,it} from "vitest";
import {goalView} from "./opc-goal-view.js";

function render({locale="vi",exact="120.000 VND / studio",quote=exact,stale=false,role="sales"}={}) {
  const node=(tag,label="")=>{
    const element=document.createElement(tag);
    element.textContent=label;
    return element;
  };
  const view=goalView({
    stale,profile:{updatedAt:8,quote},objective:{
      source:8,goal:"Pilot",status:"review",model:"selected",roles:[role],limit:3,calls:[],
      answers:[{key:role,exact,source:"Phiếu sản phẩm <test>",deliverable:"Draft"}],
      summary:{decision:"Check scope",risks:"Review",next:"Verify"},
    },
  },{node,t:k=>k,locale});
  for (const section of view.querySelectorAll("details")) section.remove();
  return view;
}

it("shows the source and exact approved quote outside the collapsed sales draft",()=>{
  const view=render();
  expect(view.textContent).toContain("Báo giá đã duyệt120.000 VND / studio");
  expect(view.textContent).toContain("Nguồn báo giáPhiếu sản phẩm <test>");
  expect(view.querySelector("test")).toBeNull();
  expect(render({locale:"en"}).textContent).toContain("Approved quote");
});
it("distinguishes missing, stale, changed and unrelated terms",()=>{
  expect(render({exact:""}).textContent).toContain("chưa có báo giá đã duyệt");
  for (const options of [{stale:true},{quote:"different"}]) {
    const view=render(options);
    expect(view.textContent).toContain("Báo giá cũ");
    expect(view.textContent).not.toContain("Báo giá đã duyệt");
  }
  expect(render({role:"finance"}).textContent).not.toContain("120.000");
});
