import assert from "node:assert/strict";
import { randomBytes, randomInt } from "node:crypto";

const origin = new URL(process.argv[2] || "http://127.0.0.1:8787").origin;
const tag = "SMK" + randomBytes(7).toString("hex").toUpperCase();
const teacherA = String(randomInt(20_000_000, 20_800_000));
const teacherB = String(randomInt(20_800_000, 21_000_000));
const sharedId = tag + "A";
const unsetId = tag + "B";
const extraId = tag + "0";
const secret = randomBytes(12).toString("hex");
const changed = randomBytes(12).toString("hex");

function client() {
  let cookie = "";
  return async (name, input = {}, expected = 200) => {
    const response = await fetch(origin + "/api/" + name, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: origin, Cookie: cookie },
      body: JSON.stringify(input),
      signal: AbortSignal.timeout(30_000),
    });
    const payload = await response.json();
    assert.equal(response.status, expected, name + " " + JSON.stringify(payload));
    const newCookie = response.headers.get("set-cookie");
    if (newCookie) {
      assert.match(newCookie, /HttpOnly/i);
      assert.match(newCookie, /SameSite=Strict/i);
      cookie = newCookie.split(";")[0];
    }
    return payload;
  };
}

const a = client();
const b = client();
const shared = client();
const unset = client();

console.log(JSON.stringify({ tag, teachers: [teacherA, teacherB], students: [sharedId, unsetId, extraId] }));
assert.equal((await fetch(origin + "/healthz")).status, 200);
await a("register", { id: "19880000", password: secret }, 400);
await a("results", {}, 401);
await a("register", { id: teacherA, password: secret });
await b("register", { id: teacherB, password: secret });
assert.equal((await a("session")).user.id, teacherA);
await a("logout");
assert.equal((await a("session")).user, null);
await a("login", { role: "teacher", id: teacherA, password: secret });

const classA = (await a("create-class", { title: tag + " 甲班", course: "验收课程" })).id;
const classB = (await b("create-class", { title: tag + " 乙班", course: "验收课程" })).id;
await a("class-detail", { class_id: classB }, 404);
await a("results", {}, 403);
assert.deepEqual((await a("classes")).classes.map((item) => item.id), [classA]);
await a("import-members", { class_id: classA, rows: [
  { id: sharedId, name: "测试同学甲", password: secret },
  { id: unsetId, name: "测试同学乙" },
] });
assert.equal((await b("import-members", { class_id: classB, rows: [
  { id: sharedId, name: "测试同学甲", password: changed },
  { id: unsetId, name: "测试同学乙", password: changed },
] })).kept_passwords, 2);
assert.equal((await shared("login", { role: "student", id: sharedId, password: changed }, 401)).code, "auth");
await shared("login", { role: "student", id: sharedId, password: secret });
await shared("activate", { id: sharedId, name: "测试同学甲", password: changed }, 400);
assert.equal((await unset("login", { role: "student", id: unsetId, password: changed }, 400)).code, "setup");
await unset("activate", { id: unsetId, name: "错误姓名", password: secret }, 400);
await unset("activate", { id: unsetId, name: "测试同学乙", password: secret });
await unset("activate", { id: unsetId, name: "测试同学乙", password: changed }, 400);
await shared("class-detail", { class_id: classA }, 403);
await a("import-members", { class_id: classA, rows: [
  { id: extraId, name: "将回滚" },
  { id: unsetId, name: "错误姓名" },
] }, 400);
assert.equal((await a("class-detail", { class_id: classA })).students.length, 2);

const first = (await a("save-assessment", { class_id: classA, title: "测试考试甲", held_on: "2026-12-03", maximum: "100" })).id;
const second = (await b("save-assessment", { class_id: classB, title: "测试考试乙", maximum: 120 })).id;
await b("publish-assessment", { class_id: classB, assessment_id: first, published: true }, 404);
await a("save-scores", { class_id: classA, assessment_id: first, rows: [
  { id: sharedId, score: 95 },
  { id: unsetId, score: 101 },
] }, 400);
assert.deepEqual((await a("class-detail", { class_id: classA })).assessments[0].scores, {});
await a("save-scores", { class_id: classA, assessment_id: first, rows: [
  { id: sharedId, score: 94.5 },
  { id: unsetId, score: 0 },
] });
await b("save-scores", { class_id: classB, assessment_id: second, rows: [{ id: sharedId, score: 106 }] });
assert.deepEqual((await shared("results")).results, []);
await a("publish-assessment", { class_id: classA, assessment_id: first, published: true });
await b("publish-assessment", { class_id: classB, assessment_id: second, published: true });
assert.deepEqual((await shared("results")).results.map((record) => record.score).sort((x, y) => x - y), [94.5, 106]);
assert.deepEqual((await unset("results")).results.map((record) => record.score), [0]);
await a("archive-class", { class_id: classA, archived: true });
assert.equal((await unset("results")).results.length, 1);
await a("update-class", { class_id: classA, title: "禁止修改" }, 409);
await a("archive-class", { class_id: classA, archived: false });
await a("publish-assessment", { class_id: classA, assessment_id: first, published: false });
assert.deepEqual((await unset("results")).results, []);
await shared("logout");
await shared("results", {}, 401);
console.log("PASS teacher registration, account reuse, student activation, atomic imports, publishing, ownership, archive and logout");
