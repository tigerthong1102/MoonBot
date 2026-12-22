const google = "https://generativelanguage.googleapis.com/v1beta";
const xai = "https://api.x.ai/v1/batches";
const pending = { state: "pending" };

export function geminiBatch(model, maxOutput, request, validId, check) {
  return {
    async submit(items) {
      const requests = items.map(({ id, text }) => ({
        request: { contents: [{ role: "user", parts: [{ text }] }], generationConfig: { maxOutputTokens: maxOutput } },
        metadata: { key: id },
      }));
      const batch = await request(google + "/models/" + model + ":batchGenerateContent", {
        batch: { display_name: "StartupBot", input_config: { requests: { requests } } },
      });
      check(typeof batch.name === "string" && batch.name.startsWith("batches/"));
      const id = batch.name.slice(8);
      check(validId(id));
      return id;
    },
    async read(id) {
      const job = await request(google + "/batches/" + id);
      check(job.name === "batches/" + id);
      if (job.error || /_(FAILED|CANCELLED|EXPIRED)$/.test(job.metadata?.state)) return { state: "failed" };
      if (!job.done) return pending;
      const results = (job.response?.output ?? job.response)?.inlinedResponses?.inlinedResponses;
      check(Array.isArray(results));
      return results.map(item => {
        const response = item.response;
        const answer = response?.candidates?.[0];
        const parts = answer?.content?.parts?.filter(p => !p.thought);
        const ok = !item.error && answer?.finishReason === "STOP" && parts?.every(p => typeof p.text === "string");
        return { id: item.metadata?.key, model: response?.modelVersion ?? model,
          text: ok ? parts.map(p => p.text).join("") : undefined };
      });
    },
  };
}

export function grokBatch(model, maxOutput, request, validId, check) {
  return {
    async submit(items) {
      const { batch_id } = await request(xai, { name: "StartupBot" });
      check(validId(batch_id));
      const batch_requests = items.map(({ id, text }) => ({
        batch_request_id: id,
        batch_request: { chat_get_completion: {
          model, messages: [{ role: "user", content: text }], max_completion_tokens: maxOutput,
        } },
      }));
      await request(xai + "/" + batch_id + "/requests", { batch_requests }, "empty");
      return batch_id;
    },
    async read(id) {
      const info = await request(xai + "/" + id);
      check(info.batch_id === id && Number.isSafeInteger(info.state?.num_pending));
      if (info.cancel_time || info.cancel_by_xai_message) return { state: "cancelled" };
      if (info.state.num_pending || info.state.num_requests === 0) return pending;
      const rows = [];
      let token;
      do {
        const params = new URLSearchParams({ limit: "100" });
        if (token) params.set("pagination_token", token);
        const page = await request(xai + "/" + id + "/results?" + params);
        check(Array.isArray(page.results));
        for (const item of page.results) {
          const result = item.batch_result;
          const reply = result?.response?.chat_get_completion;
          const answer = reply?.choices?.[0];
          rows.push({ id: item.batch_request_id, model: reply?.model,
            text: !result?.error && answer?.finish_reason === "stop" ? answer.message?.content : undefined });
        }
        token = page.pagination_token;
        check(rows.length <= 8 && (!token || page.results.length > 0));
      } while (token);
      return rows;
    },
  };
}
