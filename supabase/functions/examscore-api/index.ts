const url = Deno.env.get("SUPABASE_URL");
const secretKeys = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") || "{}");
const apiKey = secretKeys.default || Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");

function json(payload: unknown, status: number) {
  return Response.json(payload, { status, headers: { "Cache-Control": "no-store" } });
}

Deno.serve(async (request) => {
  if (request.method !== "POST") return json({ error: "missing" }, 405);
  if (!url || !apiKey) return json({ error: "unavailable" }, 503);
  const gateway = request.headers.get("X-Examscore-Gateway");
  if (!gateway || !/^[a-f0-9]{64}$/.test(gateway)) return json({ error: "unauthorized" }, 403);
  try {
    const text = await request.text();
    if (new TextEncoder().encode(text).length > 300_000) return json({ error: "invalid" }, 413);
    const { action, session, input } = JSON.parse(text);
    if (typeof action !== "string" || !input || typeof input !== "object") return json({ error: "invalid" }, 400);

    const headers: Record<string, string> = { apikey: apiKey, "Content-Type": "application/json" };
    if (apiKey.startsWith("eyJ")) headers.Authorization = "Bearer " + apiKey;
    const result = await fetch(url + "/rest/v1/rpc/examscore_api", {
      method: "POST",
      headers,
      body: JSON.stringify({ p_gateway: gateway, p_action: action, p_session: session ?? null, p_input: input }),
    });
    const resultData = await result.json();
    if (result.ok) return json(resultData, 200);
    if (resultData.code === "P0001") return json({ error: resultData.details, message: resultData.message }, 200);
    console.error("Examscore database request failed", result.status, resultData.code);
    return json({ error: "unavailable" }, 502);
  } catch (error) {
    console.error("Examscore database request unavailable", error instanceof Error ? error.name : "Error");
    return json({ error: "unavailable" }, 502);
  }
});
