import { Window } from "happy-dom";
import assert from "node:assert/strict";
import test from "node:test";
import { allowanceProgress, renderAllowanceNotice, renderSandboxExposure, renderUsage } from "./usage-ui.js";

function fixture() {
  const window = new Window();
  const root = window.document.createElement("main");
  const node = (parent, tag, text = "") => {
    const element = window.document.createElement(tag);
    element.textContent = text;
    parent.append(element);
    return element;
  };
  return {
    window,
    root,
    node,
    usd: (micros) => "$" + (micros / 1e6).toFixed(6),
    date: () => "13/12/2026",
    close: () => window.close(),
  };
}

test("Managed usage shows task step, role, model, reservation and settled cost without prompt or output", () => {
  const f = fixture();
  try {
    renderUsage(
      f.root,
      [
        {
          kind: "team",
          taskId: "task-123",
          step: 2,
          role: "finance",
          model: "openai/gpt-4.1-mini",
          state: "settled",
          cost: 800,
          held: 1400,
          created: Date.now(),
          prompt: "private prompt must not render",
          reply: "private output must not render",
        },
        {
          kind: "routine",
          taskId: "routine-456",
          step: null,
          role: "scheduler",
          model: "openai/gpt-4.1-mini",
          state: "held",
          cost: null,
          held: 1600,
          created: Date.now(),
        },
        {
          kind: "other",
          taskId: "request-789",
          step: null,
          role: null,
          model: "openai/gpt-4.1-nano",
          state: "held",
          cost: null,
          held: 1200,
          created: Date.now(),
        },
      ],
      f,
    );
    const text = f.root.textContent;
    assert.match(text, /Nhóm AI · Bước 3 · Tài chính/);
    assert.match(text, /openai\/gpt-4\.1-mini/);
    assert.match(text, /Mã tác vụ · task-123/);
    assert.match(text, /Đã chốt · \$0\.000800 · Dự phòng ban đầu \$0\.001400/);
    assert.match(text, /Lịch định kỳ · Tác vụ định kỳ/);
    assert.match(text, /Đang giữ tối đa \$0\.001600/);
    assert.match(text, /Tác vụ khác/);
    assert.match(text, /BYOK và mô hình cục bộ không trừ hạn mức Managed này/);
    assert.doesNotMatch(text, /private prompt|private output/);
    f.close();
  } catch (error) {
    f.close();
    throw error;
  }
});

test("allowance thresholds include held amounts and link to task history without payment controls", () => {
  const f = fixture();
  try {
    const state = allowanceProgress(4_500_000, 600_000, 10_000_000);
    assert.deepEqual(state, { committed: 5_100_000, percent: 51 });
    renderAllowanceNotice(f.root, 49, f.node);
    assert.equal(f.root.childElementCount, 0);
    renderAllowanceNotice(f.root, 51, f.node);
    assert.match(f.root.textContent, /ít nhất một nửa hạn mức/);
    assert.equal(f.root.querySelector("a")?.getAttribute("href"), "#history");
    assert.equal(f.root.querySelector("button"), null);

    f.root.replaceChildren();
    renderAllowanceNotice(f.root, 80, f.node);
    assert.match(f.root.textContent, /ít nhất 80% hạn mức/);
    f.root.replaceChildren();
    renderAllowanceNotice(f.root, 95, f.node);
    assert.match(f.root.textContent, /Sắp hết hạn mức, tính cả khoản đang giữ/);
    f.root.replaceChildren();
    renderAllowanceNotice(f.root, 100, f.node);
    assert.match(f.root.textContent, /Lượt Managed mới có thể bị từ chối/);
    f.close();
  } catch (error) {
    f.close();
    throw error;
  }
});

test("sandbox exposure uses only operator-safe amounts, counts and status", () => {
  const f = fixture();
  try {
    renderSandboxExposure(
      f.root,
      {
        sandbox: {
          status: "low",
          source: "declared",
          at: Date.now(),
          committed: 2_000_000,
          pending: 3,
          held: 400_000,
          workspaceRemaining: 1_000_000,
          capacity: 5_000_000,
          headroom: 600_000,
          newOrders: 2,
        },
      },
      f,
    );
    const text = f.root.textContent;
    assert.match(text, /Ngân sách đã kiểm tra thấp hơn tổng cam kết hiện tại/);
    assert.match(text, /Nguồn: khai báo ngân sách có thời hạn/);
    assert.match(text, /Đã cam kết \$2\.000000 · Đang giữ \$0\.400000 · 3 đơn đang chờ/);
    assert.match(text, /Hạn mức workspace còn \$1\.000000 · Sức chứa \$5\.000000 · Dư địa \$0\.600000/);
    assert.match(text, /Đây không phải số dư tổng của tài khoản OpenRouter/);
    assert.match(text, /Còn 2 suất cấp phát mới/);
    assert.match(text, /Số tiền tính bằng USD/);
    f.close();
  } catch (error) {
    f.close();
    throw error;
  }
});

test("unknown funding does not present an unverified amount as zero", () => {
  const f = fixture();
  try {
    renderSandboxExposure(
      f.root,
      {
        sandbox: {
          status: "unknown",
          source: "unknown",
          pending: 0,
          held: 0,
          committed: 0,
          capacity: null,
          headroom: null,
          workspaceRemaining: null,
        },
      },
      f,
    );
    assert.match(f.root.textContent, /Tạm dừng cấp phát mới/);
    assert.doesNotMatch(f.root.textContent, /Hạn mức workspace còn|Sức chứa|Dư địa/);
  } finally {
    f.close();
  }
});

test("custom thresholds replace default copy even below half and cannot hide exhaustion", () => {
  const f = fixture();
  try {
    for (const [percent, threshold, text] of [[25, 25, /25%/], [85, 60, /60%/], [95, 90, /90%/], [100, 0, /Đã hết/]]) {
      f.root.replaceChildren();
      renderAllowanceNotice(f.root, percent, f.node, threshold);
      assert.match(f.root.textContent, text);
      assert.equal(f.root.querySelectorAll("strong").length, 1);
    }
    f.root.replaceChildren();
    renderAllowanceNotice(f.root, 80, f.node, 0);
    assert.equal(f.root.childElementCount, 0);
    assert.equal(allowanceProgress(Number.MAX_SAFE_INTEGER - 1, 0, Number.MAX_SAFE_INTEGER).percent, 99);
  } finally {
    f.close();
  }
});

test("admin sees every current period and can compare a named provider limit with the ledger", async () => {
  const { accountLookup } = await import("./account-lookup-ui.js");
  const f = fixture();
  try {
    const actions = new Map(),
      requests = [];
    const api = async (path, query) => {
      assert.equal(path, "admin");
      requests.push(query);
      if (query.action === "providerUsage")
        return { used: 32, limit: 19000, matches: true, disabled: false, at: Date.now() };
      return {
        rows: [
          {
            owner: "account-a",
            name: "Plus",
            state: "active",
            payment: "order-a",
            hash: "public-id",
            providerName: "startupbot-sandbox-test",
            providerLimit: 19000,
            current: true,
            spent: 1032,
            used: 32,
            pending: 1000,
            credits: 10000000,
            provisioning: "ready",
            currency: "USD",
            amount: 1900,
          },
        ],
        next: null,
      };
    };
    accountLookup(f.root, { ...f, api, bind: (el, fn) => actions.set(el, fn) });
    const click = (label) =>
      actions.get([...f.root.querySelectorAll("button")].find((b) => b.textContent === label))();
    await click("Xem tất cả tài khoản trong kỳ");
    assert.equal(requests[0].field, "current");
    assert.match(f.root.textContent, /account-a/);
    assert.match(f.root.textContent, /\$0\.017968/);
    await click("Đối soát OpenRouter");
    assert.deepEqual(requests[1], { action: "providerUsage", name: "startupbot-sandbox-test" });
    assert.match(f.root.textContent, /OpenRouter ghi nhận \$0\.000032/);
    assert.match(f.root.textContent, /Trần khớp/);
    f.root.querySelector("select").value = "providerName";
    f.root.querySelector("input").value = "startupbot-sandbox-test";
    await actions.get(f.root.querySelector("form"))();
    assert.equal(requests[2].field, "providerName");
    assert.equal(requests[2].value, "startupbot-sandbox-test");
  } finally {
    f.close();
  }
});
