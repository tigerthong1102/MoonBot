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
  expect(options("Đơn của tôi đã chuyển xong đúng không?")).toEqual([]);
  expect(replyOptions({state:"open",topic:"payment",messages:[guest("Đúng không?")]})).toEqual([]);
  for(const text of ["Đã cọc rồi đúng ko?", "Cọc 50k phải không?", "Đơn này COD đúng không?", "Đã trả rồi đúng ko?", "Giá 50.000 đ đúng không?", "Deposit received, is that right?", "It was $20, is that correct?"]){
    expect(options(text)).toEqual([]);
  }
});
it("asks only for missing details and never invents a price or accepts a booking",()=>{
  expect(options("Cần ghế em bé")[0]).toContain("ghế cho bé");
  expect(options("Cần đặt bàn tối nay 7h cho 5 người")).toEqual(["Mình kiểm tra lịch rồi báo lại bạn nhé."]);
  expect(options("Can I book a table for two at 7 pm tonight?")).toEqual(["Let me check availability and get back to you."]);
  expect(options("Cho đặt bàn ngày mai")[0]).toBe("Bạn muốn đặt lúc mấy giờ ạ?");
  expect(options("dat ban luc 19:30")[0]).toBe("Bạn muốn đặt ngày nào ạ?");
  expect(options("Cho hỏi còn size M không?")[0]).toContain("kiểm tra tồn kho");
  expect(options("Shop ơi, phí giao hàng bao nhiêu?")[0]).toContain("khu vực");
  expect(options("Is delivery free?")[1]).toContain("delivery fee");
  expect(options("Phí ship 6 cuốn sổ bao nhiêu?")[0]).toContain("khu vực");
  expect(options("Do I need an appointment?")[0]).toBe("Please book ahead.");
  expect(options("Xin báo giá 6 cuốn sổ")).toEqual(["Mình kiểm tra giá rồi báo lại bạn nhé."]);
  expect(options("Can I get a quote for 6 notebooks?")).toEqual(["I’ll check the price and get back to you."]);
  expect(options("Giao hàng miễn phí hay nhận tại quầy?")).toEqual([]);
});
it("remembers the latest details in a burst without quoting the conversation or crossing an owner reply",()=>{
  const latest=guest("Phí giao hàng bao nhiêu?");
  const address=guest("Giao đến 12 Lê Lợi, Quận 1");
  const reply=messages=>replyOptions({state:"working",messages});
  expect(reply([address,{from:"ken",text:"…"},latest])).toEqual(["Mình kiểm tra phí giao hàng rồi báo lại bạn nhé."]);
  expect(reply([address,{from:"owner",text:"Đơn hôm qua đã giao."},latest])[0]).toContain("khu vực");
  expect(reply([guest("Tối nay 7h"),guest("Mình đặt bàn nhé")])).toHaveLength(1);
  expect(reply([guest("Đã chuyển khoản"),guest("Đúng không?")])).toEqual([]);
  expect(reply([guest("Giá 50000"),guest("Đúng không?")])).toEqual([]);
  expect(reply([guest("Total 50000"),guest("Is that right?")])).toEqual([]);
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
