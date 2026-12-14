import { workspaceModels } from "./model-routes.mjs";
import { enabledModels } from "./allowance.mjs";
import { mobileAiRoutines } from "../mobile-ai-routines.mjs";
import { mobileScheduleIssuer } from "../mobile-schedule-issuer.mjs";
import { seal, open } from "../mobile-sessions.mjs";
import { requireState as check } from "./periods.mjs";

// Separate commercial DB, shared scheduling logic. Never call the pilot inference gateway.
export function recurring(s, ai, config, master, issuer = mobileScheduleIssuer(config.accounts, fetch)) {
  const approved = workspaceModels(config);
  function checkModel(g, model, routes) {
    s.catalog.permitted(g, model);
    check((!approved || approved.includes(model)) && enabledModels(s, [model], routes).length, "model_unavailable");
  }
  const settings = (model) => ({
    model,
    maxOutput: 512,
    maxPromptUsdPerMillion: 1,
    maxOutputUsdPerMillion: 2,
    managedLimits: {
      enabled: true,
      concurrent: 1,
      requestsPerMinute: 10,
      dailyMicros: 600000,
      monthlyMicros: 600000,
    },
  });
  const scope = (owner, id, field) => JSON.stringify(["commercial-routine", s.environment, owner, id, field]);
  const encode = (owner, id, field, value) => seal(master, scope(owner, id, field), value).toString("base64url");
  const decode = (owner, id, field, value) =>
    open(master, scope(owner, id, field), Buffer.from(value, "base64url"));
  const proofIssue = async (token) => issuer.issue(token);
  const proofCheck = async (proof, owner) => {
    if (!config.owners.includes(owner)) return false;
    const { grant, receipt } = JSON.parse(decode(owner, "authorization", "proof", proof));
    return s.active(owner).id === grant && (await issuer.check(receipt, owner));
  };
  const gateway = {
    routineQuote: ai.routineQuote ?? (() => 16536),
    commercialPeriod: true,
    pauseReason(code) {
      if (code === "routine_cap_exceeded") return "quote_paused";
      if (code === "pending_reconciliation") return "reconciliation_paused";
      if (["allowance_exhausted", "five_hour_limit", "daily_limit", "weekly_limit"].includes(code))
        return "budget_paused";
    },
    routinePrompt: (r) => decode(r.owner, r.id, "text", r.prompt),
    reconcile: ai.reconcile,
    async run(owner, id, request, limits, stream, hooks) {
      const current = s.active(owner);
      checkModel(current, request.model, [request.model]);
      const grant = current.id;
      const job = s.get("SELECT routine,due FROM ai_schedule_runs WHERE owner=? AND id=?", owner, id);
      const authorize = async () => {
        await hooks.verifyIssuer();
        check(s.active(owner).id === grant, "period_changed");
        checkModel(current, request.model, [request.model]);
      };
      const result = await ai.scheduled(owner, id, request.model, request.messages[0].content, authorize, (amount) => {
        hooks.reserve(amount);
        check(hooks.dispatch(), "routine_changed");
      });
      const output =
        result.reply?.trim() && result.reply.length <= 16000 && result.finish === "stop"
          ? encode(owner, job.routine, String(job.due), result.reply)
          : "";
      hooks.received({ choices: [{ finish_reason: result.finish, message: { content: output } }] });
    },
  };
  const jobs = mobileAiRoutines(s.ledger, gateway, settings, { issue: proofIssue, check: proofCheck });
  function listing(owner) {
    const result = jobs.listing(owner);
    for (const row of result.schedules) {
      row.prompt = decode(owner, row.id, "text", row.prompt);
      // Claim decrements remaining before the issuer replies. History is paginated and
      // may no longer contain that run, so query the same owner and schedule version.
      if (row.active && row.expires > Date.now())
        row.pendingDispatch = Boolean(s.get(
          `SELECT 1 FROM ai_schedule_runs WHERE owner=? AND routine=? AND version=?
           AND status IN ('planned','reserved') LIMIT 1`,
          owner, row.id, row.version,
        ));
      if (!row.active && row.remaining > 0)
        row.pauseReason = s.get(
          `SELECT status FROM ai_schedule_runs WHERE owner=? AND routine=? AND version=?
           AND status IN ('budget_paused','reconciliation_paused','quote_paused')`,
          owner, row.id, row.version - 1,
        )?.status;
    }
    for (const row of result.runs)
      if (row.output) row.output = decode(owner, row.routine, String(row.due), row.output);
    return result;
  }
  async function edit(owner, body, token, authorize) {
    const op = body.operation;
    check(config.owners.includes(owner), "staging_only");
    await authorize();
    if (op === "list") return listing(owner);
    if (op === "revoke") {
      s.ledger.tx(() => jobs.edit(owner, op, body));
      return listing(owner);
    }
    check(["quote", "enable"].includes(op) && body.runs >= 1 && body.runs <= 3, "invalid_routine");
    const g = s.active(owner);
    check(g.id === body.period, "period_changed");
    const { model } = body;
    checkModel(g, model);
    const issued = await jobs.issueProof(token);
    await authorize();
    check(s.active(owner).id === g.id, "period_changed");
    checkModel(g, model);
    const proof = {
      proof: encode(owner, "authorization", "proof", JSON.stringify({ receipt: issued.proof, grant: g.id })),
      expiresAt: Math.min(issued.expiresAt, g.end),
    };
    return s.ledger.tx(() => {
      if (op === "quote") return jobs.edit(owner, op, { ...body, model }, proof);
      check(body.consent === "schedule-commercial-ai" && body.expires <= g.end, "routine_changed");
      const prior = s.get("SELECT id FROM ai_schedules WHERE owner=? AND id=?", owner, body.id);
      jobs.edit(owner, op, { ...body, consent: "schedule-managed-ai" }, proof);
      if (!prior) {
        s.run(
          "UPDATE ai_schedules SET prompt=? WHERE owner=? AND id=?",
          encode(owner, body.id, "text", body.prompt),
          owner,
          body.id,
        );
        s.audit("routine_enabled", body.id, { owner, grant: g.id, amount: body.totalMicros, model });
      }
      return listing(owner);
    });
  }
  return { edit, tick: jobs.tick };
}
