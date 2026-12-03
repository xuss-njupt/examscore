import { randomBytes, scrypt as deriveKey, timingSafeEqual } from "node:crypto";
import { Buffer } from "node:buffer";
import { Agent, request } from "node:https";
import { isIP } from "node:net";
import { promisify } from "node:util";
import { hashRosterPassword, rosterHashPattern } from "../roster-password.mjs";

const scrypt = promisify(deriveKey);
const hashOptions = { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 };
const dummyHash = "0".repeat(32) + "$" + "0".repeat(64);
const statusByCode = { invalid: 400, auth: 401, forbidden: 403, missing: 404, conflict: 409, rate: 429, setup: 400 };
const databaseUnavailable = "成绩服务暂不可用，请稍后重试。";
export const tokenPattern = /^[a-f0-9]{64}$/;

export class ApiError extends Error {
  constructor(code, message, status = statusByCode[code] || 502) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

const invalid = (message) => new ApiError("invalid", message);

function text(value, label, limit, required = true) {
  const input = typeof value === "string" ? value.trim() : "";
  if ((required && !input) || input.length > limit || input.includes("\0")) {
    throw invalid(label + "须填写有效内容，最多 " + limit + " 个字符。");
  }
  return input;
}

function id(value, teacher = false) {
  const input = String(value ?? "").trim().toUpperCase();
  if (teacher && !/^20[0-9]{6}$/.test(input)) throw invalid("请核对工号。");
  if (!teacher && !/^[A-Z0-9][A-Z0-9_-]{0,31}$/.test(input)) throw invalid("学号须为 1 至 32 位字母、数字、连字符或下划线，并以字母或数字开头。");
  return input;
}

function uuid(value) {
  if (typeof value !== "string" || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value)) {
    throw invalid("班级或考试编号有误。");
  }
  return value;
}

function password(value, creating) {
  if (typeof value !== "string" || value.length > 128 || value.length < (creating ? 6 : 1) || (creating && !value.trim()) || value.includes("\0")) {
    throw invalid(creating ? "密码长度须为 6 至 128 个字符。" : "请输入密码。");
  }
  return value;
}

function flag(value) {
  if (typeof value !== "boolean") throw invalid("操作状态有误。");
  return value;
}

function number(value, label, min = 0) {
  const input = String(value ?? "").trim();
  const numeric = Number(input);
  if (!/^(?:[0-9]+(?:\.[0-9]{1,2})?|\.[0-9]{1,2})$/.test(input) || numeric < min || numeric > 10000) {
    throw invalid(label + "须在 " + min + " 至 10000 之间，最多保留两位小数。");
  }
  return numeric;
}

function date(value) {
  if (!value) return null;
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value < "1900-01-01") throw invalid("考试日期有误。");
  const parsed = new Date(value);
  if (!Number.isFinite(+parsed) || parsed.toISOString().slice(0, 10) !== value) throw invalid("考试日期有误。");
  return value;
}

async function hashPassword(value) {
  const salt = randomBytes(16);
  const result = await scrypt(value, salt, 32, hashOptions);
  return salt.toString("hex") + "$" + result.toString("hex");
}

async function matchesPassword(value, stored) {
  if (rosterHashPattern.test(stored || "")) {
    const salt = Buffer.from(stored.split("$")[1], "hex");
    const calculated = await hashRosterPassword(value, salt);
    return timingSafeEqual(Buffer.from(calculated), Buffer.from(stored));
  }
  const [salt, expected] = (stored || dummyHash).split("$");
  const result = await scrypt(value, Buffer.from(salt, "hex"), 32, hashOptions);
  return timingSafeEqual(result, Buffer.from(expected, "hex")) && Boolean(stored);
}

function dataRows(value, normalize) {
  if (!Array.isArray(value) || !value.length || value.length > 500) throw invalid("每次可导入 1 至 500 行。");
  const ids = new Set();
  return value.map((row, index) => {
    const line = Number.isSafeInteger(row?.line) && row.line > 0 ? row.line : index + 1;
    try {
      if (!row || typeof row !== "object" || Array.isArray(row)) throw invalid("数据格式不正确。");
      const student = id(row.id);
      if (ids.has(student)) throw invalid("学号重复。");
      ids.add(student);
      return { id: student, line, ...normalize(row) };
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      throw invalid("第 " + line + " 行：" + error.message);
    }
  });
}

async function hashRows(rows) {
  const output = [];
  // Keep individual logins responsive while a large roster is hashing.
  for (let first = 0; first < rows.length; first += 4) {
    const batch = rows.slice(first, first + 4);
    output.push(...await Promise.all(batch.map(async ({ password, ...row }) => ({
      ...row,
      hash: password ? await hashPassword(password) : null,
    }))));
  }
  return output;
}

export function database({ url, key, upstreamIp }) {
  const endpoint = new URL("/functions/v1/examscore-api", url);
  const ipFamily = isIP(upstreamIp);
  const agent = new Agent({ keepAlive: true, maxSockets: 10 });

  return async function rpc(action, session = null, input = {}) {
    const body = JSON.stringify({ action, session, input });
    const payload = await new Promise((resolve, reject) => {
      const options = {
        method: "POST",
        agent,
        headers: {
          "Content-Type": "application/json",
          "Content-Length": Buffer.byteLength(body),
          "X-Examscore-Gateway": key,
        },
        signal: AbortSignal.timeout(20_000),
      };
      if (ipFamily) {
        options.lookup = (_host, lookupOptions, callback) => {
          if (lookupOptions.all) callback(null, [{ address: upstreamIp, family: ipFamily }]);
          else callback(null, upstreamIp, ipFamily);
        };
      }
      const upstream = request(endpoint, options, async (response) => {
        try {
          const chunks = [];
          for await (const chunk of response) chunks.push(chunk);
          const status = response.statusCode;
          if (status < 200 || status >= 300) {
            throw Object.assign(new Error("Supabase HTTP response"), { code: "HTTP_" + status });
          }
          resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
        } catch (error) {
          reject(error);
        }
      });
      upstream.on("error", reject);
      upstream.end(body);
    }).catch((error) => {
      console.error("Supabase connection failed:", error.code || error.name);
      throw new ApiError("unavailable", databaseUnavailable);
    });

    if (!payload || typeof payload !== "object") throw new ApiError("unavailable", databaseUnavailable);
    if (payload.error) {
      const visible = Object.hasOwn(statusByCode, payload.error);
      throw new ApiError(visible ? payload.error : "unavailable", visible ? payload.message : databaseUnavailable);
    }
    return payload;
  };
}

const classInfo = (input) => ({
  title: text(input.title, "班级名称", 80),
  course: text(input.course, "课程", 80, false),
});

export function actions(rpc, { hashedRosterPasswords = false } = {}) {
  let activeImports = 0;
  const routes = {
    classes: (_, token) => rpc("classes", token),
    results: (_, token) => rpc("results", token),
    "class-detail": (input, token) => rpc("class-detail", token, { class_id: uuid(input.class_id) }),
    "create-class": (input, token) => rpc("create-class", token, classInfo(input)),
    "update-class": (input, token) => rpc("update-class", token, { ...classInfo(input), class_id: uuid(input.class_id) }),
    "archive-class": (input, token) => rpc("archive-class", token, { class_id: uuid(input.class_id), archived: flag(input.archived) }),
    "remove-member": (input, token) => rpc("remove-member", token, { class_id: uuid(input.class_id), id: id(input.id) }),
    "reset-student-password": async (input, token) => {
      const classId = uuid(input.class_id);
      const studentId = id(input.id);
      if (typeof input.password !== "string") throw invalid("请填写临时密码，或留空后确认重置。");
      if (input.password) await rpc("class-detail", token, { class_id: classId });
      const hash = input.password === "" ? null : await hashPassword(password(input.password, true));
      return rpc("reset-student-password", token, { class_id: classId, id: studentId, hash });
    },
    "save-assessment": (input, token) => rpc("save-assessment", token, {
      class_id: uuid(input.class_id),
      assessment_id: input.assessment_id ? uuid(input.assessment_id) : null,
      title: text(input.title, "考试名称", 80),
      held_on: date(input.held_on),
      maximum: number(input.maximum, "满分", .01),
    }),
    "publish-assessment": (input, token) => rpc("publish-assessment", token, {
      class_id: uuid(input.class_id),
      assessment_id: uuid(input.assessment_id),
      published: flag(input.published),
    }),
    "save-scores": (input, token) => rpc("save-scores", token, {
      class_id: uuid(input.class_id),
      assessment_id: uuid(input.assessment_id),
      rows: dataRows(input.rows, (row) => ({
        score: (input.allow_blank === true && String(row.score ?? "").trim() === "") ? null : number(row.score, "分数"),
      })),
    }),
    "import-members": async (input, token) => {
      const classId = uuid(input.class_id);
      const rows = dataRows(input.rows, (row) => {
        const name = text(row.name, "姓名", 60);
        if (!hashedRosterPasswords) return { name, password: row.password ? password(row.password, true) : null };
        if (row.password || (row.hash && !rosterHashPattern.test(row.hash))) throw invalid("请重新导入有效的密码数据。");
        return { name, hash: row.hash || null };
      });
      // Check ownership before spending CPU on a classroom of initial passwords.
      await rpc("class-detail", token, { class_id: classId });
      if (activeImports >= 2) throw new ApiError("rate", "正在处理其他名单，请稍后重试。");
      activeImports++;
      try {
        return await rpc("import-members", token, { class_id: classId, rows: hashedRosterPasswords ? rows : await hashRows(rows) });
      } finally {
        activeImports--;
      }
    },
  };

  return async function run(action, input, token) {
    if (action === "session") return { data: token ? await rpc("session", token) : { user: null } };
    if (action === "logout") {
      if (token) await rpc("logout", token);
      return { data: { ok: true }, cookie: "" };
    }

    if (["login", "register", "activate"].includes(action)) {
      const teacher = action === "register" || (action === "login" && input.role === "teacher");
      if (action === "login" && !["student", "teacher"].includes(input.role)) throw invalid("请选择账户类型。");
      const account = { id: id(input.id, teacher), role: teacher ? "teacher" : "student" };
      const entered = password(input.password, action !== "login");
      const session = randomBytes(32).toString("hex");
      let data;
      if (action === "login") {
        const probe = await rpc("login-probe", null, account);
        if (!await matchesPassword(entered, probe.hash)) {
          if (probe.needs_setup) throw new ApiError("setup", "请先使用班级名单中的姓名设置密码。");
          throw new ApiError("auth", "账户或密码不正确。");
        }
        data = await rpc("login-issue", session, { ...account, verified_hash: probe.hash });
      } else {
        if (!teacher) account.name = text(input.name, "姓名", 60);
        account.hash = await hashPassword(entered);
        data = await rpc(action, session, account);
      }
      return { data, cookie: session };
    }

    if (!Object.hasOwn(routes, action)) throw new ApiError("missing", "操作不存在。");
    if (!token) throw new ApiError("auth", "请重新登录。");
    return { data: await routes[action](input, token) };
  };
}
