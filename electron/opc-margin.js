export function estimateOrders(price,cost,setup) {
  if (![price,cost,setup].every(s=>typeof s==="string" && /^[0-9]{1,15}$/.test(s))) return;
  const margin=BigInt(price)-BigInt(cost);
  if (margin<=0n) return {margin};
  return {margin,orders:(BigInt(setup)+margin-1n)/margin,profitAt:BigInt(setup)/margin+1n};
}

export function marginPanel(node,t,locale) {
  const panel=node("details");
  panel.append(node("summary",t("kenGoal.economics")),node("p",t("kenGoal.estimate")));
  const fields=["price","variable","fixed"].map(key=>{
    const label=node("label",t("kenGoal."+key)),input=node("input");
    input.inputMode="numeric";
    input.autocomplete="off";
    label.append(input);
    panel.append(label);
    return input;
  });
  const message=node("p");
  message.setAttribute("role","status");
  const format=new Intl.NumberFormat(locale==="vi"?"vi-VN":"en-US");
  panel.oninput=()=>{
    const values=fields.map(field=>field.value.trim());
    const result=estimateOrders(...values);
    if (!result) {
      message.textContent=values.some(Boolean)?t("kenGoal.whole"):"";
      return;
    }
    const info=t("kenGoal.margin").replace("{amount}",format.format(result.margin));
    message.textContent=info+" "+(result.margin<=0n?t("kenGoal.reprice"):t("kenGoal.breakEven")
      .replace("{orders}",format.format(result.orders)).replace("{profit}",format.format(result.profitAt)));
  };
  panel.append(message);
  return panel;
}
