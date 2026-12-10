import { expect, it } from "vitest";
import { twinSearchCandidateCompatible, twinSearchSafetySignature, twinSearchTokens } from "./ai-twin-search.ts";

it("indexes Vietnamese without accents, common abbreviations and quantities", () => {
  expect(twinSearchTokens("Chính sách ship hàng 3 ngày không tính phí?")).toEqual(expect.arrayContaining(["giao", "hang", "3", "ngay", "khong", "phi"]));
  expect(twinSearchTokens("chinh sach ship hang 3 ngay ko tinh phi?")).toContain("khong");
  expect(twinSearchTokens("constructor prototype delivery")).toContain("constructor");
});

it("rejects clearly different quantities and negations before semantic review", () => {
  expect(twinSearchCandidateCompatible("chinh sach giao hang 3 ngay?", "Chính sách giao hàng trong 3 ngày?")).toBe(true);
  expect(twinSearchCandidateCompatible("chinh sach giao hang 3 ngay?", "Chính sách giao hàng trong 5 ngày?")).toBe(false);
  expect(twinSearchCandidateCompatible("giao hang ko tinh phi?", "Giao hàng tính phí?")).toBe(false);
  expect(twinSearchCandidateCompatible("giao hang mien phi?", "Giao hàng tính phí?")).toBe(false);
  expect(twinSearchCandidateCompatible("co giao hang cuoi tuan khong?", "Không giao hàng cuối tuần?")).toBe(false);
  expect(twinSearchCandidateCompatible("don hang giao chua?", "Chưa giao đơn hàng?")).toBe(false);
  expect(twinSearchCandidateCompatible("phi giao hang 50.000 dong?", "Phí giao hàng 500.000 đồng?")).toBe(false);
  expect(twinSearchCandidateCompatible("duoc tra hang trong 7 ngay?", "Được trả hàng trong 30 ngày?")).toBe(false);
  expect(twinSearchSafetySignature("giao hang 3 ngay?")).toBe(twinSearchSafetySignature("Giao hàng 3 ngày?"));
  expect(twinSearchSafetySignature("giao hang 3 ngay?")).not.toBe(twinSearchSafetySignature("Giao hàng 5 ngày?"));
  expect(twinSearchSafetySignature("giao hang ko tinh phi?")).not.toBe(twinSearchSafetySignature("Giao hàng tính phí?"));
});
