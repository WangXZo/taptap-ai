// 页面内发起 TapTap AI 提问（SSE 流式）
//
// ## 为什么必须在页面里发
//
// TapTap 的登录态 `TAPTAP_SESSION` 是 **httpOnly**：`document.cookie` 读不到，
// Node 直连就必然 401（实测：只带可见 cookie → `未认证: Unauthenticated`）。
// 所以只能用浏览器自己的身份发请求 —— 页面内 fetch 会自动带上 httpOnly cookie。
//
// ## 怎么跟浏览器说话（三条硬约束）
//
// 1. **不能用 PowerShell 传参**：PS 5.1 向原生 exe 传含空格/引号的参数会被拆散，
//    引号还会被剥掉（`split("=")` 变成 `split(=)`）。这里用
//    `spawnSync(process.execPath, [mainJs, ...args])` —— **数组传参，零转义**。
//
// 2. **不能用管道捕获子进程输出**：DSH 沙盒下 `spawnSync` 开 pipe 会 EPERM
//    （报错形如 `spawnSync <系统 shell> EPERM`）。所以 stdio 用
//    **打开的文件 fd** 而不是 `pipe`，跑完再读文件。
//
// 3. **不能让 eval 等完整条流**：一次问答要几十秒，CDP `Runtime.evaluate`
//    在 115s 左右超时，且会把标签页整个卡死（后续 eval 全部排队超时）。
//    所以拆三步：发起（立即返回）→ 轮询进度 → 单独取结果。
//
// ## 关键协议（从 bundle 反查 + 实测确认）
//
//   POST /webapiv2/sight/search/v1/conversation?X-UA=<urlencoded>
//   Accept: text/event-stream              ← 少了报 "not a event-stream request"
//   Content-Type: application/x-www-form-urlencoded
//   X-XSRF-TOKEN: <cookie 里的 XSRF-TOKEN> ← 少了报 csrf_token_expired
//   body: question=...&conversation_id=<uuid>&message_id=<uuid>
//
//   X-UA 是必需查询参数，格式：
//     V=1&PN=WebApp&LANG=zh_CN&VN_CODE=1&LOC=CN&PLT=PC&DS=Android
//     &UID=<web_app_uuid>&OS=Windows&OSV=19.0.0&VID=<user_id>&DT=PC
//
//   响应 SSE：`data:{"event_type":N,"input":[...]}`
//     event_type 5 = 开局（input 为空）
//     event_type 2 = 增量文本，`input[].text` 顺序拼接即答案

import { spawnSync } from 'node:child_process';
import { openSync, closeSync, readFileSync, existsSync, unlinkSync } from 'node:fs';
import { dirname, join, delimiter } from 'node:path';
import { tmpdir } from 'node:os';

// ── 定位 opencli 入口（不靠 shell，不调 where）────────────────
let cachedMain = null;
function opencliMain() {
  if (cachedMain) return cachedMain;
  if (process.env.OPENCLI_MAIN) return (cachedMain = process.env.OPENCLI_MAIN);
  const dirs = (process.env.PATH || '').split(delimiter).filter(Boolean);
  for (const d of dirs) {
    const cand = join(d, 'opencli.cmd');
    if (existsSync(cand)) {
      cachedMain = join(dirname(cand), 'node_modules', '@jackwener', 'opencli', 'dist', 'src', 'main.js');
      return cachedMain;
    }
  }
  throw new Error('PATH 里找不到 opencli.cmd，请确认 opencli 已安装');
}

let seq = 0;

/** 跑一条 opencli 命令，stdout 走临时文件（绕开沙盒的 pipe 限制） */
function runOpencli(args, timeoutMs = 60000) {
  const out = join(tmpdir(), `taptap-ai-oc-${process.pid}-${++seq}.json`);
  let fd;
  try {
    fd = openSync(out, 'w');
    const r = spawnSync(process.execPath, [opencliMain(), ...args], {
      stdio: ['ignore', fd, 'ignore'],
      timeout: timeoutMs,
    });
    closeSync(fd);
    fd = null;
    if (r.error) return { ok: false, error: `spawn 失败: ${r.error.code || r.error.message}` };
    const raw = (readFileSync(out, 'utf8') || '').trim();
    if (!raw) return { ok: false, error: `opencli 无输出 (exit ${r.status})` };
    let json;
    try {
      json = JSON.parse(raw);
    } catch {
      return { ok: false, error: 'opencli 输出不是 JSON: ' + raw.slice(0, 200) };
    }
    if (!json.ok) return { ok: false, error: json.error?.message || 'opencli 返回失败', raw: json };
    return { ok: true, data: json.data };
  } finally {
    if (fd !== null && fd !== undefined) {
      try { closeSync(fd); } catch { /* 已关 */ }
    }
    try { unlinkSync(out); } catch { /* 没建成就算了 */ }
  }
}

/** 在页面上下文执行 JS */
function evalInPage(session, code, timeoutMs = 60000) {
  return runOpencli(['browser', '--session', session, 'eval', code], timeoutMs);
}

/** 开一个 opencli 会话并导航到 sight */
export function openSession(session, url = 'https://sight.taptap.cn/') {
  const r = runOpencli(['browser', '--session', session, 'open', url], 120000);
  if (!r.ok) return { ok: false, error: r.error };
  return { ok: true, page: r.data?.page, url: r.data?.url };
}

export function closeSession(session) {
  return runOpencli(['browser', '--session', session, 'close'], 45000);
}

/**
 * 发起提问（不等答案）
 * @returns {{ok:boolean, cid?:string, error?:string}}
 */
export function startAsk(session, question) {
  const q = JSON.stringify(String(question || ''));

  // 页面里的字符串里不能出现分号/等号/换行等易被外层解析破坏的字符，
  // 统一用 String.fromCharCode 拼，杜绝任何转义歧义。
  const code = `(()=>{
const ck=document.cookie;
const get=n=>{const m=ck.split(String.fromCharCode(59)).map(s=>s.trim()).find(s=>s.indexOf(n+String.fromCharCode(61))===0);return m?m.slice(n.length+1):''};
const uid=get('web_app_uuid'),vid=get('user_id'),xsrf=get('XSRF-TOKEN');
if(!uid||!vid)return{err:'cookie 缺 web_app_uuid / user_id，可能未登录'};
if(!xsrf)return{err:'cookie 里没有 XSRF-TOKEN'};
const xua=['V=1','PN=WebApp','LANG=zh_CN','VN_CODE=1','LOC=CN','PLT=PC','DS=Android','UID='+uid,'OS=Windows','OSV=19.0.0','VID='+vid,'DT=PC'].join(String.fromCharCode(38));
const cid=crypto.randomUUID(),mid=crypto.randomUUID();
window.__tap={done:false,err:null,text:'',events:0,status:0,cid:cid,mid:mid,startedAt:Date.now()};
const body=new URLSearchParams();body.set('question',${q});body.set('conversation_id',cid);body.set('message_id',mid);
fetch('/webapiv2/sight/search/v1/conversation?X-UA='+encodeURIComponent(xua),{
  method:'POST',
  headers:{accept:'text/event-stream','content-type':'application/x-www-form-urlencoded','x-xsrf-token':xsrf},
  body:body
}).then(async r=>{
  window.__tap.status=r.status;
  if(!r.ok){window.__tap.err='HTTP '+r.status+' '+String(await r.text()).slice(0,300);window.__tap.done=true;return}
  const rd=r.body.getReader(),dec=new TextDecoder();let buf='';
  try{
    for(;;){
      const step=await rd.read();
      if(step.done)break;
      buf+=dec.decode(step.value,{stream:true});
      let i;
      while((i=buf.indexOf(String.fromCharCode(10,10)))>=0){
        const chunk=buf.slice(0,i);buf=buf.slice(i+2);
        const line=chunk.split(String.fromCharCode(10)).find(l=>l.indexOf('data:')===0);
        if(!line)continue;
        try{
          const ev=JSON.parse(line.slice(5));
          window.__tap.events++;
          if(ev.event_type===2&&Array.isArray(ev.input)){
            for(const it of ev.input){if(it&&typeof it.text==='string')window.__tap.text+=it.text}
          }
        }catch(e){}
      }
    }
  }catch(e){window.__tap.err='stream:'+((e&&e.name)||e)}
  window.__tap.done=true;
}).catch(e=>{window.__tap.err='fetch:'+((e&&e.message)||e);window.__tap.done=true});
return{started:true,cid:cid};
})()`;

  const r = evalInPage(session, code, 45000);
  if (!r.ok) return { ok: false, error: r.error };
  if (r.data?.err) return { ok: false, error: r.data.err };
  return { ok: true, cid: r.data?.cid };
}

/** 查进度（不返回正文，避免上下文膨胀） */
export function pollAsk(session) {
  const code = `(()=>{const t=window.__tap;if(!t)return{missing:true};return{done:t.done,events:t.events,len:t.text.length,status:t.status,err:t.err}})()`;
  const r = evalInPage(session, code, 30000);
  if (!r.ok) return { ok: false, error: r.error };
  return { ok: true, ...r.data };
}

/** 取完整答案 */
export function fetchAnswer(session) {
  const code = `(()=>{const t=window.__tap;if(!t)return{missing:true};return{text:t.text,err:t.err,status:t.status,events:t.events,cid:t.cid}})()`;
  const r = evalInPage(session, code, 60000);
  if (!r.ok) return { ok: false, error: r.error };
  return { ok: true, ...r.data };
}

/**
 * 完整问答：发起 → 轮询 → 取答案
 *
 * @param {object} o
 * @param {string} o.session     opencli 会话名
 * @param {string} o.question    完整问题（含游戏名）
 * @param {number} [o.timeoutMs=90000]
 * @param {number} [o.pollMs=1500]
 * @param {(p:{events:number,chars:number})=>void} [o.onProgress]
 */
export async function askFull(o) {
  const { session, question, timeoutMs = 90000, pollMs = 1500, onProgress } = o;

  const started = startAsk(session, question);
  if (!started.ok) return { ok: false, error: started.error };

  const t0 = Date.now();
  let last = { events: -1, len: -1 };
  let done = false;

  while (Date.now() - t0 < timeoutMs) {
    await new Promise((r) => setTimeout(r, pollMs));
    const p = pollAsk(session);
    if (!p.ok) return { ok: false, error: '轮询失败: ' + p.error };
    if (p.missing) return { ok: false, error: '页面状态丢失（可能被刷新），请重试' };
    if (p.err) return { ok: false, error: p.err };
    if (p.events !== last.events || p.len !== last.len) {
      last = { events: p.events, len: p.len };
      onProgress?.({ events: p.events, chars: p.len });
    }
    if (p.done) {
      done = true;
      break;
    }
  }

  const ans = fetchAnswer(session);
  if (!ans.ok) return { ok: false, error: '取答案失败: ' + ans.error };
  if (ans.missing) return { ok: false, error: '页面状态丢失，请重试' };
  if (ans.err) return { ok: false, error: ans.err };

  return {
    ok: true,
    text: ans.text,
    convId: ans.cid,
    events: ans.events,
    elapsedMs: Date.now() - t0,
    timedOut: !done,
  };
}