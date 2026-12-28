import {shopText as tr} from "./zalo-language.js";
import {merchant,partyFields,sellerType as typeVi} from "./zalo-voucher.js";
const sellerType=s=>tr(typeVi(s),s.kind==="company"?"Company":"Household business");
function add(parent,tag,label=""){
  const e=document.createElement(tag);
  e.textContent=label;parent.append(e);return e;
}
function input(parent,title,initial,limit) {
  const field=add(add(parent,"label",title),"input");
  field.value=initial || "";field.maxLength=limit;field.autocomplete="off";
  return field;
}
function choice(parent,title,options,initial) {
  const field=add(add(parent,"label",title),"select");
  for(const [value,text] of options)add(field,"option",text).value=value;
  field.value=initial || options[0][0];return field;
}
function party(parent,p,required){
  const name=input(parent,required?tr("Tên đăng ký của bên bán","Registered seller name"):tr("Tên khách hoặc đơn vị mua","Customer or buyer name"),p?.name,100);
  const address=input(parent,required?tr("Địa chỉ đăng ký","Registered address"):tr("Địa chỉ bên mua","Buyer address"),p?.address,180);
  const tax=input(parent,tr("Mã số thuế (tùy chọn)","Tax ID (optional)"),p?.tax,16);
  return ()=>partyFields({name:name.value,address:address.value,tax:tax.value},required);
}
export function sellerPanel(parent,s,request) {
  if(s.phase!=="active")return;
  const box=add(parent,"details");
  box.dataset.shopForm="seller";
  add(box,"summary",tr("Mẫu phiếu · ","Slip template · ")+(s.seller?sellerType(s.seller):tr("Chưa thiết lập","Not set up")));
  add(box,"p",tr("Thông tin dưới đây sẽ in trên phiếu bán hàng và giao hàng của cửa hàng này. Chỉ nhập dữ liệu bạn muốn chia sẻ.","These details will appear on sales and delivery slips for new orders."));
  const kind=choice(box,tr("Loại hình","Business type"),[["",tr("Chọn loại hình","Choose a business type")],["household",tr("Hộ kinh doanh","Household business")],["company",tr("Doanh nghiệp","Company")]],s.seller?.kind);
  const read=party(box,s.seller,true);
  const prefix=input(box,tr("Mã chi nhánh (tùy chọn)","Branch code (optional)"),s.seller?.prefix,10);
  prefix.placeholder=tr("Ví dụ HN01","Example HN01");
  const status=add(box,"small");status.setAttribute("role","status");
  const save=add(box,"button",tr("Lưu mẫu phiếu","Save template"));
  save.type="button";save.className="ui-button";save.onclick=()=>{
    try{
      const seller=merchant({...read(),kind:kind.value,prefix:prefix.value});
      void request("seller",{consent:true,authority:s.authority,seller});
    }catch{
      status.textContent=tr("Chọn loại hình, điền tên và địa chỉ. Kiểm tra mã số thuế nếu có. Mã chi nhánh chỉ dùng chữ A–Z và số.","Choose a business type, enter a name and address, and check any tax ID.");
    }
  };
  if(s.seller) {
    add(box,"small",tr("Đơn đã hoàn tất có mẫu riêng sẽ giữ thông tin bên bán tại thời điểm hoàn tất.","Completed slips keep the seller details used at completion."));
    const clear=add(box,"button",tr("Ngừng dùng mẫu cho đơn mới","Stop applying this template to new orders"));
    clear.type="button";clear.className="ui-button";
    clear.onclick=()=>request("seller",{consent:true,authority:s.authority,seller:null});
  }
}
export function slipOptions(parent,s,o) {
  const seller=o.seller || (!o.completedAt && s.seller);
  add(parent,"p",seller?sellerType(seller)+" · "+seller.name+" · "+seller.address+(seller.tax?tr(" · MST "," · Tax ID ")+seller.tax:""):
    tr("Phiếu chưa có thông tin bên bán. Vào Sổ ca → Mẫu phiếu để thêm tên đăng ký, địa chỉ và mã số thuế.","Seller details are blank. Add the registered name, address and tax ID under Shift → Slip template."));
  const type=choice(parent,tr("Loại phiếu","Slip type"),[["sale",tr("Phiếu bán hàng","Sales slip")],["delivery",tr("Phiếu giao hàng","Delivery slip")]]);
  const panel=add(parent,"details");add(panel,"summary",tr("Thêm thông tin bên mua","Add buyer details"));
  add(panel,"small",tr("Chỉ ghi vào tệp bạn đang tạo. Đóng mục này để bỏ thông tin bên mua.","These details only appear in this file. Close the section to omit them."));
  const read=party(panel,null,false);
  return ()=>({type:type.value,buyer:panel.open?read():undefined});
}
