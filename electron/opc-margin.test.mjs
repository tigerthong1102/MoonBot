// @vitest-environment happy-dom
import {expect,it} from "vitest";
import {estimateOrders,marginPanel} from "./opc-margin.js";
import labels from "../src/locales/vi.json" with {type:"json"};

it("distinguishes cost recovery from positive margin with exact integer arithmetic",()=>{
  expect(estimateOrders("100","60","120")).toEqual({margin:40n,orders:3n,profitAt:4n});
  expect(estimateOrders("100","60","121")).toEqual({margin:40n,orders:4n,profitAt:4n});
  expect(estimateOrders("100","60","0")).toEqual({margin:40n,orders:0n,profitAt:1n});
  expect(estimateOrders("100","100","0")).toEqual({margin:0n});
  expect(estimateOrders("0","60","121")).toEqual({margin:-60n});
  for (const s of ["","-1","9e9","1.5","50,000",null,12,"1".repeat(16)])
    expect(estimateOrders("100","60",s)).toBeUndefined();
});

it("clears a stale estimate as soon as input is invalid or costs erase the margin",()=>{
  const node=(tag,text="")=>Object.assign(document.createElement(tag),{textContent:text});
  const panel=marginPanel(node,k=>labels[k],"vi");
  const inputs=panel.querySelectorAll("input");
  const update=(...values)=>{
    values.forEach((v,i)=>{inputs[i].value=v;});
    inputs[0].dispatchEvent(new Event("input",{bubbles:true}));
    return panel.querySelector('[role="status"]').textContent;
  };
  expect(update("500000","200000","900000")).toContain("đơn thứ 4");
  expect(update("500000","500000","900000")).toContain("xem lại giá");
  expect(update("500000","","900000")).toContain("Nhập đủ");
});
