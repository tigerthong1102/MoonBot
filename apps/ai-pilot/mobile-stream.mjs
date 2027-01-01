import { bareAnswer } from "./mobile-short-answer.mjs";

export async function consumeMobileStream(response, stream, rememberGeneration, {parse = JSON.parse, observe, onFinalUsage} = {}) {
  if (!response.headers.get("content-type")?.startsWith("text/event-stream")) throw new Error("stream_expected");
  let buffer = "", id, answer = "", finish, usage, done = false, bytes = 0;
  let delivered = 0, answerBytes = 0, endsHigh = false;
  const reader = response.body.pipeThrough(new TextDecoderStream("utf-8", { fatal: true })).getReader();
  try {
    while (!done) {
      const part = await reader.read();
      if (part.done) throw new Error("incomplete_stream");
      bytes += Buffer.byteLength(part.value);
      if (bytes > 2 * 1024 * 1024) throw new Error("stream_too_large");
      buffer += part.value;
      let separator;
      while ((separator = /\r?\n\r?\n/.exec(buffer))) {
        const frame = buffer.slice(0, separator.index);
        buffer = buffer.slice(separator.index + separator[0].length);
        const data = frame.split(/\r?\n/).filter(line => line.startsWith("data:"))
          .map(line => line.slice(5).trimStart()).join("\n");
        if (!data) continue;
        if (data === "[DONE]") {
          if (!id || !finish) throw new Error("missing_completion");
          done = true;
          break;
        }
        const event = parse(data);
        const valid = typeof event?.id === "string" && event.id.length > 0 && event.id.length <= 256 && (!id || event.id === id);
        if (!valid || !id || event.usage) observe?.(event,valid);
        if (!valid || event.error) throw new Error("invalid_generation");
        if (!id) {
          id = event.id;
          rememberGeneration?.(id);
        }
        const choice = event.choices?.[0];
        const delta = choice?.delta?.content;
        let visible;
        if (delta) {
          if (finish || typeof delta !== "string") throw new Error("invalid_delta");
          answerBytes += Buffer.byteLength(delta);
          // UTF-8 encodes a split surrogate pair as four bytes instead of two three-byte replacements.
          if (endsHigh && /^[\udc00-\udfff]/.test(delta)) answerBytes -= 2;
          if (answerBytes > 128 * 1024) throw new Error("response_too_large");
          endsHigh = /[\ud800-\udbff]$/.test(delta);
          answer += delta;
          visible = bareAnswer(answer, stream.shortAnswer);
        }
        if (choice?.finish_reason) {
          if (!["stop", "length"].includes(choice.finish_reason)) throw new Error("unsupported_finish");
          finish = choice.finish_reason;
        }
        if (event.usage) {
          usage = event.usage;
          // The final usage frame can be the last bytes received before a disconnect.
          // Only report it after validating its generation and finish reason.
          if (finish) onFinalUsage?.(usage);
        }
        if (visible !== undefined) {
          // Each downstream JSON frame must decode on its own, including in Swift.
          const end = visible.length - Number(endsHigh);
          if (end > delivered) {
            const unchanged = end === answer.length && delivered + delta.length === end;
            await stream.delta((unchanged ? delta : visible.slice(delivered, end)).toWellFormed());
            delivered = end;
          }
        }
      }
    }
    answer = answer.toWellFormed();
    if (finish === "stop") answer = bareAnswer(answer, stream.shortAnswer);
    if (answer.length > delivered) await stream.delta(answer.slice(delivered));
    return { id, choices: [{ message: { role: "assistant", content: answer }, finish_reason: finish }], usage };
  } finally {
    await reader.cancel().catch(() => {});
  }
}
