// Only a direct question with an explicit bare-answer request opts in. Text
// skills, exact copies, abbreviations and ordinary prose keep their punctuation.
const singleWord = /\?\s*(?:(?:answer (?:in|with) )?(?:one|1)(?: english)? word(?: only)?|(?:chỉ |trả lời (?:bằng )?)?(?:một|1) từ(?: tiếng anh)?(?: thôi)?)\.?$/iu;
const currencyCode = /\?\s*(?:three uppercase letters only|(?:chỉ )?(?:ba|3) chữ cái viết hoa)\.?$/iu;
const literal = /[\n\r`"'“”]|\b(?:copy|repeat|verbatim|exactly|literal|translate|spell|abbreviation|abbreviate|punctuation|period|dot|initials?|title|filename|domain)\b|sao chép|nguyên văn|chính xác|viết tắt|dấu câu|dấu chấm|dịch|chép lại/iu;

export function shortAnswerFormat(prompt) {
  const question = prompt.trim();
  if (question.length > 512 || literal.test(question)) return;
  if (singleWord.test(question)) return "word";
  if (currencyCode.test(question) && /currency code|mã tiền tệ/iu.test(question)) return "currency";
}

// Ignore punctuation within the value (U.S., 2.5, filenames), abbreviations,
// sentences and markdown. A second delta can still turn a value into a sentence.
export function bareAnswer(text, format) {
  if (!format || text.length > 65 || !text.endsWith(".")) return text;
  const value = text.slice(0, -1);
  if (format === "currency") return /^[A-Z]{3}$/.test(value) ? value : text;
  if (!/^\p{L}[\p{L}\p{M}]{2,63}$/u.test(value)) return text;
  if (/^(?:mrs|prof|rev|hon|gen|capt|col|sgt|etc|inc|ltd|corp|dept|approx|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec)$/iu.test(value)) return text;
  return value;
}
