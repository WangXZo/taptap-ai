// TapTap AI（sight.taptap.cn）HTTP 客户端
//
// ## 认证
//
// 全部靠 **Cookie**（不是 header token）。必需项：
//   · TAPTAP_SESSION   —— 登录态
//   · XSRF-TOKEN       —— 双提交校验，同时要放进 `x-xsrf-token` 头
//   · ACCOUNTS_USER_ID / user_id —— 用户 id
//   · web_app_uuid     —— 前端实例 uuid
//
// 每个请求还要带一个 **X-UA** 查询串（前端埋的客户端标识），形如：
//   V=1&PN=WebApp&LANG=zh_CN&VN_CODE=1&LOC=CN&PLT=PC&DS=Android&UID=<uuid>&OS=Windows&OSV=19.0.0&VID=<userid>&DT=PC
// 少了它接口会拒。
//
// ## 凭据从哪来（不写进代码）
//
// 优先级：① 显式入参 ② 环境变量 ③ `<skill>/data/taptap-ai-auth.json`
// 环境变量名见 `AUTH_ENV`。
//
// ## 为什么用 node:https 而不是 curl
//
// 实测本机 Windows 的 schannel 对 sight.taptap.cn 报
// `AcquireCredentialsHandle failed: SEC_E_NO_CREDENTIALS`，
// curl.exe / PowerShell 的 Invoke-WebRequest 都连不上；
// Node 走 OpenSSL 正常 → 所以这里统一用 Node 的 fetch。

import { readFileSync, existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
export const SKILL_ROOT = resolve(HERE, '..');

export const BASE = 'https://sight.taptap.cn/webapiv2';

/** 环境变量名（值不要写进代码/文档） */
export const AUTH_ENV = {
  session: 'TAPTAP_AI_SESSION',
  xsrf: 'TAPTAP_AI_XSRF',
  userId: 'TAPTAP_AI_USER_ID',
  appUuid: 'TAPTAP_AI_WEB_UUID',
};

/** 从配置/环境变量读凭据；缺项返回 {ok:false, missing:[...]} */
export function loadAuth({ file = null } = {}) {
  let disk = {};
  const p = file || resolve(SKILL_ROOT, 'data', 'taptap-ai-auth.json');
  if (existsSync(p)) {
    try {
      disk = JSON.parse(readFileSync(p, 'utf8')) || {};
    } catch {
      /* 坏文件按没配处理 */
    }
  }
  const pick = (envKey, diskKey) => String(process.env[envKey] || disk[diskKey] || '').trim();
  const auth = {
    session: pick(AUTH_ENV.session, 'session'),
    xsrf: pick(AUTH_ENV.xsrf, 'xsrf'),
    userId: pick(AUTH_ENV.userId, 'userId'),
    appUuid: pick(AUTH_ENV.appUuid, 'appUuid'),
  };
  const missing = Object.entries(auth)
    .filter(([, v]) => !v)
    .map(([k]) => k);
  return { ok: missing.length === 0, auth, missing, authFile: p };
}

/** 拼 X-UA 查询串 */
export function xuaOf(auth) {
  return [
    'V=1',
    'PN=WebApp',
    'LANG=zh_CN',
    'VN_CODE=1',
    'LOC=CN',
    'PLT=PC',
    'DS=Android',
    `UID=${auth.appUuid}`,
    'OS=Windows',
    'OSV=19.0.0',
    `VID=${auth.userId}`,
    'DT=PC',
  ].join('&');
}

function cookieOf(auth) {
  return [
    `TAPTAP_SESSION=${auth.session}`,
    `XSRF-TOKEN=${auth.xsrf}`,
    `ACCOUNTS_USER_ID=${auth.userId}`,
    `user_id=${auth.userId}`,
    `web_app_uuid=${auth.appUuid}`,
  ].join('; ');
}

/**
 * 发一个 GET（TapTap AI 的所有已知读接口都是 GET）
 *
 * @param {object} o
 * @param {object} o.auth
 * @param {string} o.path   例如 '/sight/conversation/v1/list-conversations'
 * @param {object} [o.query] 额外查询参数
 * @param {number} [o.timeoutMs=20000]
 * @returns {Promise<{ok:boolean, status:number, json:any, text:string, error?:string}>}
 */
export async function getJson({ auth, path, query = {}, timeoutMs = 20000 } = {}) {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) {
    if (v === undefined || v === null || v === '') continue;
    qs.set(k, String(v));
  }
  // X-UA 是**单独的查询参数**，不能再被 URLSearchParams 编码一次
  const url = `${BASE}${path}?${qs.toString()}${qs.toString() ? '&' : ''}X-UA=${encodeURIComponent(xuaOf(auth))}`;

  const headers = {
    accept: 'application/json, text/plain, */*',
    cookie: cookieOf(auth),
    'x-xsrf-token': auth.xsrf,
    referer: 'https://sight.taptap.cn/',
    'user-agent':
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36',
  };

  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), Math.max(1000, Number(timeoutMs) || 20000));
  try {
    const r = await fetch(url, { headers, signal: ctl.signal });
    const text = await r.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      /* 非 JSON（可能是 WAF 页） */
    }
    if (!r.ok) {
      return { ok: false, status: r.status, json, text, error: `HTTP ${r.status}` };
    }
    if (!json) {
      return { ok: false, status: r.status, json: null, text, error: 'not_json（可能是登录态失效或 WAF 页）' };
    }
    return { ok: true, status: r.status, json, text };
  } catch (e) {
    return { ok: false, status: 0, json: null, text: '', error: String(e?.cause?.message || e?.message || e) };
  } finally {
    clearTimeout(timer);
  }
}

// ── 业务方法 ────────────────────────────────────────────────

/** 会话列表 */
export async function listConversations({ auth, page = 1, limit = 20, convTypes = '0,1,4,6', timeoutMs } = {}) {
  return getJson({
    auth,
    path: '/sight/conversation/v1/list-conversations',
    query: { page, limit, conv_types: convTypes },
    timeoutMs,
  });
}

/** 会话详情（含完整 message_list） */
export async function getConversationDetail({ auth, convId, pageSize = 20, timeoutMs } = {}) {
  if (!convId) return { ok: false, status: 0, json: null, text: '', error: 'no_conv_id' };
  return getJson({
    auth,
    path: '/sight/conversation/v1/get-conversation-detail',
    query: { conv_id: convId, page_size: pageSize },
    timeoutMs,
  });
}

/** 帖子摘要（ids 逗号分隔） */
export async function getMomentAbstracts({ auth, ids = [], timeoutMs } = {}) {
  const list = (Array.isArray(ids) ? ids : String(ids).split(',')).map((x) => String(x).trim()).filter(Boolean);
  if (!list.length) return { ok: false, status: 0, json: null, text: '', error: 'no_ids' };
  return getJson({
    auth,
    path: '/moment-abstract/v1/multi-get',
    query: { ids: list.join(',') },
    timeoutMs,
  });
}

/** 视频资源 */
export async function getVideoResources({ auth, videoIds = [], timeoutMs } = {}) {
  const list = (Array.isArray(videoIds) ? videoIds : String(videoIds).split(',')).map((x) => String(x).trim()).filter(Boolean);
  if (!list.length) return { ok: false, status: 0, json: null, text: '', error: 'no_video_ids' };
  return getJson({
    auth,
    path: '/video-resource/v1/multi-get',
    query: { video_ids: list.join(',') },
    timeoutMs,
  });
}

/** 检索引导（具体用途待确认，接口是 GET） */
export async function getSearchGuide({ auth, conversationId, timeoutMs } = {}) {
  return getJson({
    auth,
    path: '/sight/search/v1/guide',
    query: { conversation_id: conversationId || '' },
    timeoutMs,
  });
}