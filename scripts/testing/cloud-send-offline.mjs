const real = globalThis.fetch;
const admin = process.env.FIXTURE_ADMIN_STAND_IN;
const model = process.env.FIXTURE_OPENROUTER_MODEL;
globalThis.fetch = async (url, init) => {
  const target = String(url);
  if (model && target === "https://openrouter.ai/api/v1/key" && (init?.method ?? "GET") === "GET") {
    return Response.json({ data: { is_free_tier: false, label: "fixture", usage: 0 } });
  }
  if (model && target === "https://openrouter.ai/api/v1/models/user" && (init?.method ?? "GET") === "GET") {
    return Response.json({ data: [{ id: model, name: "Fixture chat" }] });
  }
  if (admin && target.startsWith("https://cloud.example.test/")) return real(admin + target.slice("https://cloud.example.test".length), init);
  if (target.startsWith("http://127.0.0.1:")) return real(url, init);
  return new Response("offline fixture", { status: 503 });
};
