import scenarios from "../../shared/discovery/prompts.json" with { type: "json" };
const allowedQuestions = new Map(scenarios.map(({ id, topic }) => ["q." + id, topic]));
export const questionTopic = (key) => allowedQuestions.get(key);
import topics from "../../shared/discovery-topics.json" with { type: "json" };

const actions = {
  switch: "models",
  bot: "agents",
  image: "creative",
  video: "creative",
  api: "cost",
  skill: "skills",
  local: "local",
  routine: "automation",
  code: "coding",
  campaign: "marketing",
};
export const families = ["gpt", "gemini", "claude", "qwen", "deepseek", "grok", "llama", "mistral", "other"];
const hints = [
  [
    "switch",
    "models",
    3,
    "Try the same short task with two models. Compare accuracy and cost, then keep a default for that task.",
    "Thử giao cùng một việc ngắn cho hai mô hình. So sánh độ chính xác và chi phí rồi chọn mô hình mặc định cho việc đó.",
  ],
  [
    "bot",
    "agents",
    2,
    "Give each agent a role. Let one collect sources, a second draft the answer and a third check it before you publish.",
    "Phân vai cho từng trợ lý. Giao một người tìm nguồn, một người viết nháp và một người kiểm tra trước khi bạn đăng.",
  ],
  [
    "image",
    "creative",
    3,
    "Save a short style guide with your brand colors, lighting and framing. Reuse it for your next set of images.",
    "Lưu bảng màu thương hiệu, cách chiếu sáng và bố cục thành một mẫu ngắn. Dùng lại mẫu đó cho loạt ảnh tiếp theo.",
  ],
  [
    "api",
    "cost",
    4,
    "Open Spending and compare the cost of the same task across models. Try a smaller model for routine drafts.",
    "Mở mục Chi tiêu để so sánh chi phí của cùng một tác vụ trên các mô hình. Thử dùng mô hình nhỏ hơn cho bản nháp thường ngày.",
  ],
  [
    "local",
    "local",
    1,
    "Start a local model on your computer, connect its local endpoint in AI settings and test it with a short prompt.",
    "Chạy mô hình trên máy tính, kết nối địa chỉ cục bộ trong cài đặt AI rồi thử bằng một yêu cầu ngắn.",
  ],
  [
    "repeat",
    "automation",
    1,
    "Turn repeated work into a routine. Set the schedule, try one run and check the result before enabling repeats.",
    "Với việc hay lặp lại, hãy tạo một tác vụ định kỳ. Chọn lịch, chạy thử một lần và kiểm tra kết quả trước khi bật tự động.",
  ],
  [
    "firstSkill",
    "skills",
    1,
    "Try a skill for one of five everyday tasks. Summarize notes, check a draft, compare options, plan a meeting or prepare a report.",
    "Thử một kỹ năng cho một trong năm việc thường ngày. Bạn có thể tóm tắt ghi chú, soát bản nháp, so sánh lựa chọn, chuẩn bị cuộc họp hoặc lập báo cáo.",
  ],
];
const has = (o, k) => typeof k === "string" && Object.hasOwn(o, k);
export function validPulse(key) {
  return (
    typeof key === "string" &&
    (key === "active" ||
      allowedQuestions.has(key) ||
      has(actions, key) ||
      (key.startsWith("model.") && families.includes(key.slice(6))) ||
      (key.startsWith("skill.") && has(topics, key.slice(6))) ||
      (key.startsWith("start.") && has(topics, key.slice(6))))
  );
}
function add(counts, key, day, cap = 12) {
  const times = (counts["$" + key] ??= {});
  if ((times[day] ?? 0) >= cap) return false;
  times[day] = (times[day] ?? 0) + 1;
  return true;
}
export function recordPulse(counts, key, day, measure) {
  if (!validPulse(key)) return false;
  const topic = actions[key] ?? (key.startsWith("model.") ? "models" : key.startsWith("skill.") ? "skills" : null);
  if (!add(counts, key, day, key === "active" ? 1 : 12)) return false;
  if (topic) {
    const days = (counts[topic] ??= {});
    days[day] = (days[day] ?? 0) | 2;
    if (measure && !key.startsWith("model.")) {
      if (!counts["$done." + topic]) {
        const guide = Object.keys(counts)
          .filter((k) => k.startsWith("$guide." + topic + "."))
          .map((k) => [k, Math.max(...Object.keys(counts[k]).map(Number))])
          .filter(([, d]) => day - d >= 0 && day - d < 7)
          .sort((a, b) => b[1] - a[1])[0];
        if (guide) add(counts, "adopt." + guide[0].slice(7), day, 1);
      }
      add(counts, "done." + topic, day, 1);
    }
  }
  return true;
}
export function recordGuide(counts, topic, stamp, day) {
  if (!has(topics, topic) || !Number.isSafeInteger(stamp) || stamp <= 0) return false;
  const key = "guide." + topic + "." + stamp;
  if (!counts["$" + key] && Object.keys(counts).filter((k) => k.startsWith("$guide.")).length >= 30) return false;
  return add(counts, key, day, 1);
}
export function timely(settings, signals, day, lang) {
  if (!settings.enabled || !settings.learn) return;
  const values = (k) => Object.entries(signals["$" + k] ?? {}).filter(([d]) => day - d >= 0 && day - d < 30);
  const count = (k) => values(k).reduce((n, [, v]) => n + v, 0);
  const skillUsed = count("skill") || Object.keys(signals).some((k) => k.startsWith("$skill.") && count(k.slice(1)));
  const performed = Object.keys(signals)
    .filter((k) => k.startsWith("$"))
    .map((k) => k.slice(1));
  const repeated = performed.some((k) => {
    const topic = k.startsWith("skill.") ? "skills" : actions[k];
    return topic && k !== "routine" && !settings.mute.includes(topic) && values(k).length >= 3 && count(k) >= 5;
  });
  const candidates = hints.filter(([key, topic, min]) => {
    if (settings.mute.includes(topic) || settings.less?.includes(topic)) return false;
    if (key === "firstSkill") return !skillUsed && count("active") >= 3;
    if (key === "repeat") return repeated;
    return count(key) >= min;
  });
  if (!candidates.length) return;
  const [id, topic, , en, vi] = candidates[day % candidates.length];
  return { id, topic, text: lang === "vi" ? vi : en };
}

export function questionSuggestions(settings, signals, day, lang) {
  if (!settings.enabled || !settings.questions) return [];
  const byTopic = new Map();
  const choices = scenarios.flatMap(({ id, topic, en, vi }) => {
    if (settings.mute.includes(topic) || settings.less?.includes(topic)) return [];
    const score = Object.entries(signals["$q." + id] ?? {}).reduce((n, [d, value]) => {
      const age = day - Number(d);
      return age < 0 || age >= 30 ? n : n + value * Math.pow(0.5, age / 7);
    }, 0);
    if (!score) return [];
    byTopic.set(topic, (byTopic.get(topic) ?? 0) + score);
    const last = Math.max(...Object.keys(signals["$q." + id]).map(Number));
    return [{ id, topic, text: lang === "vi" ? vi : en, score, last }];
  });
  // Two related requests can confirm an interest even when they use different words.
  // A one-off question cannot qualify through an unrelated topic or a feature click.
  return choices
    .filter((c) => c.score >= 1.4 || (c.score >= 0.65 && byTopic.get(c.topic) >= 1.8))
    .sort((a, b) => b.score - a.score || b.last - a.last)
    .slice(0, 5);
}
