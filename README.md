# 成绩查询

教师使用工号和一次性内部邀请码注册，管理班级和考试。学生用学号、密码登录，查询各班已发布的个人成绩。

## 教师

1. 新建班级，填写班级名称和选填课程。
2. 点击「导入名单」上传 CSV 或 Excel（`.xlsx`）。列名为「学号」「姓名」「密码」，密码列可省略。学号在 Excel 中宜设为文本，保留前导零。
3. 在「考试与成绩」新建考试，录入或批量导入「学号」「分数」，确认后发布。已发布的成绩可撤回，班级可归档和恢复。

## 学生

教师首次录入时填写了初始密码的学生可直接登录。初始密码留空时，向任课教师领取激活码，再用学号、姓名和激活码设置密码。密码长度为 6 至 128 个字符。

全站按学号识别同一学生，英文字母统一为大写。后续教师导入同一学生时，沿用原先的姓名和密码状态。遇到同一学号、不同姓名时，系统会指出对应行并取消整批导入。一次可导入 500 行。

## 正式站

浏览器访问 [成绩查询](https://xuss-njupt.github.io/examscore/)。GitHub Pages 从 `gh-pages` 分支发布静态文件。登录、注册和查分请求直接通过 HTTPS 调用 Supabase Edge Function `examscore-web`。数据库 RPC 仅允许 Supabase 服务角色调用，学生只能读取自己已发布的成绩。

```bash
npm ci
npm run build:pages
```

将 `dist-pages` 的内容发布到 `gh-pages` 根目录。更新服务端时应用 `supabase/migrations`，然后把 `supabase/functions/examscore-web/index.ts` 和它引用的 `server/api.mjs`、`site-config.mjs`、`roster-password.mjs` 一并部署。Edge Function 使用本应用的会话验证并限定允许的网页来源。

从内部站的项目目录运行以下命令，可以生成绑定至指定工号的一次性邀请。邀请码有效期为 7 天。

```bash
node --env-file=.env scripts/teacher-invite.mjs <工号>
```

任课教师在班级成员名单中，可为未设置密码的学生生成一次性激活码。公网验收使用 `npm run test:smoke:public`，运行时会输出合成账号标识，供验收后清理。

## 内部站部署

当前工作目录为 `/home/xuss/web/inquery`。系统使用 Node.js 22.12 或更新版本，Supabase PostgreSQL 存储数据。账号、会话和成绩存放在 `examscore` schema。Edge Function `examscore-api` 通过专用凭据调用数据库，浏览器只访问同源 Node.js 服务。

```bash
npm ci
npm run build
node --env-file=.env server/main.mjs
```

将 `.env.example` 复制为 `.env`，填入项目 API 地址和 32 字节随机密钥的十六进制字符串，文件权限设为 600。Supabase 端应用仓库中的迁移并部署同名 Edge Function，关闭其平台 JWT 验证，以便使用本应用的服务器凭据。数据库 `examscore.gateway` 只存放该密钥的 SHA-256 摘要，格式为 32 字节 `bytea`。运行中的项目已配置这些项目专用资源。

Ubuntu 上使用仓库的 `deploy/examscore.service` 启动用户服务。此服务当前监听 `127.0.0.1:8787`，可通过 Mac 的 SSH 转发访问同一地址。

```bash
ssh -N -L 127.0.0.1:8787:127.0.0.1:8787 hhpc
```

`GET /healthz` 检查网站与数据库的连通性。`npm run test:smoke -- http://127.0.0.1:8787` 会创建合成测试账号和成绩，输出这些账号的 ID，便于在验收后清理。

界面说明见 [docs/ui.md](docs/ui.md)。
