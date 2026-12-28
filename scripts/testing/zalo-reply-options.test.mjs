import {expect,it} from "vitest";
import {replyOptions} from "../../apps/ai-pilot/zalo-reply-options.mjs";

const guest=text=>({from:"customer",text});
const options=(text,state="open")=>replyOptions({state,messages:[guest("Chị đổi địa chỉ nhé"),guest(text),{from:"ken",text:"Chờ một chút."}]});
it("keeps short questions in the customer's language even without accents",()=>{
  for(const text of ["Cần đặt bàn trước không?", "can dat ban truoc ko?", "Can dat cho khong a?"]){
    expect(options(text)[0]).toBe("Dạ bạn đặt trước giúp mình nhé.");
  }
  expect(options("Cần báo giá")[1]).toContain("kiểm tra giá");
  expect(options("Parking?")[0]).toContain("Yes, parking");
  expect(options("How much?")[1]).toContain("check the price");
  expect(options("Delivery possible?")[0]).toContain("Yes, we offer delivery");
  expect(options("Can I book a table?")[0]).toContain("What date");
  expect(options("Có ship không?")[0]).toContain("giao hàng");
});
it("does not turn a customer claim about a deposit or a quoted amount into yes or no",()=>{
  for(const text of ["Đã cọc rồi đúng ko?", "Cọc 50k phải không?", "Đơn này COD đúng không?", "Đã trả rồi đúng ko?", "Giá 50.000 đ đúng không?", "Deposit received, is that right?", "It was $20, is that correct?"]){
    expect(options(text)).toEqual([]);
  }
});
it("uses only the current conversation and never suggests a receipt or an unsupported offer",()=>{
  expect(options("Có chỗ đậu xe không?")[0]).toContain("để xe");
  expect(options("cho gui xe khong a?")[1]).toContain("chưa có");
  expect(options("Do you have parking?")[0]).toBe("Yes, parking is available.");
  expect(options("Có cần đặt chỗ không?")).toHaveLength(2);
  expect(options("Dạ địa chỉ đúng không?")).toHaveLength(2);
  expect(options("Có ghế em bé không?","closed")).toEqual([]);
  expect(replyOptions({state:"working",messages:[guest("Có ghế em bé không?"),{from:"owner",text:"Có"}]})).toEqual([]);
  for(const text of ["Đã ck đúng không?", "Đã thanh toán phải không?", "Payment received, right?", "Is parking free?", "Có chỗ đậu xe không? Phí bao nhiêu?", "Hủy đơn đúng không?","OTP đúng không?","mật khẩu đúng không?"]){
    expect(options(text)).toEqual([]);
  }
});
