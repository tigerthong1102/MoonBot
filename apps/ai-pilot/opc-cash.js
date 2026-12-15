export function reconcileCash(sheet,locale,t) {
  const vi = locale === "vi";
  const bad = line => ({error:"opc_cash_invalid",line});
  if (typeof sheet !== "string" || sheet.length > 24000) return bad(1);
  const [header,...rows] = sheet.replace(/\r\n/g,"\n").replace(/\n$/,"").split("\n");
  if (!rows.length || rows.length > 250) return bad(1);
  const split = line => line.split(header.includes("\t") ? "\t" : ",");
  const [month,currency,start,end,...extra] = split(header);
  if (extra.length || !/^[12]\d{3}-(0[1-9]|1[0-2])$/.test(month) || !["USD","VND","EUR"].includes(currency)) return bad(1);
  const cents = currency !== "VND";
  const amount = raw => {
    if (!(cents ? /^-?\d{1,15}(?:\.\d{1,2})?$/ : /^-?\d{1,15}$/).test(raw)) return null;
    const [units,fraction=""] = raw.split(".");
    return BigInt(units+(cents ? fraction.padEnd(2,"0") : ""));
  };
  const money = value => {
    const n = value < 0n ? -value : value;
    const digits = (cents ? n/100n : n).toLocaleString(vi ? "vi-VN" : "en-US");
    return (value < 0n ? "-" : "")+digits+(cents ? (vi ? "," : ".")+String(n%100n).padStart(2,"0") : "")+" "+currency;
  };
  const opening = amount(start), closing = amount(end);
  if (opening === null || closing === null) return bad(1);
  const seen = new Set();
  const totals = new Map(["in","out","ai","cloud","subscription"].map(key=>[key,0n]));
  for (const [index,row] of rows.entries()) {
    const [date,id,category,raw,...rest] = split(row);
    const value = amount(raw);
    if (rest.length || !/^\d{4}-\d{2}-\d{2}$/.test(date) || date.slice(0,7)!==month ||
        !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0,10)!==date ||
        !id || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(id) || seen.has(id.toLowerCase()) ||
        !totals.has(category) || value === null || value <= 0n) return bad(index+2);
    seen.add(id.toLowerCase());
    totals.set(category,totals.get(category)+value);
  }
  const [income,other,ai,cloud,subscription] = totals.values();
  const expenses = other+ai+cloud+subscription;
  const net = income-expenses;
  if (opening+net!==closing) return {error:"opc_cash_difference",delta:money(opening+net-closing)};
  const labels = t ? ["opening","in","totalOut","aiShare","cloud","subscription","net","closing"].map(key=>t("kenGoal.cash."+key))
    : vi ? ["Đầu kỳ","Thu","Chi","Trong đó chi cho AI","Hạ tầng đám mây","Thuê bao khác","Dòng tiền ròng","Cuối kỳ"]
    : ["Opening","Cash in","Cash out","Of which AI","Cloud","Other subscriptions","Net cash flow","Closing"];
  const text = [
    t ? month+" · "+t("kenGoal.cash.count",{count:rows.length}) : month+" · "+rows.length+(vi ? " giao dịch" : " transactions"),
    ...[opening,income,expenses,ai,cloud,subscription,net,closing].map((value,i)=>labels[i]+" · "+
      (i>=3 && i<=5 && value===0n ? (t ? t("kenGoal.cash.empty") : vi ? "Không có dòng tương ứng" : "No matching entries") : money(value))),
    t ? t("kenGoal.cash.caution") : vi ? "Số dư khớp với các dòng đã nhập. Chưa xác minh tính đầy đủ, doanh thu hoặc lợi nhuận."
       : "Balances match the entered rows. Completeness, revenue and profit are unverified.",
  ].join("\n");
  const costs=[...totals].flatMap(([category,value])=>category!=="in" && value?[{category,amount:money(value)}]:[]);
  return {text,costs,net:money(net),income:money(income)};
}
