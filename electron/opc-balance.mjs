// Reconcile only an explicit opening count and completed movements in the
// current owner message. No prices, conversions, inferred trades or prior turns.
const opening=/^(?:(?:we|i) (?:had|held)|opening balance|ban đầu có|tồn đầu kỳ) (0|[1-9]\d{0,11}) (boxes|shares|units|items|thùng|cổ phiếu|sản phẩm|đơn vị)(?: ((?:of )?[\p{L}\p{M}]+))?$/iu;
const movement=/^(bought|received|sold|shipped|mua|nhập|bán|xuất) (0|[1-9]\d{0,11})(?: (.+))?$/iu;
const question=/^(?:how many (.+?) (?:remain|are there|are left|do (?:i|we) have)|còn bao nhiêu (.+?))\?$/iu;
const positive=new Set(["bought","received","mua","nhập"]);

function movementBalance(request) {
  if(!request || request.length>400)return;
  const sentences=request.normalize("NFC").trim().split(/\.\s+/u);
  const ask=question.exec(sentences.pop());
  if(!ask || !sentences.length || sentences.length>2)return;
  if(sentences.length===2 && !/^(?:now )?(?:track|count|check|review|reconcile) (?:stocks?|inventory|holdings|positions)(?: in (?:my|our) (?:warehouse|portfolio))?$/iu.test(sentences[0]))return;
  const [first,...changes]=sentences.at(-1).split(/[,;]\s*/u);
  const start=opening.exec(first);
  if(!start || !changes.length || changes.length>10)return;
  const [,quantity,unit,asset]=start;
  if(asset && !/^of /iu.test(asset) && !/^[A-Z]{1,6}$/u.test(asset))return;
  const sameUnit=label=>label===unit || (asset && label===unit+" "+asset);
  if(!sameUnit(ask[1]??ask[2]))return;
  let count=Number(quantity),expression=quantity;
  for(const change of changes){
    const row=movement.exec(change);
    if(!row || (row[3]&&!sameUnit(row[3])))return;
    const add=positive.has(row[1].toLowerCase());
    count+=(add?1:-1)*Number(row[2]);
    if(count<0 || !Number.isSafeInteger(count))return;
    expression+=(add?" + ":" − ")+row[2];
  }
  return {proof:expression+" = "+count+" "+unit,result:count+" "+unit,asset,amount:String(count)};
}

export function checkedBalance(request) {
  return movementBalance(request)?.proof;
}

// Carry one verified result only for an immediate reconciliation. Recompute
// from the owner's words, never from a model-supplied equation or older job.
export function balanceEvidence(previous,question,answer) {
  if(previous?.status!=="answered" || previous.reused || previous.target!=="ken" || !previous.answer)return;
  if(!answer || !question || /\p{N}/u.test(question) ||
    !/\b(?:that|this|the previous) (?:count|balance|quantity|total)\b|(?:số lượng|số dư|kết quả) (?:vừa rồi|này|đó)/iu.test(question))return;
  const balance=movementBalance(previous.question);
  if(!balance || previous.answer!==balance.proof)return;
  const {result,asset,amount}=balance;
  // Only remove exact count phrases for this check. A second use of the
  // number as a different amount, unit, percentage or identifier fails closed.
  const mention=new RegExp("(?<![\\p{L}\\p{N}.,+−%/-])"+result+"(?![\\p{L}\\p{N}%/-])","gu");
  const text=answer.normalize("NFKC");
  const rest=text.replace(mention,(match,index)=>{
    const suffix=text.slice(index+match.length);
    if(!/^\s+(?:of\s|[A-Z]{1,6}\b)/u.test(suffix))return " ";
    if(!asset || !suffix.startsWith(" "+asset) || /[\p{L}\p{N}]/u.test(suffix[asset.length+1]??""))return match;
    return " ";
  });
  if(rest!==text && !rest.includes(amount))return result;
}
