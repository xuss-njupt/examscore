import assert from "node:assert/strict";
import { randomBytes, randomInt } from "node:crypto";
import { hashRosterPassword } from "../roster-password.mjs";
import { edgeApi, pagesUrl } from "../site-config.mjs";

const origin = new URL(pagesUrl).origin;
const tag = "WEBTEST" + randomBytes(6).toString("hex").toUpperCase();
const teacherId = String(randomInt(20_000_000, 20_500_000));
const otherTeacherId = String(randomInt(20_500_000, 21_000_000));
const firstId = tag + "A";
const secondId = tag + "B";
const password = randomBytes(12).toString("hex");
const temporary = randomBytes(12).toString("hex");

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
const otherTeacher = client();
const initial = client();
const pending = client();
const anotherSession = client();
console.log(JSON.stringify({ tag, teachers: [teacherId, otherTeacherId], students: [firstId, secondId] }));
const health = await fetch(edgeApi + "/health", { signal: AbortSignal.timeout(25_000) });
assert.equal(health.status, 200);
assert.equal((await health.json()).ok, true);
await client()("session", {}, 403, "https://example.invalid");
await client()("results", {}, 401);
await client()("register", { id: "INVALID", password }, 400);

await teacher("register", { id: teacherId, password });
await otherTeacher("register", { id: otherTeacherId, password });
await client()("register", { id: teacherId, password }, 409);
assert.equal((await teacher("session")).user.id, teacherId);
assert.equal((await otherTeacher("session")).user.id, otherTeacherId);
await teacher("logout");
await teacher("classes", {}, 401);
await teacher("login", { role: "teacher", id: teacherId, password });

const classId = (await teacher("create-class", { title: tag, course: "公网验收" })).id;
const otherClassId = (await otherTeacher("create-class", { title: tag + " 乙班", course: "公网验收" })).id;
await teacher("import-members", { class_id: classId, rows: [
  { id: firstId, name: "验收学生甲", hash: await hashRosterPassword(password) },
  { id: secondId, name: "验收学生乙" },
] });
await initial("login", { role: "student", id: firstId, password });
await pending("activate", { id: secondId, name: "错误姓名", password }, 400);
await pending("activate", { id: secondId, name: "验收学生乙", password });
await anotherSession("login", { role: "student", id: secondId, password });
await pending("class-detail", { class_id: classId }, 403);
await client()("activate", { id: secondId, name: "验收学生乙", password }, 400);

const reset = { class_id: classId, id: secondId, password: temporary };
await pending("reset-student-password", { ...reset, password: "" }, 403);
await otherTeacher("reset-student-password", reset, 404);
await otherTeacher("reset-student-password", { ...reset, class_id: otherClassId }, 404);

const examId = (await teacher("save-assessment", { class_id: classId, title: "验收考试", maximum: 100 })).id;
await teacher("save-scores", { class_id: classId, assessment_id: examId, rows: [
  { id: firstId, score: 87.5 },
  { id: secondId, score: 94 },
] });
assert.deepEqual((await initial("results")).results, []);
await teacher("publish-assessment", { class_id: classId, assessment_id: examId, published: true });
assert.deepEqual((await initial("results")).results.map(result => result.score), [87.5]);
assert.deepEqual((await pending("results")).results.map(result => result.score), [94]);

await teacher("reset-student-password", reset);
await pending("results", {}, 401);
await anotherSession("results", {}, 401);
await pending("login", { role: "student", id: secondId, password }, 401);
await pending("login", { role: "student", id: secondId, password: temporary });
await teacher("reset-student-password", { ...reset, password: "" });
await pending("results", {}, 401);
const needsSetup = await pending("login", { role: "student", id: secondId, password: temporary }, 400);
assert.equal(needsSetup.code, "setup");
await pending("activate", { id: secondId, name: "验收学生乙", password });
assert.deepEqual((await pending("results")).results.map(result => result.score), [94]);

await teacher("logout");
await otherTeacher("logout");
await initial("logout");
await pending("logout");
console.log("PASS multiple teacher registrations, student setup, isolated resets, session revocation, grades and CORS");
