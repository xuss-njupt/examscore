import assert from "node:assert/strict";
import { createHash, randomBytes, randomInt } from "node:crypto";
import { database } from "../server/api.mjs";
import { hashRosterPassword } from "../roster-password.mjs";
import { edgeApi, pagesUrl } from "../site-config.mjs";

const origin = new URL(pagesUrl).origin;
const tag = "WEBTEST" + randomBytes(6).toString("hex").toUpperCase();
const teacherId = String(randomInt(20_000_000, 21_000_000));
const firstId = tag + "A";
const secondId = tag + "B";
const password = randomBytes(12).toString("hex");
const invite = randomBytes(12).toString("hex");
const inviteDigest = createHash("sha256").update(invite).digest("hex");
const gateway = database({
  url: process.env.SUPABASE_URL,
  key: process.env.EXAMSCORE_GATEWAY_KEY,
  upstreamIp: process.env.EXAMSCORE_UPSTREAM_IP || "",
});

function client() {
  let token;
  return async (action, input = {}, status = 200, requestOrigin = origin) => {
    const headers = { Origin: requestOrigin, "Content-Type": "application/json" };
    if (token) headers["X-Examscore-Session"] = token;
    const response = await fetch(edgeApi + "/" + action, {
      method: "POST", headers, body: JSON.stringify(input), signal: AbortSignal.timeout(25_000),
    });
    const body = await response.json();
    assert.equal(response.status, status, action + " returned " + response.status + " (" + (body.code || body.message || "no error code") + ")");
    if (requestOrigin === origin) assert.equal(response.headers.get("access-control-allow-origin"), origin, action);
    if (body.token) {
      assert.match(body.token, /^[a-f0-9]{64}$/);
      token = body.token;
    }
    return body;
  };
}

const teacher = client();
const initial = client();
const pending = client();
console.log(JSON.stringify({ tag, teacherId, students: [firstId, secondId], inviteDigest }));
const health = await fetch(edgeApi + "/health", { signal: AbortSignal.timeout(25_000) });
assert.equal(health.status, 200);
assert.equal((await health.json()).ok, true);
await client()("session", {}, 403, "https://example.invalid");
await client()("results", {}, 401);

await gateway("issue-teacher-invite", null, { id: teacherId, digest: inviteDigest });
await teacher("register", { id: teacherId, password, code: "0".repeat(24) }, 403);
await teacher("register", { id: teacherId, password, code: invite });
assert.equal((await teacher("session")).user.id, teacherId);
await teacher("logout");
await teacher("classes", {}, 401);
await teacher("login", { role: "teacher", id: teacherId, password });

const classId = (await teacher("create-class", { title: tag, course: "公网验收" })).id;
await teacher("import-members", { class_id: classId, rows: [
  { id: firstId, name: "验收学生甲", hash: await hashRosterPassword(password) },
  { id: secondId, name: "验收学生乙" },
] });
await initial("login", { role: "student", id: firstId, password });
await pending("activate", { id: secondId, name: "验收学生乙", password, code: "0".repeat(24) }, 400);
const { code } = await teacher("issue-activation", { class_id: classId, id: secondId });
await pending("activate", { id: secondId, name: "验收学生乙", password, code });
await pending("class-detail", { class_id: classId }, 403);
await client()("activate", { id: secondId, name: "验收学生乙", password, code }, 400);

const examId = (await teacher("save-assessment", { class_id: classId, title: "验收考试", maximum: 100 })).id;
await teacher("save-scores", { class_id: classId, assessment_id: examId, rows: [
  { id: firstId, score: 87.5 },
  { id: secondId, score: 94 },
] });
assert.deepEqual((await initial("results")).results, []);
await teacher("publish-assessment", { class_id: classId, assessment_id: examId, published: true });
assert.deepEqual((await initial("results")).results.map(result => result.score), [87.5]);
assert.deepEqual((await pending("results")).results.map(result => result.score), [94]);
await teacher("logout");
await initial("logout");
await pending("logout");
await pending("results", {}, 401);
console.log("PASS public registration, login, activation, import, publication, grade isolation and CORS");
