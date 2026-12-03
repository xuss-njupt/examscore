import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { actions, ApiError, database, tokenPattern } from "./api.mjs";

const host = process.env.EXAMSCORE_HOST || "127.0.0.1";
const port = Number(process.env.EXAMSCORE_PORT || 8787);
const origin = new URL(process.env.EXAMSCORE_ORIGIN || "http://127.0.0.1:" + port);
const key = process.env.EXAMSCORE_GATEWAY_KEY;
const url = process.env.SUPABASE_URL;
const secure = origin.protocol === "https:";
const cookieName = secure ? "__Host-examscore" : "examscore";
const loopback = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

if (!url || new URL(url).protocol !== "https:" || !tokenPattern.test(key || "")) {
  throw new Error("Set SUPABASE_URL and EXAMSCORE_GATEWAY_KEY before starting.");
}
if (!secure && (origin.protocol !== "http:" || !loopback.has(origin.hostname) || !loopback.has(host))) {
  throw new Error("Use an HTTPS origin for access outside loopback.");
}

const rpc = database({ url, key, upstreamIp: process.env.EXAMSCORE_UPSTREAM_IP || "" });
const run = actions(rpc);
const dist = new URL("../dist/", import.meta.url);
const csp = "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'; img-src 'self' data:";
const loginRequests = new Map();
let loginWindow = 0;

function throttle(address) {
  const window = Math.floor(Date.now() / 600_000);
  if (loginWindow !== window) {
    loginWindow = window;
    loginRequests.clear();
  }
  const attempts = (loginRequests.get(address) || 0) + 1;
  loginRequests.set(address, attempts);
  if (attempts > 180) throw new ApiError("rate", "尝试次数过多，请稍后重试。");
}

function sessionToken(request) {
  const raw = request.headers.cookie?.split(";").map((item) => item.trim())
    .find((item) => item.startsWith(cookieName + "="))?.slice(cookieName.length + 1) || "";
  return tokenPattern.test(raw) ? raw : null;
}

function sessionCookie(token) {
  return cookieName + "=" + token + "; Path=/; HttpOnly; SameSite=Strict; Max-Age=" + (token ? 43200 : 0) + (secure ? "; Secure" : "");
}

function json(response, status, body) {
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(body));
}

async function readJson(request) {
  if (request.headers["content-type"]?.split(";")[0] !== "application/json") {
    throw new ApiError("invalid", "请求格式不正确。", 415);
  }
  const chunks = [];
  let length = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    length += chunk.length;
    if (length > 600_000) throw new ApiError("invalid", "文件过大，请分批导入。", 413);
    chunks.push(chunk);
  }
  try {
    const data = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (data && typeof data === "object" && !Array.isArray(data)) return data;
  } catch {
    // Return the same error for malformed JSON and non-object payloads.
  }
  throw new ApiError("invalid", "请求数据有误。");
}

async function staticFile(path, method, response) {
  if (!["GET", "HEAD"].includes(method)) throw new ApiError("missing", "页面不存在。");
  let filename;
  let contentType;
  if (path === "/") {
    filename = "index.html";
    contentType = "text/html; charset=utf-8";
  } else if (path === "/favicon.svg") {
    filename = "favicon.svg";
    contentType = "image/svg+xml";
  } else if (/^\/assets\/[a-zA-Z0-9_-]+\.(css|js)$/.test(path)) {
    filename = path.slice(1);
    contentType = path.endsWith(".css") ? "text/css; charset=utf-8" : "text/javascript; charset=utf-8";
    response.setHeader("Cache-Control", "public, max-age=31536000, immutable");
  } else {
    throw new ApiError("missing", "页面不存在。");
  }
  const body = await readFile(new URL(filename, dist)).catch((error) => {
    if (error.code === "ENOENT") throw new ApiError("missing", "页面不存在。");
    throw error;
  });
  response.writeHead(200, { "Content-Type": contentType, "Content-Length": body.length });
  response.end(method === "HEAD" ? undefined : body);
}

const server = createServer({ requestTimeout: 30_000 }, async (request, response) => {
  response.setHeader("Cache-Control", "no-store");
  response.setHeader("Content-Security-Policy", csp);
  response.setHeader("Referrer-Policy", "no-referrer");
  response.setHeader("X-Content-Type-Options", "nosniff");
  if (secure) response.setHeader("Strict-Transport-Security", "max-age=31536000");

  try {
    if (request.headers.host !== origin.host) throw new ApiError("forbidden", "访问地址不正确。");
    const path = new URL(request.url, origin).pathname;
    if (path === "/healthz" && request.method === "GET") {
      const probe = await rpc("session");
      if (probe.user !== null) throw new ApiError("unavailable", "数据库健康检查失败。");
      return json(response, 200, { ok: true });
    }
    if (!path.startsWith("/api/")) return await staticFile(path, request.method, response);
    if (request.method !== "POST" || request.headers.origin !== origin.origin) {
      throw new ApiError("forbidden", "请求来源不正确。");
    }
    const action = path.slice(5);
    if (["login", "register", "activate"].includes(action)) throttle(request.socket.remoteAddress);
    const input = await readJson(request);
    const result = await run(action, input, sessionToken(request));
    if (result.cookie !== undefined) response.setHeader("Set-Cookie", sessionCookie(result.cookie));
    json(response, 200, result.data);
  } catch (error) {
    response.setHeader("Cache-Control", "no-store");
    if (error instanceof ApiError) return json(response, error.status, { code: error.code, message: error.message });
    console.error("Examscore request failed:", error.code || error.name);
    json(response, 500, { code: "internal", message: "服务暂不可用，请稍后重试。" });
  }
});

server.listen(port, host, () => console.info("Examscore listening on " + host + ":" + port));
