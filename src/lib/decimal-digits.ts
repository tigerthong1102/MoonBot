const decimal = /\p{Decimal_Number}/u;

/** Keyboard input may use local digits. Keep the value passed to the form in ASCII. */
export function decimalDigits(input: string, limit: number): string {
  let digits = "";
  for (const char of input) {
    if (digits.length >= limit) break;
    if (char >= "0" && char <= "9") {
      digits += char;
    } else if (decimal.test(char)) {
      // Unicode Nd sets are ordered 0–9. Adjacent sets share a contiguous run.
      const point = char.codePointAt(0)!;
      let first = point;
      while (decimal.test(String.fromCodePoint(first - 1))) first--;
      digits += (point - first) % 10;
    }
  }
  return digits;
}
