import {expect,it} from "vitest";
import {sunrise} from "./opc-animation.js";

it.each(["Nó thắp sao, ban ngày trở về.","Bình minh lên.".normalize("NFD"),"Daylight returns.","The sun rises."])("brings daylight back only after the storm in %s",line=>{
  expect(sunrise(line,13)).toBe(0);
  expect(sunrise(line,19)).toBe(0);
  expect(sunrise(line,20)).toBeGreaterThan(0);
  expect(sunrise(line,20)).toBeLessThan(sunrise(line,21));
  expect(sunrise(line,23)).toBe(1);
});

it.each(["Ánh sao dẫn đường.","Bình minh chưa tới.","The stars shine.","Dawn never came.",
  "Dawn didn’t come.","Daylight hasn't returned.","Sunrise won't come.","Dawn cannot break."])("keeps a night ending in %s",line=>{
  expect(sunrise(line,23)).toBe(0);
});
