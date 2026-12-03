import { actions, ApiError, tokenPattern } from "./server/api.mjs";
import { pagesUrl } from "./site-config.mjs";

const pagesOrigin = new URL(pagesUrl).origin;
const backend = Deno.env.get("SUPABASE_URL");
const keys = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") || "{}");
const serviceKey = keys.default || Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
const authActions = new Set(["login", "register", "activate"]);
const messages = { auth: 401, invalid: 400, forbidden: 403, missing: 404, conflict: 409, rate: 429, setup: 400 };
const loginAttempts = new Map<string, number>();
let loginWindow = 0;

function throttle(ip: string) {
  const window = Math.floor(Date.now() / 600_000);
  if (window !== loginWindow) {
    loginWindow = window;
    loginAttempts.clear();
  }
  const attempts = (loginAttempts.get(ip) || 0) + 1;
  loginAttempts.set(ip, attempts);
  if (attempts > 180) throw new ApiError("rate", "尝试次数过多，请稍后重试。");
}

async function rpc(action: string, session: string | null = null, input: Record<string, unknown> = {}) {
  const headers = new Headers({ apikey: serviceKey, "Content-Type": "application/json" });
  if (serviceKey.startsWith("eyJ")) headers.set("Authorization", "Bearer " + serviceKey);
  const response = await fetch(backend + "/rest/v1/rpc/examscore_web_api", {
    method: "POST",
    headers,
    body: JSON.stringify({ p_action: action, p_session: session, p_input: input }),
    signal: AbortSignal.timeout(20_000),
  });
  const result = await response.json();
  const code = response.ok ? result?.error : (result?.code === "P0001" ? result.details : "unavailable");
  if (code) {
    const valid = Object.hasOwn(messages, code);
    if (!valid) console.error("Examscore database API status", response.status, result?.code || "unavailable");
    throw new ApiError(valid ? code : "unavailable", valid ? result.message : "成绩服务暂不可用。");
  }
  if (!result || typeof result !== "object") throw new ApiError("unavailable", "成绩服务暂不可用。");
  return result;
}

async function readInput(request: Request) {
  if (request.headers.get("content-type")?.split(";")[0] !== "application/json" || !request.body) {
    throw new ApiError("invalid", "请求格式不正确。", 415);
  }
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let length = 0;
  let body = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    length += value.byteLength;
    if (length > 600_000) {
      await reader.cancel();
      throw new ApiError("invalid", "文件过大，请分批导入。", 413);
    }
    body += decoder.decode(value, { stream: true });
  }
  try {
    const value = JSON.parse(body + decoder.decode());
    if (value && typeof value === "object" && !Array.isArray(value)) return value;
  } catch {
    // Return the same message for invalid JSON and non-object bodies.
  }
  throw new ApiError("invalid", "请求数据有误。");
}

const run = actions(rpc, { hashedRosterPasswords: true });

Deno.serve(async (request: Request) => {
  const action = new URL(request.url).pathname.split("/").at(-1) || "";
  const origin = request.headers.get("origin") || "";
  const fromPages = origin === pagesOrigin;
  const headers = new Headers({ "Cache-Control": "no-store", Vary: "Origin", "X-Content-Type-Options": "nosniff" });
  if (fromPages) {
    headers.set("Access-Control-Allow-Origin", origin);
    headers.set("Access-Control-Allow-Methods", "POST, OPTIONS");
    headers.set("Access-Control-Allow-Headers", "Content-Type, X-Examscore-Session");
    headers.set("Access-Control-Max-Age", "600");
  }
  const json = (body: unknown, status = 200) => Response.json(body, { status, headers });

  try {
    if (!backend || !serviceKey) throw new ApiError("unavailable", "成绩服务暂不可用。", 503);
    if (request.method === "GET" && action === "health") {
      await rpc("session");
      return json({ ok: true });
    }
    if (request.method === "OPTIONS" && (fromPages)) {
      return new Response(null, { status: 204, headers });
    }
    if (request.method !== "POST" || !fromPages) {
      throw new ApiError("forbidden", "请求来源不正确。");
    }

    const input = await readInput(request);
    if (authActions.has(action)) throttle(request.headers.get("cf-connecting-ip") || "gateway");
    const raw = request.headers.get("x-examscore-session") || "";
    const result = await run(action, input, tokenPattern.test(raw) ? raw : null);
    return json(result.cookie ? { ...result.data, token: result.cookie } : result.data);
  } catch (error) {
    if (error instanceof ApiError) return json({ code: error.code, message: error.message }, error.status);
    console.error("Examscore public API failure", error instanceof Error ? error.name : "Error");
    return json({ code: "internal", message: "服务暂不可用，请稍后重试。" }, 500);
  }
});
