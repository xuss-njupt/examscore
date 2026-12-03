import { createHash, randomBytes } from "node:crypto";
import { database } from "../server/api.mjs";

const staff = process.argv[2] || null;
if (staff && !/^20[0-9]{6}$/.test(staff)) throw new Error("请核对工号。");
const url = process.env.SUPABASE_URL;
const key = process.env.EXAMSCORE_GATEWAY_KEY;
if (!url || !key) throw new Error("请从正式站目录加载内部服务的环境变量。");

const code = randomBytes(12).toString("hex");
const digest = createHash("sha256").update(code).digest("hex");
const request = database({ url, key, upstreamIp: process.env.EXAMSCORE_UPSTREAM_IP || "" });
await request("issue-teacher-invite", null, { id: staff, digest });
process.stdout.write(code + "\n");
