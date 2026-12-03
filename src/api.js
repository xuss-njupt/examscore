export async function api(action, data = {}) {
  let response;
  try {
    response = await fetch("/api/" + action, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
    });
  } catch {
    throw new Error("网络连接失败，请重试。");
  }

  const body = await response.json().catch(() => null);
  if (!response.ok || !body) {
    const error = new Error(body?.message || "服务暂不可用，请稍后重试。");
    error.code = body?.code;
    error.status = response.status;
    throw error;
  }
  return body;
}
