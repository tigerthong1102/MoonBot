import { describe, expect, it } from "vitest";
import { decimalDigits } from "./decimal-digits";

describe("local decimal input", () => {
  it.each([
    ["۰۱۲۳۴۵۶۷۸۹", "01234567"],
    ["٠١٢٣٤٥٦٧", "01234567"],
    ["१२३४५६७८", "12345678"],
    ["০১২৩ ৪৫৬৭", "01234567"],
    ["๑๒๓๔-๕๖๗๘", "12345678"],
    ["０１２３４５６７", "01234567"],
    ["𝟙𝟤𝟯𝟺𝟝𝟔𝟕𝟠", "12345678"],
    ["a3 ๐.۲３৪ ५ 6-7 8", "30234567"],
    ["²½①Ⅵ字", ""],
  ])("normalizes %s", (input, expected) => {
    expect(decimalDigits(input, 8)).toBe(expected);
  });

  it("counts digits after filtering", () => {
    expect(decimalDigits("12/34", 0)).toBe("");
    expect(decimalDigits("12/34", 3)).toBe("123");
  });
});
