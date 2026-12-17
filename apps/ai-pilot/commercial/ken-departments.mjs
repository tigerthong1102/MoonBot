const valid = (v, max) => typeof v === "string" && v.trim() && Buffer.byteLength(v) <= max &&
  !/[\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(v);
const maxDisplayedFocusBytes = 6000;
export const maxHandoffFocusBytes = 1500;
function validFocus(value) {
  return typeof value === "string" && Buffer.byteLength(value) <= maxDisplayedFocusBytes &&
    valid(value.replace(/\r?\n/g, " "), maxDisplayedFocusBytes);
}

const leads = 4;
const staff = 4;
export const maxTeamSteps = leads + staff + 3;
export const delegation = " For a complex decision, use a lead’s optional staff array only where a separate piece of work materially improves the answer. Prefer a direct answer or leads alone when sufficient. No more than two staff per lead and four staff in total. Each staff member needs the same name, task, level, model and reason fields, independent true and no staff array. Give each a distinct narrow test with evidence for the lead. Use short names without ›. The app runs staff independently before their lead. An independent lead gets only their staff work. Other leads also get preceding lead conclusions. Audit and Ken see all. Use fewer roles for long briefs.";

function assignment(item, options) {
  const { name, task, level, model, reason, independent } = item ?? {};
  if (!valid(name, 120) || name.includes("›") || !valid(task, 600) || !["analysis", "draft"].includes(level)) return;
  if (independent !== undefined && typeof independent !== "boolean") return;
  if (model !== undefined && (!options.some(o => o.id === model) || !valid(reason, 360))) return;
  return { name, task, level, ...(independent ? { independent } : {}), ...(model ? { model, reason } : {}) };
}

const key = name => name.normalize("NFKC").trim().toLowerCase();

export function readPlan(reply, options, supportTeams) {
  let parsed;
  const json = reply.trim().replace(/^```(?:json)?\s*|\s*```$/giu, "");
  try {
    parsed = JSON.parse(json);
  } catch {
    if (!supportTeams) return;
    // Some multiline plans omit only the delimiter before a staff list.
    const repaired = json.replace(/^([ \t]*"reason"[ \t]*:[ \t]*"[^"\\\r\n]{1,360}")(?=[ \t]*\r?\n[ \t]*"staff"[ \t]*:[ \t]*\[)/gmu, "$1,");
    if (json === repaired || repaired.includes("\\u")) return;
    try {
      parsed = JSON.parse(repaired);
    } catch {
      return;
    }
    const count = repaired.match(/"staff"\s*:/gu)?.length;
    if (!Array.isArray(parsed?.team) || parsed.team.filter(item => item?.staff !== undefined).length !== count) return;
  }
  const { focus, team } = parsed ?? {};
  if (!validFocus(focus) || !Array.isArray(team) || team.length > leads) return;
  const names = new Set();
  const roles = [];
  let remaining = supportTeams ? staff : 0;
  for (const item of team) {
    const head = assignment(item, options);
    if (!head || names.has(key(head.name))) return;
    names.add(key(head.name));
    const members = item.staff === undefined ? [] : item.staff;
    if (!Array.isArray(members) || members.length > Math.min(remaining, 2)) return;
    const unit = new Set([key(head.name)]);
    for (const member of members) {
      const job = assignment(member, options);
      if (!job || member.staff !== undefined || member.independent === false || unit.has(key(job.name))) return;
      unit.add(key(job.name));
      const name = head.name + " › " + job.name;
      if (!valid(name, 120)) return;
      roles.push({ ...job, name, reportsTo:head.name, independent:true });
    }
    remaining -= members.length;
    if (members.length) head.staffCount = members.length;
    roles.push(head);
  }
  return { focus, roles };
}

// Number the original reports before selecting what this department may see.
export function departmentReports(roles, job, history) {
  if (!job || !roles.some(role => role.reportsTo)) return history;
  return history.flatMap((report, i) => {
    const parent = roles[i].reportsTo;
    const visible = parent ? parent === job.name : !job.independent;
    return visible ? [{ ...report, step:i + 2 }] : [];
  });
}
