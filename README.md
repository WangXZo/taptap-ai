# taptap-ai

读取和提问 [TapTap AI](https://sight.taptap.cn)（sight.taptap.cn）的命令行工具。

列会话 · 读完整问答 · **发起新提问并拿流式答案** · 取帖子摘要 · 取视频资源。

> 只负责**取数**，业务判断留给调用方。

---

## 它能做什么

| 命令 | 干什么 | 通道 |
|---|---|---|
| `list` | 会话列表（这个账号问过什么） | Node 直连 |
| `detail` | 某次对话的**完整问答**（含 AI 生成的结构化长答案） | Node 直连 |
| `ask` | **发起提问，拿流式答案** | 浏览器 |
| `abstract` | 帖子摘要（批量） | Node 直连 |
| `video` | 视频资源（批量） | Node 直连 |
| `guide` | 检索引导 | Node 直连 |
| `auth` | 检查凭据是否齐全 | —— |

返回的 `answer` 是**结构化的 Markdown**（带标题、表格、注意事项清单），信息密度很高 ——
这也是这个工具最有价值的部分。

## 安装

```bash
git clone https://github.com/WangXZo/taptap-ai.git
cd taptap-ai
```

无第三方依赖，Node.js ≥ 22.5。把目录放进你的 agent skills 目录即可被识别
（例如 `~/.dsh/skills/taptap-ai/`）。

## 快速开始

```bash
# 读接口需要凭据（见下节）
node scripts/cli.mjs auth
node scripts/cli.mjs list --limit 20
node scripts/cli.mjs detail <convId>

# 提问走浏览器，不需要 Node 侧凭据
node scripts/cli.mjs ask "戴夫杯怎么玩"
```

### 提问格式

TapTap AI 要求 **游戏名 + 问题**，且游戏名尽量用全称。

`ask` 会自动规范化：

| 输入 | 实际发出 |
|---|---|
| `戴夫杯怎么玩` | `植物大战僵尸2戴夫杯怎么玩` |
| `PVZ2戴夫杯玩法` | `植物大战僵尸2戴夫杯玩法` |
| `植物大战僵尸 2 戴夫杯玩法` | `植物大战僵尸2戴夫杯玩法` |

`--raw` 可关掉自动补全。游戏全称在 `scripts/format.mjs` 的 `GAME_FULL` 一处改。

## 两条通道，为什么不一样

**读接口**（`list` / `detail` / …）走 Node 直连，凭据手动配。
**`ask` 必须走浏览器** —— 因为登录态 `TAPTAP_SESSION` 是 **httpOnly**：

- `document.cookie` 读不到
- Node 也拿不到 → 实测直连返回 **401 `未认证: Unauthenticated`**，补一个空 session 一样 401

所以 `ask` 借已登录浏览器的身份，在页面上下文中发 fetch，让浏览器自动带上 httpOnly cookie。

### 读接口的凭据

优先环境变量，其次 `data/taptap-ai-auth.json`（已 gitignore）：

```powershell
$env:TAPTAP_AI_SESSION  = '<TAPTAP_SESSION>'
$env:TAPTAP_AI_XSRF     = '<XSRF-TOKEN>'
$env:TAPTAP_AI_USER_ID  = '<user_id>'
$env:TAPTAP_AI_WEB_UUID = '<web_app_uuid>'
```

```json
{ "session": "...", "xsrf": "...", "userId": "...", "appUuid": "..." }
```

**怎么拿**：浏览器打开 <https://sight.taptap.cn> → DevTools → Application → Cookies。
或 Network 里随便点一个 `webapiv2` 请求，复制它的 `Cookie` 头。

> 每个请求还要带一个 `X-UA` 查询串（前端埋的客户端标识，少了会拒），
> 脚本会自动拼，不用手填。

### `ask` 的前置条件

- `opencli doctor` 绿灯（浏览器扩展已连接）
- Chrome 里已登录 sight.taptap.cn
- 需要 `web_app_uuid` / `user_id` / `XSRF-TOKEN` 三个可见 cookie

## 接口协议

```
POST /webapiv2/sight/search/v1/conversation?X-UA=<urlencoded>
Accept: text/event-stream                 ← 少了报 "not a event-stream request"
Content-Type: application/x-www-form-urlencoded
X-XSRF-TOKEN: <cookie 里的 XSRF-TOKEN>   ← 少了报 csrf_token_expired
body: question=<问题>&conversation_id=<uuid>&message_id=<uuid>
```

响应 SSE：`data:{"event_type":N,"input":[...]}`

| event_type | 含义 |
|---|---|
| 5 | 开局（`input` 为空） |
| 2 | 增量文本，`input[].text` 顺序拼接即答案 |

### 逐步试错记录

每个报错精确对应一个必填项：

| 报错 | 缺什么 |
|---|---|
| `「question」必填` | 字段名是 `question`，不是 `query` |
| `「conversation_id」必填` | 自己生成 UUID |
| `「message_id」必填` | 也自己生成 UUID |
| `csrf_token_expired` | `X-XSRF-TOKEN` 头 |
| `not a event-stream request` | `Accept: text/event-stream` |
| `INVALID_XUA: XUA is empty` | `X-UA` 查询串 |

> 这套协议是**从公开 JS bundle 里反查出来的**，不是抓包 —— 静态资源不需要登录、
> 不产生业务数据，比抓包干净。工具见 [js-bundle-recon](https://github.com/WangXZo/taptap-ai) 的 SKILL.md 说明。

## 实现上的三个坑（都已踩过）

| # | 坑 | 现象 | 解法 |
|---|---|---|---|
| 1 | PowerShell 5.1 传参会拆散 | 含空格/引号的参数被切开，引号被剥掉（`split("=")` → `split(=)`） | `spawnSync(process.execPath, [mainJs, ...args])` —— **数组传参零转义** |
| 2 | 沙盒禁止管道捕获子进程输出 | `spawnSync … EPERM` | stdio 用**打开的文件 fd** 而不是 `pipe`，跑完再读文件 |
| 3 | CDP `Runtime.evaluate` 等不了完整 SSE 流 | 约 115 s 超时，**标签页被整个卡死**（后续 eval 全部排队超时） | 拆三步：**发起（立即返回）→ 轮询进度 → 单独取结果** |

## 测试

```bash
node scripts/test-format.mjs   # 提问格式规范化，19 断言，纯离线
node scripts/test-ask.mjs      # 端到端，真实发一次提问（会在 TapTap 侧创建一条会话）
```

## 边界

- **不点赞、不追问、不删除会话**；`ask` 只发问。
- **不做业务判断**：取回的 `answer` 是否可信、要不要用，由调用方决定。
- 内容属于 TapTap AI 生成物，**引用时注意标注来源**（`convId` 已在输出里）。
- **`ask` 会在 TapTap 侧真实创建一条会话**。只想读已有内容就用 `list` + `detail`。
- 请遵守 TapTap 的服务条款与社区规范，不要高频刷问。

## 许可

MIT