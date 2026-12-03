import { edgeApi } from "../site-config.mjs";
import { hashRosterPassword } from "../roster-password.mjs";

export const publicPortal = import.meta.env.VITE_EXAMSCORE_PUBLIC_PORTAL === "1";
const backend = publicPortal ? edgeApi : "/api";
const sessionKey = "examscore.public.session";

async function protectRoster(data) {
  const rows = await Promise.all(data.rows.map(async ({ password, ...row }) => {
    if (!password) return row;
    if (typeof password !== "string" || password.length < 6 || password.length > 128 || !password.trim() || password.includes("\0")) {
      throw new Error("初始密码须为 6 至 128 个字符。");
    }
    return { ...row, hash: await hashRosterPassword(password) };
  }));
  return { ...data, rows };
}

export async function api(action, data = {}) {
  if (publicPortal && action === "import-members" && Array.isArray(data.rows)) {
    data = await protectRoster(data);
  }

  let response;
  try {
    const headers = { "Content-Type": "application/json" };
    if (publicPortal) {
      const token = sessionStorage.getItem(sessionKey);
      if (token) headers["X-Examscore-Session"] = token;
    }
    response = await fetch(backend + "/" + action, {
      method: "POST",
      headers,
      body: JSON.stringify(data),
      credentials: publicPortal ? "omit" : "same-origin",
    });
  } catch {
    throw new Error("网络连接失败，请重试。");
  }

  const body = await response.json().catch(() => null);
  if (publicPortal && (action === "logout" || response.status === 401 || (action === "session" && response.ok && !body?.user))) {
    sessionStorage.removeItem(sessionKey);
  }
  if (!response.ok || !body) {
    const error = new Error(body?.message || "服务暂不可用，请稍后重试。");
    error.code = body?.code;
    error.status = response.status;
    throw error;
  }
  if (publicPortal && /^[a-f0-9]{64}$/.test(body.token || "")) sessionStorage.setItem(sessionKey, body.token);
  return body;
}
