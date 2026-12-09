const amount = Symbol("provider USD");

// JSON numbers can already have rounded across a micro-USD boundary by the time the reviver sees them.
function decimalUSD(source) {
  if (!source || source.length > 128 || source.startsWith("-")) return null;
  const [mantissa, exponent = "0"] = source.toLowerCase().split("e");
  const [whole, fraction = ""] = mantissa.split(".");
  const raw = (whole + fraction).replace(/^0+/, "");
  if (!raw) return { micros:0, decimal:"0" };
  const digits = raw.replace(/0+$/, "");
  const power = BigInt(exponent) - BigInt(fraction.length) + BigInt(raw.length - digits.length);
  const split = BigInt(digits.length) + power + 6n;
  if (split > 16n) return null;
  const end = Number(split);
  const micros = end <= 0 ? 1 : end < digits.length ? Number(digits.slice(0,end)) + 1 : Number(digits.padEnd(end,"0"));
  return Number.isSafeInteger(micros) ? { micros, decimal:digits + "e" + power } : null;
}

export function parsePersonalJSON(text, field) {
  return JSON.parse(text,function(key,value,context) {
    if (key === field && typeof value === "number") this[amount] = decimalUSD(context?.source);
    return value;
  });
}

export const personalCost = object => object?.[amount] ?? null;
