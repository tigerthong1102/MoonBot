import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import { bindTwinProfileGuard, createTwinProfileTombstones } from "./ai-twin-profile-tombstones.ts";
import { createTwinSqliteMemory } from "./ai-twin-sqlite.ts";

it("retrieves fictional Vietnamese business questions while leaving semantic decisions for review", () => {
  const ledgerDb = new DatabaseSync(":memory:"), memoryDb = new DatabaseSync(":memory:");
  const ledger = createTwinProfileTombstones(ledgerDb, { expectedStoreId: randomUUID(), initialize: true, current: () => true });
  const memory = createTwinSqliteMemory(memoryDb, bindTwinProfileGuard(ledger, "fixture")), twinId = randomUUID();
  const twin = { id: twinId, revision: 1, name: "Twin", style: "", paused: false, creationId: randomUUID(), createdAt: 1, updatedAt: 1 };
  const pairs = [
    ["Đơn hàng nội thành giao trong bao lâu?", "don hang noi thanh giao bao lau?"],
    ["Đổi trả hàng được trong bao lâu?", "doi tra hang duoc bao lau?"],
    ["Khách được thanh toán bằng chuyển khoản không?", "khach thanh toan bang chuyen khoan khong?"],
    ["Phí vận chuyển nội thành bao nhiêu?", "phi van chuyen noi thanh bao nhieu?"],
    ["Thời gian bảo hành sản phẩm là bao lâu?", "thoi gian bao hanh san pham bao lau?"],
    ["Chúng tôi có giao hàng cuối tuần không?", "cuoi tuan co giao hang khong?"],
    ["Có xuất hóa đơn VAT cho doanh nghiệp không?", "co xuat hoa don VAT cho doanh nghiep khong?"],
    ["Làm sao liên hệ hỗ trợ đơn hàng?", "lien he ho tro don hang nhu the nao?"],
  ];
  const rows = [...pairs.map(([question]) => question!), "Không giao hàng vào cuối tuần?"].map(question => ({ id: randomUUID(), question, answer: "Nội dung thử nghiệm.", source: "owner" as const, origin: "manual" as const, allowProvider: true as const, updatedAt: 1 }));
  memory.initialize("fixture", twinId, 1, { schemaVersion: 3, owner: "desktop-owner", workspace: "fixture", creationEpoch: "initial", twin }, rows);
  for (const [expected, query] of pairs) {
    const result = memory.candidatesForProvider("fixture", twinId, query!, "owner", "owner-a", () => ({ binding: "a".repeat(64) }), () => true, () => ({ status: "verified", witness: "b".repeat(64) }));
    expect(result.status, query).toBe("ready");
    expect(result.candidates.map(candidate => candidate.question), query).toContain(expected);
    expect(result).toMatchObject({ requiresSemanticVerification: true, approvalRequired: true });
  }
  ledgerDb.close(); memoryDb.close();
});
