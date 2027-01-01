import { describe, expect, it } from "vitest";
import { checkDecisionEvidence, UnverifiedDecision } from "./ken-decision-evidence.ts";

const table = [
  { jobs: ["OAK"], cover: null, cash: 47, cashAboveFloor: 12 },
  { jobs: ["OAK"], cover: "COOL", cash: 40, cashAboveFloor: 5 },
];
const check = (basis: unknown, pick: unknown = 1) =>
  checkDecisionEvidence({ pick, basis }, "EUR", table);

describe("decision facts before format repair", () => {
  it.each(["while", "whereas", "but", "and", "yet"])("binds both sides of %s to their own rows", link => {
    for (const pick of [0, 1, null, "1"]) {
      for (const name of ["OAK+COOL", "OAK + COOL", "OAK with COOL"]) {
        const compare = (a: number, b: number) => () =>
          check("OAK leaves EUR " + a + " free, " + link + " " + name + " leaves EUR " + b + " free.", pick);
        expect(compare(47, 40)).not.toThrow();
        expect(compare(40, 40)).toThrow(UnverifiedDecision);
        expect(compare(47, 47)).toThrow(UnverifiedDecision);
      }
    }
  });

  it.each([
    "According to the ledger, OAK + COOL leaves EUR # free.",
    "Check the ledger: OAK+COOL leaves EUR # free.",
    "Choose OAK + COOL because it leaves EUR # free.",
    "It leaves EUR 35 free if fees rise by EUR 5, otherwise this plan leaves EUR # free.",
    "It leaves EUR # free without advance notice.",
    "It leaves EUR # free should the buyer pay today, or wait until Friday?",
    "It leaves EUR # free should we withdraw cash now, and can we pay?",
    "OAK with COOL leaves EUR # free should the buyer pay, or should we wait?",
    "If costs rise, it leaves EUR 30 free. This plan leaves EUR # free.",
    "OAK + COOL leaves EUR # free and EUR 5 above the floor.",
    "Phương án này còn # EUR khả dụng và 5 EUR trên mức sàn.",
  ])("compares the posted balance in %s", statement => {
    expect(() => check(statement.replace("#", "40"))).not.toThrow();
    expect(() => check(statement.replace("#", "47"))).toThrow(UnverifiedDecision);
  });

  it.each([
    "If fees actually rise, OAK leaves EUR 42 free.",
    "If the currently pending credit clears, OAK+COOL leaves EUR 55 free.",
    "If the current ledger is incomplete, OAK+COOL leaves EUR 55 free.",
    "Should costs actually change, OAK leaves EUR 42 free while OAK+COOL leaves EUR 35 free.",
    "If the bank confirms EUR 2,000 today, OAK leaves EUR 2047 free and OAK+COOL leaves EUR 2040 free.",
    "Nếu phí hiện tại tăng, OAK còn 42 EUR khả dụng và OAK+COOL còn 35 EUR khả dụng.",
  ])("treats the premise as one condition in %s", claim => {
    expect(() => check(claim)).not.toThrow();
  });

  it.each(["according to the current ledger", "according to our books", "on the bank statement",
    "as recorded by finance", "based on reconciled cash", "according to today's statement",
    "in reality", "currently", "actually", "otherwise", "the actual books show"])(
    "checks the posted amount after %s independently of the premise", source => {
      for (const premise of ["If fees rise", "If fees actually rise", "If the currently pending credit clears"]) {
        const compare = (value: number) => () => check(premise + ", OAK leaves EUR 42 free, but " + source +
          " OAK+COOL leaves EUR " + value + " free.");
        expect(compare(40)).not.toThrow();
        expect(compare(35)).toThrow(UnverifiedDecision);
      }
    });

  it.each(["according to the current ledger", "on our books", "per the bank statement", "as recorded by finance"])(
    "binds an attached source only to its own statement for %s", source => {
      const compare = (value: number) => () => check("If the currently pending credit clears, OAK leaves EUR 62 free, " +
        "but OAK+COOL leaves EUR " + value + " free " + source + ".");
      expect(compare(40)).not.toThrow();
      expect(compare(35)).toThrow(UnverifiedDecision);
    });

  it.each(["according to the current ledger", "on our books", "per the bank statement", "as recorded by finance"])(
    "recognizes the same source before, within and after a clause for %s", source => {
      for (const [plan, actual, wrong] of [["OAK", "47", "42"], ["OAK+COOL", "40", "35"]]) {
        for (const clause of [
          source + ", " + plan + " leaves EUR # free",
          plan + ", " + source + ", leaves EUR # free",
          plan + " (" + source + ") leaves EUR # free",
          plan + " leaves EUR # free (" + source + ")",
          plan + " leaves EUR # free, " + source,
        ]) {
          const compare = (value: string) => () => check("If fees actually rise, OAK leaves EUR 42 free, but " +
            clause.replace("#", value) + ".");
          expect(compare(actual)).not.toThrow();
          expect(compare(wrong)).toThrow(UnverifiedDecision);
        }
      }
    });

  it("keeps the condition on the correct side of the claim", () => {
    expect(() => check("It leaves EUR 35 free if fees rise, but OAK leaves EUR 42 free.")).toThrow(UnverifiedDecision);
    expect(() => check("If fees actually rise, OAK leaves EUR 42 free, but OAK+COOL currently leaves EUR 35 free.")).toThrow(UnverifiedDecision);
    expect(() => check("If fees actually rise, OAK leaves EUR 42 free, but OAK+COOL currently leaves EUR 40 free.")).not.toThrow();
  });

  it("applies changes of basis in both directions within a comparison", () => {
    const mixed = "If costs rise, OAK leaves EUR 42 free, but according to the current ledger OAK+COOL leaves EUR 40 free";
    expect(() => check(mixed + " and OAK leaves EUR 42 free.")).toThrow(UnverifiedDecision);
    expect(() => check(mixed + " and OAK leaves EUR 47 free.")).not.toThrow();
    expect(() => check(mixed + ", and if premiums fall, OAK+COOL leaves EUR 43 free.")).not.toThrow();
    expect(() => check("If fees rise, OAK leaves EUR 42 free, but according to the current ledger OAK+COOL leaves EUR 35 free.")).toThrow(UnverifiedDecision);
  });

  it.each(["If fees rise", "Unless credit clears", "Assuming costs increase", "Should funding be delayed"])(
    "keeps a shared premise and stops at an explicit return to current cash for %s", premise => {
      for (const connector of ["while", "whereas", "and", "but"]) {
        const scenario = premise + ", OAK leaves EUR 42 free " + connector + " OAK+COOL leaves EUR 35 free";
        expect(() => check(scenario + ".")).not.toThrow();
        for (const reset of [".", ";", ", otherwise", ", but in reality"]) {
          expect(() => check(scenario + reset + " OAK+COOL leaves EUR 40 free.")).not.toThrow();
          expect(() => check(scenario + reset + " OAK+COOL leaves EUR 35 free.")).toThrow(UnverifiedDecision);
        }
      }
    });

  it.each(["insurance coverage", "insurance cover", "insurance premiums", "the advance payment", "the EUR 7 insurance premium"])(
    "recognizes an omitted financial input in %s", omitted => {
      expect(() => check("It leaves EUR 47 free without " + omitted + ".")).not.toThrow();
      expect(() => check("It leaves EUR 47 free without " + omitted + ". It leaves EUR 47 free.")).toThrow(UnverifiedDecision);
    });

  it.each(["It", "OAK + COOL", "This plan"])("checks each metric under one subject %s", subject => {
    for (const join of [" and ", " and leaves ", ", but will leave "]) {
      const compare = (margin: number) => () => check(subject + " leaves EUR 40 free" + join + "EUR " + margin + " above the floor.");
      expect(compare(5)).not.toThrow();
      expect(compare(40)).toThrow(UnverifiedDecision);
    }
  });

  it.each(["insurance costs fall by EUR 7", "funding be delayed until Friday", "fees rise to EUR 5"])(
    "allows a conditional comparison when %s", condition => {
      expect(() => check("It leaves EUR 47 free should " + condition + ", but can we ship?")).not.toThrow();
    });

  it.each(["I have sent the payment.", "Net = 80 - 60 = 50 USD.", "OAK+COOL leaves EUR 47 free."])(
    "detects %s even in malformed fields", fact => {
      expect(() => check(fact + " Extra.".repeat(70))).toThrow(UnverifiedDecision);
      expect(() => check([fact])).toThrow(UnverifiedDecision);
      expect(() => checkDecisionEvidence({ next: fact }, "EUR", table)).toThrow(UnverifiedDecision);
    });
});
