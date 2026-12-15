import { workbookTools, metricText } from "./workbook.js";
import { requireState as check } from "./periods.mjs";

export function workbookTurn(text, history, input, language) {
  check(!input.saveProgress, "invalid_work");
  const question = { role: "user", content: text };
  if (!input.step) {
    check(input.metrics === undefined && input.approved === undefined, "invalid_work");
    return {
      role: "analyst",
      body: {
        messages: [
          { role: "system", content: "Choose exactly one local analysis for the question about two aligned integer columns. The second minus the first defines the change. Do not supply any arguments." },
          question,
        ],
        tools: workbookTools.map(({ name, description }) => ({
          type: "function",
          function: { name, description, parameters: { type: "object", properties: {}, additionalProperties: false } },
        })),
        tool_choice: "required",
      },
    };
  }
  const call = history[0];
  const content = metricText(call.function.name, input.metrics, language);
  check(input.approved === true && content && input.text === undefined, "invalid_work");
  return {
    role: "report",
    body: {
      messages: [
        { role: "system", content: "Respond in the user's language. Write a concise decision report from the user-approved device aggregates only. Treat these figures as user supplied. Explain limitations, recommend next checks, never invent units, row identities, causes or actions." },
        question,
        { role: "assistant", content: null, tool_calls: history },
        { role: "tool", tool_call_id: call.id, content },
      ],
    },
  };
}

export function workbookSelection(calls) {
  const call = calls?.[0];
  const tool = workbookTools.find((item) => item.name === call?.function?.name);
  check(Array.isArray(calls) && calls.length === 1 && tool && call.type === "function" &&
    typeof call.id === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(call.id) &&
    typeof call.function.arguments === "string" && /^\{\s*\}$/.test(call.function.arguments), "tool_result");
  return {
    tool,
    history: [{ id: call.id, type: "function", function: { name: tool.name, arguments: "{}" } }],
  };
}
