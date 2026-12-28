import { accountAppearance } from "./account-appearance.mjs";
import { assist } from "./discovery-support.mjs";
import { questionSuggestions, questionTopic, recordGuide, recordPulse, timely, validPulse } from "./timely.mjs";
import regions from "../../shared/browser-regions.json" with { type: "json" };
import topics from "../../shared/discovery-topics.json" with { type: "json" };
import { articleUrl, bulletin } from "../browser-app/whats-new.mjs";

import languages from "../../shared/localization/registry.json" with { type: "json" };

import { edition } from "../../shared/browser-edition.mjs";
export { edition };

const dayMS = 86400000;
const blank = () => ({
  enabled: false,
  alerts: false,
  learn: false,
  measure: false,
  follow: [],
  mute: [],
  dismissed: false,
});
const topic = (t) => typeof t === "string" && Object.hasOwn(topics, t);
const list = (value) =>
  Array.isArray(value) &&
  value.length <= Object.keys(topics).length &&
  value.every(topic) &&
  new Set(value).size === value.length;
const exact = (obj, keys) =>
  obj &&
  typeof obj === "object" &&
  !Array.isArray(obj) &&
  Object.keys(obj).length === keys.length &&
  keys.every((k) => Object.hasOwn(obj, k));
function preferences(value) {
  const fields = ["follow", "mute", "learn", "measure"];
  if (value && Object.hasOwn(value, "questions")) {
    if (typeof value.questions !== "boolean") return null;
    fields.push("questions");
  }
  if (value && Object.hasOwn(value, "less")) {
    if (
      !list(value.less) ||
      !list(value.follow) ||
      !list(value.mute) ||
      value.less.some((t) => value.follow.includes(t) || value.mute.includes(t))
    )
      return null;
    fields.push("less");
  }
  if (value && Object.hasOwn(value, "alerts")) fields.push("alerts");
  if (
    !exact(value, fields) ||
    !list(value.follow) ||
    !list(value.mute) ||
    value.follow.some((t) => value.mute.includes(t)) ||
    typeof value.learn !== "boolean" ||
    typeof value.measure !== "boolean"
  )
    return null;
  if (value.alerts !== undefined && typeof value.alerts !== "boolean") return null;
  if (value.alerts && !value.follow.length) return null;
  return { alerts: false, ...value, enabled: true, dismissed: true };
}

const matchers = [
  ["shopping", /shopping|coupon|deal alert|price comparison|checkout|săn sale|mua sắm/i],
  ["sales", /retail|\bsellers?\b|sales team|\borders?\b|customer service|bán hàng|đơn hàng/i],
  ["work", /meeting notes|spreadsheet|translation|weekly report|biên bản|bảng tính/i],
  ["funding", /funding|series [a-e]\b|gọi vốn|financement|融资|資金調達/i],
  ["robotics", /robot|humanoid|机器人|機器人|ロボット|로봇/i],
  ["creative", /video|slides|image|audio|voice|giọng nói|tạo ảnh|hình ảnh|视频|影片|画像|音声/i],
  ["local", /ollama|lm studio|llama\.cpp|on.device|local ai|cục bộ|trên máy|本地/i],
  ["cost", /pricing|supplier quotes|\bcosts?\b|budget|chi phí|ngân sách|kosten|coût|precio|费用|料金/i],
  [
    "automation",
    /schedul|automat|routine|workflow|support queue|handoff|action register|lên lịch|hẹn giờ|hẹn ai|tự động|自動|自动/i,
  ],
  ["skills", /skills?|kỹ năng|技能|スキル|mcp\b/i],
  ["marketing", /email|marketing|campaign|product demo|publish|customer interview|tiếp thị|quảng cáo|营销/i],
  ["coding", /github|opencode|codex|coding|claude code|developer|lập trình|编程|開発/i],
  ["agents", /agents?|đội ngũ|nhóm ai|trợ lý|智能体|エージェント/i],
  ["models", /model|gpt|claude|deepseek|gemini|grok|llama|qwen|mô hình|模型/i],
];
export function classify(item) {
  const tag = item.category
    ?.trim()
    .toLowerCase()
    .replace(/^startupbot:/, "");
  if (topic(tag)) return tag;
  return topicsFor(item)[0] ?? "other";
}

const topicCache = new Map();
export function topicsFor(item) {
  const tag = item.category
    ?.trim()
    .toLowerCase()
    .replace(/^startupbot:/, "");
  const { title, description } = item.reference ?? item;
  const id = JSON.stringify([tag, title, description]);
  const cached = topicCache.get(id);
  if (cached) return cached;
  const keys = new Set(topic(tag) ? [tag] : []);
  for (const text of [title, description]) {
    if (!text) continue;
    for (const [key, re] of matchers) if (re.test(text)) keys.add(key);
  }
  const result = [...keys].slice(0, 4);
  if (topicCache.size >= 512) topicCache.delete(topicCache.keys().next().value);
  topicCache.set(id, result);
  return result;
}

export function rank(items, settings, signals, day, guideTopic) {
  const scored = items
    .map((item, index) => {
      const tags = topicsFor(item);
      const key =
          tags.find((t) => settings.follow.includes(t)) ??
          (tags.includes(guideTopic) ? guideTopic : tags[0]) ??
          "other",
        follow = settings.follow.includes(key);
      const activity = Object.entries(signals[key] ?? {}).reduce((sum, [d, flags]) => {
        const age = day - Number(d);
        if (age < 0 || age >= 30) return sum;
        return sum + ((flags & 1 ? 1 : 0) + (flags & 2 ? 2 : 0)) * Math.pow(0.5, age / 7);
      }, 0);
      return {
        item: {
          title: item.title,
          href: item.href,
          topic: key,
          ...(item.published > 0 && item.href.includes("://blog.startupbot.ai/") ? { guide: item.published } : {}),
          reason: follow ? "follow" : key === guideTopic || activity > 0 ? "activity" : "recent",
        },
        hidden: tags.some((t) => settings.mute.includes(t)),
        score: settings.less?.includes(key) ? -1 : (key === guideTopic ? 100 : 0) + (follow ? 50 : 0) + activity,
        index,
      };
    })
    .filter((r) => !r.hidden)
    .sort((a, b) => Number(a.score < 0) - Number(b.score < 0));
  if (!scored.length) return [];
  const first = scored.shift();
  const picked = [{ ...first.item, reason: "recent" }];
  const candidates = scored.filter((x) => x.score > 0).sort((a, b) => b.score - a.score || a.index - b.index);
  for (const { item } of candidates) {
    if (picked.length === 4) break;
    if (picked.filter((x) => x.topic === item.topic).length < 2) picked.push(item);
  }
  const fresh = scored.filter((x) => !picked.includes(x.item));
  const explore = fresh.find((x) => !picked.some((it) => it.topic === x.item.topic));
  if (explore && picked.length > 1) picked.push({ ...explore.item, reason: "explore" });
  for (const { item } of fresh) {
    if (picked.length === 5) break;
    if (!picked.some((it) => it.href === item.href)) picked.push({ ...item, reason: "recent" });
  }
  return picked;
}

// Handwritten tips are served only inside the panel, never as notifications.
// Keep these independent of article titles and any user-provided content.
const tips = {
  shopping: [
    "Compare the final basket price after coupons and shipping.",
    "So giá giỏ hàng sau khi trừ mã giảm giá và cộng phí giao hàng.",
  ],
  sales: [
    "Calculate the profit per order after fees before choosing a discount.",
    "Tính lãi mỗi đơn sau các loại phí trước khi chọn mức giảm giá.",
  ],
  work: [
    "End each meeting with decisions, owners and deadlines.",
    "Chốt mỗi cuộc họp bằng việc cần làm, người phụ trách và thời hạn.",
  ],
  cost: [
    "To compare costs, run the same short task on two models and check usage before committing a larger job.",
    "Hãy thử cùng một việc nhỏ với hai mô hình rồi so sánh chi phí trước khi giao việc lớn.",
  ],
  skills: [
    "Test a new skill with a sample file before using it on your own documents.",
    "Thử kỹ năng mới với một tệp mẫu trước khi dùng cho tài liệu của bạn.",
  ],
  models: [
    "Compare model answers with the same question and check one important claim against its original source.",
    "Hỏi các mô hình cùng một câu rồi đối chiếu một chi tiết quan trọng với nguồn gốc.",
  ],
  agents: [
    "Give one agent the draft and another a checklist to review it. Ask both to flag uncertainties.",
    "Giao một trợ lý viết nháp, một trợ lý rà theo danh sách tiêu chí. Yêu cầu cả hai đánh dấu điểm chưa chắc chắn.",
  ],
  automation: [
    "Test a recurring task once with sample data. Check the time zone before setting the schedule.",
    "Chạy thử tác vụ với dữ liệu mẫu rồi kiểm tra múi giờ trước khi đặt lịch lặp lại.",
  ],
  coding: [
    "Ask for a failing test that reproduces a bug before asking for the fix.",
    "Hãy yêu cầu viết bài kiểm thử tái hiện được lỗi trước khi sửa mã.",
  ],
  local: [
    "Before choosing a local model, compare response times on the same prompt and device.",
    "Trước khi chọn mô hình chạy trên máy, hãy so thời gian trả lời cùng một câu hỏi trên cùng thiết bị.",
  ],
  creative: [
    "Review a storyboard before generating the full video to catch missing shots early.",
    "Xem trước kịch bản phân cảnh để phát hiện cảnh còn thiếu trước khi tạo video.",
  ],
  marketing: [
    "Give your writing agent one audience and one action you want the reader to take.",
    "Nêu rõ nhóm độc giả và một hành động bạn muốn họ thực hiện khi giao việc cho trợ lý viết bài.",
  ],
  funding: [
    "Check whether the amount announced is new funding or a total across several rounds.",
    "Kiểm tra xem con số công bố là vốn mới hay tổng số vốn của nhiều vòng.",
  ],
  robotics: [
    "When watching a robot demo, check which steps were autonomous and where an operator helped.",
    "Khi xem robot trình diễn, hãy tìm hiểu bước nào robot tự làm, bước nào cần người điều khiển.",
  ],
};
function suggestion(settings, signals, lang) {
  if (!settings.enabled) return;
  const eligible = Object.keys(tips).filter((key) => !settings.mute.includes(key));
  const recent = eligible
    .filter((key) => signals[key] && !settings.less?.includes(key))
    .sort(
      (a, b) => Math.max(...Object.keys(signals[b]).map(Number)) - Math.max(...Object.keys(signals[a]).map(Number)),
    );
  const selected = recent[0] ?? settings.follow[0];
  if (selected) return tips[selected][lang === "vi" ? 1 : 0];
}

function trim(map, day) {
  for (const [k, days] of Object.entries(map)) {
    for (const d of Object.keys(days)) if (Number(d) <= day - 30) delete days[d];
    if (!Object.keys(days).length) delete map[k];
  }
  return map;
}
function mark(map, key, day, bit) {
  const days = (map[key] ??= {});
  const old = days[day] ?? 0;
  days[day] = old | bit;
  return days[day] !== old;
}

// A single account cursor lets the first active client claim a publication once.
// Claiming before delivery favors a missed alert over a duplicate after a network failure.
async function nextAlert(db, owner, lang, feed, reply, row) {
  if (!row) return reply(200, { subscribed: false });
  const respond = reply;
  reply = (status, data) => respond(status, { ...data, profile: { owner, revision: row.revision, settings } });

  const settings = JSON.parse(row.settings);
  if (!row.alert_after || !settings.enabled || !settings.alerts || !settings.follow.length)
    return reply(200, { subscribed: false });
  const now = Date.now();
  const from = Math.max(row.alert_after, now - 86400000);
  const data = await feed(lang, "world", null, (items) =>
    items.filter(
      (item) =>
        item.published > from &&
        item.published <= now &&
        topicsFor(item).some((t) => settings.follow.includes(t)) &&
        !topicsFor(item).some((t) => settings.mute.includes(t)),
    ),
  );
  const matches = [...(data?.news ?? []), ...(data?.blog ?? [])].sort((a, b) => b.published - a.published);
  if (!matches.length) return reply(200, { subscribed: true });
  const story = matches[0];
  const claim = await db
    .prepare(
      "UPDATE discovery_preferences SET alert_after=?, sequence=sequence+1 WHERE owner=? AND revision=? AND alert_after=?",
    )
    .bind(story.published, owner, row.revision, row.alert_after)
    .run();
  if (claim.meta.changes !== 1) return reply(200, { subscribed: true });
  return reply(200, {
    subscribed: true,
    story: { title: story.title, href: story.href, topic: topicsFor(story).find((t) => settings.follow.includes(t)) },
  });
}

// The account worker and both publications share a zone. Use the same
// public service bindings as the browser worker, with fresh anonymous GETs.
export async function readPin(db, lang) {
  if (!languages.some((l) => l.id === lang)) return null;
  try {
    const row = await db
      .prepare("SELECT json_extract(links, ?) AS href FROM discovery_pin WHERE singleton=1 AND expires>unixepoch()")
      .bind('$."' + lang + '"')
      .first();
    if (typeof row?.href !== "string") return null;
    const path = lang === "zh" ? "zh-cn" : lang;
    for (const site of ["news", "blog"]) {
      const url = articleUrl(row.href, "https://" + site + ".startupbot.ai/" + path + "/" + site + "/");
      if (url) return url;
    }
  } catch {
    // No pin until the optional publication table is available.
  }
  return null;
}

export function accountDiscovery(env, owner, body, country) {
  if (body?.action === "appearance.read" || body?.action === "appearance.save") return accountAppearance(env.DB, owner, body);
  if (body?.action === "assist") return assist(env, owner, body);
  function publicFeed(url, init) {
    const host = new URL(url).hostname;
    const service =
      host === "news.startupbot.ai" ? env.NEWS_PUBLIC : host === "blog.startupbot.ai" ? env.BLOG_PUBLIC : null;
    if (!service) throw Error("Missing publication binding");
    return service.fetch(new Request(url, init));
  }
  return discovery(env.DB, owner, body, country, async (lang, region, detected, rankItems) =>
    bulletin(
      lang,
      region,
      detected,
      rankItems,
      publicFeed,
      undefined,
      body?.action === "read" ? await readPin(env.DB, lang) : undefined,
    ),
  );
}

export async function discovery(db, owner, body, country, feed = bulletin, day = Math.floor(Date.now() / dayMS)) {
  const reply = (status, data) =>
    Response.json(data, {
      status,
      headers: { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" },
    });
  const invalid = () => reply(400, { error: "invalid_update" });
  const conflict = () => reply(409, { error: "refresh_required" });
  if (!body || typeof body !== "object" || Array.isArray(body)) return invalid();
  const { action } = body;
  if (action === "next") {
    if (!exact(body, ["action", "lang"]) || typeof body.lang !== "string" || body.lang.length > 48) return invalid();
    const row = await db
      .prepare("SELECT revision,settings,alert_after,signals,measured FROM discovery_preferences WHERE owner=?")
      .bind(owner)
      .first();
    if (row) {
      const { learn, measure } = JSON.parse(row.settings);
      if ((learn && !JSON.parse(row.signals).$active?.[day]) || (measure && !JSON.parse(row.measured).$active?.[day]))
        await discovery(
          db,
          owner,
          { action: "pulse", key: "active", owner, revision: row.revision },
          country,
          feed,
          day,
        );
    }
    return nextAlert(db, owner, edition(body.lang), feed, reply, row);
  }
  if (action === "ideas" && exact(body, ["action"])) {
    const row = await db
      .prepare("SELECT settings,signals FROM discovery_preferences WHERE owner=?")
      .bind(owner)
      .first();
    const ideas = row ? questionSuggestions(JSON.parse(row.settings), JSON.parse(row.signals), day, "en") : [];
    return reply(200, { ids: ideas.map(({ id }) => id) });
  }
  if (action === "profile" && exact(body, ["action"])) {
    const row = await db
      .prepare("SELECT settings,revision FROM discovery_preferences WHERE owner=?")
      .bind(owner)
      .first();
    return reply(200, { owner, revision: row?.revision ?? "", settings: row ? JSON.parse(row.settings) : blank() });
  }
  const read = action === "read",
    pulse = action === "pulse",
    guide = action === "guide",
    event = action === "signal" || pulse || guide;
  const expected = read ? ["action", "lang", "region"] : ["action", "owner", "revision"];
  if (action === "save") expected.push("preferences");
  else if (pulse) expected.push("key");
  else if (guide) expected.push("lang", "stamp");
  else if (action === "help") expected.push("grant");
  else if (event) expected.push("kind", "topic");
  else if (!read && !["clear", "disable", "later"].includes(action)) return invalid();
  if (!exact(body, expected)) return invalid();
  if (!read && body.owner !== owner) return conflict();
  if (action === "signal" && (!topic(body.topic) || !["open", "use"].includes(body.kind))) return invalid();
  if (read && (typeof body.lang !== "string" || typeof body.region !== "string")) return invalid();
  if (pulse && !validPulse(body.key)) return invalid();
  if (guide && (typeof body.lang !== "string" || !Number.isSafeInteger(body.stamp))) return invalid();
  if (action === "help") {
    if (typeof body.grant !== "boolean") return invalid();
    if (!body.grant) {
      await db.prepare("DELETE FROM discovery_help WHERE owner=?").bind(owner).run();
      return reply(200, { ok: true });
    }
    const ticket = crypto.randomUUID();
    const res = await db
      .prepare(
        "INSERT OR REPLACE INTO discovery_help(owner,ticket,revision,expires) SELECT owner,?,revision,unixepoch()+600 FROM discovery_preferences WHERE owner=? AND revision=? AND json_extract(settings,'$.enabled')=1",
      )
      .bind(ticket, owner, body.revision)
      .run();
    return res.meta.changes ? reply(200, { ok: true, ticket }) : conflict();
  }
  for (let attempts = 0; attempts < 3; attempts++) {
    const row = await db.prepare("SELECT * FROM discovery_preferences WHERE owner=?").bind(owner).first();
    let settings = row ? JSON.parse(row.settings) : blank();
    const old = row?.revision ?? "";
    let signals = trim(JSON.parse(row?.signals ?? "{}"), day);
    let measured = trim(JSON.parse(row?.measured ?? "{}"), day);
    if (read) {
      const lang = edition(body.lang);
      const ideas = questionSuggestions(settings, signals, day, lang);
      const practical = timely(settings, signals, day, lang);
      const ordered = ideas.slice(0, 3);
      if (practical) ordered.push(practical);
      const hint = ordered.length ? ordered[day % ordered.length] : undefined;
      const data = await feed(lang, body.region, country, (items) =>
        rank(
          items,
          settings,
          signals,
          day,
          items[0]?.href.includes("://blog.startupbot.ai/") ? hint?.topic : ideas[0]?.topic,
        ),
      );
      if (!data) return invalid();
      const labels = Object.fromEntries(Object.entries(topics).map(([id, text]) => [id, text[lang === "vi" ? 1 : 0]]));
      return reply(200, {
        ...data,
        owner,
        revision: old,
        settings,
        topics: labels,
        tip: hint?.text ?? suggestion(settings, signals, lang),
        tipKind: hint?.id,
        questionHint: ideas.includes(hint),
        ideas: ideas.map(({ id, topic, text }) => ({ id, topic, text })),
      });
    }
    if (body.revision !== old) return conflict();
    if (event) {
      const question = pulse && body.key.startsWith("q.");
      if (!settings.enabled || (question ? !settings.questions : !(settings.learn || settings.measure)))
        return conflict();
      if (pulse) {
        if (
          question &&
          (settings.mute.includes(questionTopic(body.key)) || settings.less?.includes(questionTopic(body.key)))
        )
          return reply(200, { ok: true });
        const a = (question || settings.learn) && recordPulse(signals, body.key, day, false);
        const b = !question && settings.measure && recordPulse(measured, body.key, day, true);
        if (!a && !b) return reply(200, { ok: true });
      } else if (guide) {
        if (!settings.measure) return conflict();
        const data = await feed(edition(body.lang), "world", null, (items) =>
          items.filter((i) => i.published === body.stamp),
        );
        if (data?.blog.length !== 1 || !topic(classify(data.blog[0]))) return invalid();
        if (!recordGuide(measured, classify(data.blog[0]), body.stamp, day)) return reply(200, { ok: true });
      } else {
        const bit = body.kind === "open" ? 1 : 2;
        const a = settings.learn && mark(signals, body.topic, day, bit);
        const b = settings.measure && mark(measured, body.topic, day, bit);
        if (!a && !b) return reply(200, { ok: true });
      }
    } else if (action === "save") {
      settings = preferences(body.preferences);
      if (!settings) return invalid();
      for (const key of Object.keys(signals)) {
        if (
          key.startsWith("$q.")
            ? !settings.questions ||
              settings.mute.includes(questionTopic(key.slice(1))) ||
              settings.less?.includes(questionTopic(key.slice(1)))
            : !settings.learn
        )
          delete signals[key];
      }
      if (!settings.measure) measured = {};
    } else if (action === "clear" && settings.enabled) {
      signals = {};
      measured = {};
    } else {
      if (action === "later" && settings.enabled) return conflict();
      settings = { ...blank(), dismissed: true };
      signals = {};
      measured = {};
    }
    const revision = event ? old : crypto.randomUUID();
    const expiry = [...Object.values(signals), ...Object.values(measured)].flatMap((days) =>
      Object.keys(days).map(Number),
    );
    const before = row && JSON.parse(row.settings);
    const sameTopics =
      before?.alerts &&
      before.follow.length === settings.follow.length &&
      before.follow.every((t) => settings.follow.includes(t));
    const cursor = settings.alerts ? (sameTopics ? row.alert_after : Date.now()) : null;
    const args = [
      settings.measure ? (action === "clear" ? day : (row?.measure_start ?? day)) : null,
      settings.measure ? (row?.market ?? (regions.includes(country) ? country : null)) : null,
      cursor,
      revision,
      event ? row.consent_day : day,
      JSON.stringify(settings),
      JSON.stringify(signals),
      JSON.stringify(measured),
      expiry.length ? Math.min(...expiry) + 30 : null,
      owner,
    ];
    const result = row
      ? await db
          .prepare(
            "UPDATE discovery_preferences SET measure_start=?,market=?,alert_after=?,revision=?,consent_day=?,settings=?,signals=?,measured=?,expires_day=?,sequence=sequence+1 WHERE owner=? AND sequence=? AND revision=?",
          )
          .bind(...args, row.sequence, old)
          .run()
      : await db
          .prepare(
            "INSERT INTO discovery_preferences(measure_start,market,alert_after,revision,consent_day,settings,signals,measured,expires_day,owner) VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT(owner) DO NOTHING",
          )
          .bind(...args)
          .run();
    if (result.meta.changes === 1) return reply(200, { ok: true, revision });
  }
  return conflict();
}

export async function expireDiscovery(db, day = Math.floor(Date.now() / dayMS)) {
  for (let i = 0; i < 20; i++) {
    const { results } = await db
      .prepare(
        "SELECT owner,sequence,signals,measured FROM discovery_preferences WHERE expires_day<=? ORDER BY expires_day LIMIT 50",
      )
      .bind(day)
      .all();
    if (!results.length) break;
    await db.batch(
      results.map((row) => {
        const a = trim(JSON.parse(row.signals), day),
          b = trim(JSON.parse(row.measured), day);
        const days = [...Object.values(a), ...Object.values(b)].flatMap((d) => Object.keys(d).map(Number));
        return db
          .prepare(
            "UPDATE discovery_preferences SET signals=?,measured=?,expires_day=?,sequence=sequence+1 WHERE owner=? AND sequence=?",
          )
          .bind(
            JSON.stringify(a),
            JSON.stringify(b),
            days.length ? Math.min(...days) + 30 : null,
            row.owner,
            row.sequence,
          );
      }),
    );
  }
}

export async function refreshBrief(db) {
  await db.batch([
    db.prepare("DELETE FROM discovery_help WHERE expires<=unixepoch()"),
    db.prepare("DELETE FROM discovery_access_log WHERE accessed<unixepoch()-7776000"),
    db.prepare("DELETE FROM discovery_metrics"),
    db.prepare(
      "INSERT INTO discovery_metrics SELECT dimension,label,accounts,successes,unixepoch() FROM discovery_rollup",
    ),
    db.prepare("DELETE FROM discovery_brief"),
    db.prepare(`INSERT INTO discovery_brief(topic,opens,visits,repeat_days,pitch,updated_at)
      SELECT topic,opens,visits,repeat_days,
        CASE WHEN visits IS NOT NULL AND (opens IS NULL OR visits>opens) THEN 'walkthrough'
             WHEN repeat_days IS NOT NULL THEN 'experiment'
             ELSE 'explainer' END, unixepoch()
      FROM discovery_trends WHERE topic NOT GLOB '$*'`),
  ]);
}
