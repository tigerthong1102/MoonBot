import { describe, expect, it } from "vitest";

import { billableFor, priceFor } from "./prices.ts";

const driverPrice = { inputPerMillion: 1, outputPerMillion: 2 };
const modelPrice = { inputPerMillion: 3, outputPerMillion: 4 };
const defaultPrice = { inputPerMillion: 5, outputPerMillion: 6 };

it("preserves decimal rates through the per-million conversion, including cached usage", () => {
  const prices = { default: { inputPerMillion: 2.3, cachedInputPerMillion: 0.25, outputPerMillion: 5 } };
  const turn = { driverKind: "test", model: "test", input: 12500, output: 250 };
  expect(billableFor(turn, prices)).toBe(0.03);
  expect(billableFor({ ...turn, input: 17500, cachedInput: 5000, output: 0 }, prices)).toBe(0.03);
  expect(billableFor(turn, { default: { inputPerMillion: 1e-9, outputPerMillion: 0 } })).toBe(1.25e-11);
  expect(billableFor(turn, { default: { inputPerMillion: Infinity, outputPerMillion: 0 } })).toBeNull();
});

it("keeps fractional counts, sub-micro rates and large charges on the decimal path", () => {
  const turn = { driverKind: "test", model: "test", input: 0.25, output: 0.75 };
  expect(billableFor(turn, { default: { inputPerMillion: 1, outputPerMillion: 3 } })).toBe(0.0000025);
  expect(billableFor({ ...turn, input: 0.3, cachedInput: 0.1, output: 0 },
    { default: { inputPerMillion: 1, cachedInputPerMillion: 0.1, outputPerMillion: 0 } })).toBe(2.1e-7);
  expect(billableFor({ ...turn, input: 5, output: 0 }, { default: { inputPerMillion: 1.3e-7, outputPerMillion: 0 } })).toBe(6.5e-13);
  expect(billableFor({ ...turn, input: 1e12, output: 1 }, { default: { inputPerMillion: 1e6, outputPerMillion: 1e6 } })).toBe(1e12 + 1);
});

describe("priceFor", () => {
  it("keeps the driver/model -> model -> default precedence", () => {
    const prices = { "openai/gpt": driverPrice, gpt: modelPrice, default: defaultPrice };
    expect(priceFor({ driverKind: "openai", model: "gpt" }, prices)).toEqual(driverPrice);
    expect(priceFor({ driverKind: "else", model: "gpt" }, prices)).toEqual(modelPrice);
    expect(priceFor({ driverKind: "else", model: "unknown" }, prices)).toEqual(defaultPrice);
    expect(priceFor({ driverKind: "else", model: "unknown" }, {})).toBeNull();
  });

  it("never returns an Object.prototype member as a price", () => {
    for (const key of ["toString", "constructor", "valueOf", "hasOwnProperty", "__proto__"]) {
      expect(priceFor({ driverKind: "openai", model: key }, {})).toBeNull();
    }
  });

  it("billing stays null instead of producing NaN for a prototype key", () => {
    expect(billableFor({ driverKind: "openai", model: "toString", input: 100, output: 10 }, {})).toBeNull();
  });
});
