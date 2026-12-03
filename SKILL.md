---
name: taptap-ai
description: 读取和提问 sight.taptap.cn（TapTap AI 对话）。列会话、读某次对话的完整问答（含 AI 生成的结构化长答案）、发起新提问并拿流式答案、取帖子摘要、取视频资源。当需要「查 TapTap AI 上已有的问答/攻略内容」「把 AI 生成答案取回来当参考」「列某个账号问过哪些问题」「向 TapTap AI 提问某游戏玩法」时使用。注意：提问走已登录的 Chrome（opencli），读接口走 Node 直连。
---

# TapTap AI（sight.taptap.cn）

> 只负责**取数**，业务判断留给调用方 —— 与 `baidu-websearch` 的分工一致。
>
> **读接口**走 Node 直连；**提问**走已登录的 Chrome（原因见 §五）。

---

## 一、能力一览

| 命令 | 干什么 | 通道 | 接口 |
|---|---|---|---|
| `auth` | 检查凭据是否齐全 | —— | —— |
| `list` | 会话列表（谁问过什么） | Node | `GET /sight/conversation/v1/list-conversations` |
| `detail` | **某次对话的完整问答**（question + AI 答案） | Node | `GET /sight/conversation/v1/get-conversation-detail` |
| `abstract` | 帖子摘要（批量） | Node | `GET /moment-abstract/v1/multi-get` |
| `video` | 视频资源（批量） | Node | `GET /video-resource/v1/multi-get` |
| `guide` | 检索引导（用途待确认） | Node | `GET /sight/search/v1/guide` |
| `ask` | **发起提问，拿流式答案** | 浏览器 | `POST /sight/search/v1/conversation`（SSE） |

## 二、认证（Cookie，不是 token）

接口全部靠 **Cookie** 认证：

| Cookie | 说明 |
|---|---|
| `TAPTAP_SESSION` | 登录态，**httpOnly** |
| `XSRF-TOKEN` | 双提交校验，**同时要放进 `x-xsrf-token` 头** |
| `ACCOUNTS_USER_ID` / `user_id` | 用户 id |
| `web_app_uuid` | 前端实例 uuid |

每个请求还要带一个 **`X-UA` 查询串**（前端埋的客户端标识，少了会拒）：

```
V=1&PN=WebApp&LANG=zh_CN&VN_CODE=1&LOC=CN&PLT=PC&DS=Android&UID=<web_app_uuid>&OS=Windows&OSV=19.0.0&VID=<user_id>&DT=PC
```

### 怎么配（只读接口需要）

优先环境变量，其次 `<skill>/data/taptap-ai-auth.json`：

```powershell
$env:TAPTAP_AI_SESSION  = '<TAPTAP_SESSION 的值>'
$env:TAPTAP_AI_XSRF     = '<XSRF-TOKEN 的值>'
$env:TAPTAP_AI_USER_ID  = '<user_id>'
$env:TAPTAP_AI_WEB_UUID = '<web_app_uuid>'
```

或写 `data/taptap-ai-auth.json`（该文件应被 git 忽略）：

```json
{ "session": "...", "xsrf": "...", "userId": "...", "appUuid": "..." }
```

> **怎么拿**：浏览器打开 <https://sight.taptap.cn> → DevTools → Application → Cookies → 复制对应值。
> 或 Network 里随便点一个 `webapiv2` 请求，复制它的 `Cookie` 头。

> **注意**：`TAPTAP_SESSION` 是 httpOnly，**页面 JS 也读不到**。所以 Node 直连必须手动带上它；
> 而浏览器内的 fetch 会自动带（这正是 `ask` 走浏览器的原因）。

## 三、用法

```powershell
cd <skill 目录>

# ── 读接口（Node 直连）──
node scripts/cli.mjs auth                    # 先确认凭据齐
node scripts/cli.mjs list --limit 20         # 会话列表
node scripts/cli.mjs detail <convId>         # 读某次对话（含 AI 长答案）
node scripts/cli.mjs abstract 864901970979195774,814832642443708135
node scripts/cli.mjs video 5711129

# ── 提问（走浏览器）──
node scripts/cli.mjs ask "戴夫杯怎么玩"       # 自动补成「植物大战僵尸2戴夫杯怎么玩」
node scripts/cli.mjs ask "PVZ2戴夫杯玩法" --raw   # --raw 不做前缀规范化
```

`ask` 额外参数：`--session <名>`（opencli 会话名，默认 `taptap-ai-ask`）·
`--timeout <ms>`（等答案上限，默认 90000）· `--progress`（把流式进度打到 stderr）。

公共参数：`--pretty`（缩进）· `--timeout <ms>`（默认 20000）。

## 四、提问格式（业务约定）

TapTap AI 要求 **游戏名 + 问题**，且**游戏名尽量用全称**「植物大战僵尸2」而非简称「PVZ2」。

`ask` 会自动规范化（见 `scripts/format.mjs`）：

| 输入 | 实际发出的 |
|---|---|
| `戴夫杯怎么玩` | `植物大战僵尸2戴夫杯怎么玩` |
| `PVZ2戴夫杯玩法` | `植物大战僵尸2戴夫杯玩法` |
| `植物大战僵尸 2 戴夫杯玩法` | `植物大战僵尸2戴夫杯玩法` |
| `植物大战僵尸2戴夫杯玩法` | 原样 |

## 五、为什么 `ask` 必须走浏览器

**`TAPTAP_SESSION` 是 httpOnly，Node 拿不到。** 实测：只带页面可见的 cookie 直连
`list-conversations` → `401 未认证: Unauthenticated`；补一个空的 `TAPTAP_SESSION` 一样 401。

所以 `ask` 借浏览器身份在**页面内**发 fetch，让浏览器自动带上 httpOnly cookie。

实现（`scripts/page-ask.mjs`）有三条硬约束，都是踩出来的：

1. **不能用 PowerShell 传参**：PS 5.1 向原生 exe 传含空格/引号的参数会拆散，引号还会被剥掉
   （`split("=")` 变成 `split(=)`）。→ 用 `spawnSync(process.execPath, [mainJs, ...args])`，**数组传参零转义**。
2. **不能用管道捕获子进程输出**：DSH 沙盒下 `spawnSync` 开 pipe 会 `EPERM`。
   → stdio 用**打开的文件 fd** 而不是 `pipe`，跑完再读文件。
3. **不能让 eval 等完整条流**：一次问答要几十秒，CDP `Runtime.evaluate` 约 115s 超时，
   且会把标签页整个卡死（后续 eval 全部排队超时）。
   → 拆三步：**发起（立即返回）→ 轮询进度 → 单独取结果**。

### `ask` 的前置条件

- `opencli doctor` 必须是绿的（扩展已连接、Chrome 在跑）
- Chrome 里已登录 sight.taptap.cn（要有 `web_app_uuid` / `user_id` / `XSRF-TOKEN` 三个 cookie）
- `ask` **不需要** Node 侧凭据（它走浏览器），所以放在凭据闸门之前

## 六、接口协议（实测确认）

```
POST /webapiv2/sight/search/v1/conversation?X-UA=<urlencoded>
Accept: text/event-stream                ← 少了报 "not a event-stream request"
Content-Type: application/x-www-form-urlencoded
X-XSRF-TOKEN: <cookie 里的 XSRF-TOKEN>   ← 少了报 csrf_token_expired
body: question=<问题>&conversation_id=<uuid>&message_id=<uuid>
```

响应 SSE：`data:{"event_type":N,"input":[...]}`

| event_type | 含义 |
|---|---|
| 5 | 开局（`input` 为空） |
| 2 | 增量文本，`input[].text` 顺序拼接即答案 |

### 逐步试错记录（每个报错对应一个必填项）

| 报错 | 缺什么 |
|---|---|
| `「question」必填` | 字段名是 `question`，不是 `query` |
| `「conversation_id」必填` | 要自己生成 UUID |
| `「message_id」必填` | 也要自己生成 UUID |
| `csrf_token_expired` | 缺 `X-XSRF-TOKEN` 头 |
| `not a event-stream request` | 缺 `Accept: text/event-stream` |
| `INVALID_XUA: XUA is empty` | 缺 `X-UA` 查询串 |

> 这套协议是用 `js-bundle-recon` 技能从公开 JS bundle 里反查 + 实测确认的。

## 七、数据形状（实测）

`list`：

```json
{ "ok": true, "count": 3,
  "conversations": [{ "convId": "...", "title": "植物大战僵尸2戴夫杯玩法", "type": 6,
                      "createdAt": 1796118615, "updatedAt": 1796118615, "collected": false }] }
```

`detail`（**注意**：一次问答在 `message_list` 里是**两条**——先 `question`、后 `answer`）：

```json
{ "ok": true, "convId": "...", "title": "...", "messageCount": 2,
  "messages": [
    { "messageId": "c33a...", "question": "植物大战僵尸2 多人联机玩法戴夫杯", "answer": "", "status": "" },
    { "messageId": "c33a...-a", "question": "", "answer": "# 《植物大战僵尸2》戴夫杯：多人联机玩法详解 …", "status": "success" }
  ] }
```

`ask`：

```json
{ "ok": true, "question": "植物大战僵尸2戴夫杯怎么玩",
  "convId": "e8e31c07-...", "answer": "# 《植物大战僵尸2》的**戴夫杯**…",
  "chars": 1275, "events": 754, "elapsedMs": 9756, "timedOut": false }
```

`answer` 是 **structurally-rich markdown**（带标题、表格、注意事项清单），信息密度很高 ——
这也是本 skill 最有价值的部分。

## 八、为什么用 Node 的 fetch 而不是 curl

实测本机 Windows 的 **schannel** 对 `sight.taptap.cn` 报：

```
curl: (35) schannel: AcquireCredentialsHandle failed: SEC_E_NO_CREDENTIALS
```

`curl.exe` 和 PowerShell 的 `Invoke-WebRequest`（即使强制 TLS 1.2）都连不上；
**Node 走 OpenSSL 正常**。所以本 skill 内部统一用 `fetch`。

## 九、目录

```
taptap-ai/
├── SKILL.md
├── scripts/
│   ├── client.mjs    HTTP 封装（Cookie 认证 + X-UA + 五个只读方法）
│   ├── page-ask.mjs  浏览器内提问（SSE）+ opencli 调用封装
│   ├── format.mjs    提问格式规范化（纯函数）
│   └── cli.mjs       命令行入口
└── data/             （可选）taptap-ai-auth.json，需 gitignore
```

## 十、边界

- **不点赞、不追问、不删除会话**；`ask` 只发问，不做后续操作。
- **不做业务判断**：取回来的 `answer` 是否可信、要不要用，由调用方决定。
- 拿到的内容属于 TapTap AI 生成物，**引用时注意标注来源**（`convId` 已在输出里）。
- `ask` 会在 TapTap 侧**真实创建一条会话**（实测：正常跑完会出现在 `list` 里）。
  只想读已有内容就用 `list` + `detail`，不要用 `ask`。
