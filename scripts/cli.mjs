#!/usr/bin/env node
// TapTap AI（sight.taptap.cn）CLI
//
// 用法见 SKILL.md。设计取向与 baidu-websearch 一致：**只管取数**，业务判断留给调用方。
//
//   node scripts/cli.mjs auth                     检查凭据是否齐全
//   node scripts/cli.mjs list [--limit 20]        会话列表
//   node scripts/cli.mjs detail <convId>          会话详情（含 message_list）
//   node scripts/cli.mjs abstract <id1,id2>       帖子摘要
//   node scripts/cli.mjs video <vid1,vid2>        视频资源
//   node scripts/cli.mjs guide <convId>           检索引导
//   node scripts/cli.mjs ask "<问题>"             发起提问（走浏览器，见下）
//
// 公共参数：--json（默认，机器可读）/ --pretty（缩进）/ --timeout <ms>
//
// ## 关于 ask
//
// 读接口（list/detail/...）走 Node 直连；**ask 不能** —— 登录态 TAPTAP_SESSION
// 是 httpOnly，Node 拿不到，只能借浏览器身份在页面内发。所以 ask 依赖 opencli
// 与已登录的 Chrome，实现见 page-ask.mjs。
//
// 提问格式由业务约定：**游戏名 + 问题**，游戏名用全称「植物大战僵尸2」而非简称。
// 原始问题会先过 normalizeQuestion()，不满足格式就自动补全称前缀。

import {
  loadAuth,
  listConversations,
  getConversationDetail,
  getMomentAbstracts,
  getVideoResources,
  getSearchGuide,
  AUTH_ENV,
  BASE,
} from './client.mjs';
import { openSession, closeSession, askFull } from './page-ask.mjs';
import { normalizeQuestion, GAME_FULL } from './format.mjs';

const argv = process.argv.slice(2);
const has = (f) => argv.includes(f);
const argOf = (n, d = null) => {
  const i = argv.indexOf(n);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : d;
};
const pos = argv.filter((a, i) => !a.startsWith('--') && !(i > 0 && argv[i - 1].startsWith('--')));

const PRETTY = has('--pretty');
const TIMEOUT = Number(argOf('--timeout', 20000));

function out(obj) {
  console.log(JSON.stringify(obj, null, PRETTY ? 2 : 0));
}

function usage() {
  console.log(`TapTap AI CLI

  auth                        检查凭据
  list    [--limit 20]        会话列表
  detail  <convId> [--size 20] 会话详情
  abstract <ids 逗号分隔>      帖子摘要
  video   <videoIds 逗号>      视频资源
  guide   <convId>            检索引导
  ask     "<问题>"             发起提问（走已登录浏览器；自动补游戏名全称）
                                --session <名>   opencli 会话名（默认 taptap-ai-ask）
                                --timeout <ms>   等答案上限（默认 90000）
                                --raw            不做游戏名前缀规范化

公共：--pretty  --timeout <ms>
凭据：环境变量 ${Object.values(AUTH_ENV).join(' / ')}
      或 <skill>/data/taptap-ai-auth.json（{"session","xsrf","userId","appUuid"}）`);
}

const cmd = pos[0] || '';
if (!cmd || has('--help') || has('-h')) {
  usage();
  process.exit(0);
}

const { ok: authOk, auth, missing, authFile } = loadAuth();

if (cmd === 'auth') {
  out({
    ok: authOk,
    missing,
    authFile,
    envNames: AUTH_ENV,
    base: BASE,
    hint: authOk ? '凭据齐全，可直接调接口' : `缺：${missing.join(', ')}。设环境变量或写 ${authFile}`,
  });
  process.exit(authOk ? 0 : 1);
}

// ⚠️ ask 必须放在凭据闸门**之前**：它走浏览器，不需要 Node 侧凭据
if (cmd === 'ask') {
  const raw = pos[1] || argOf('--q') || '';
  if (!raw) {
    out({ ok: false, error: 'no_question', hint: 'node scripts/cli.mjs ask "戴夫杯怎么玩"' });
    process.exit(1);
  }
  const question = has('--raw') ? String(raw).trim() : normalizeQuestion(raw);
  const session = argOf('--session', 'taptap-ai-ask');
  const timeoutMs = Number(argOf('--timeout', 90000));

  const opened = openSession(session);
  if (!opened.ok) {
    out({
      ok: false,
      error: 'browser_open_failed',
      detail: opened.error,
      hint: 'ask 需要 opencli + 已登录的 Chrome。先跑 `opencli doctor` 确认绿灯。',
    });
    process.exit(3);
  }

  try {
    const r = await askFull({
      session,
      question,
      timeoutMs,
      onProgress: has('--progress')
        ? (p) => process.stderr.write(`  ... ${p.events} events, ${p.chars} chars\n`)
        : undefined,
    });
    if (!r.ok) {
      out({ ok: false, error: 'ask_failed', detail: r.error, question });
      process.exit(4);
    }
    out({
      ok: true,
      question,
      convId: r.convId,
      answer: r.text,
      chars: r.text.length,
      events: r.events,
      elapsedMs: r.elapsedMs,
      timedOut: r.timedOut,
    });
  } finally {
    closeSession(session);
  }
  process.exit(0);
}

if (!authOk) {
  out({ ok: false, error: 'no_auth', missing, authFile, hint: '先跑 `node scripts/cli.mjs auth`' });
  process.exit(1);
}

switch (cmd) {
  case 'list': {
    const r = await listConversations({ auth, limit: Number(argOf('--limit', 20)), timeoutMs: TIMEOUT });
    if (!r.ok) {
      out({ ok: false, error: r.error, status: r.status });
      process.exit(1);
    }
    const list = r.json?.data?.conv_list || [];
    out({
      ok: true,
      count: list.length,
      conversations: list.map((c) => ({
        convId: c.conv_id,
        title: c.conv_title,
        type: c.conv_type,
        createdAt: c.create_timestamp,
        updatedAt: c.update_timestamp,
        collected: c.is_collected,
      })),
    });
    break;
  }

  case 'detail': {
    const convId = pos[1] || argOf('--conv');
    if (!convId) {
      out({ ok: false, error: 'no_conv_id' });
      process.exit(1);
    }
    const r = await getConversationDetail({
      auth,
      convId,
      pageSize: Number(argOf('--size', 20)),
      timeoutMs: TIMEOUT,
    });
    if (!r.ok) {
      out({ ok: false, error: r.error, status: r.status });
      process.exit(1);
    }
    const d = r.json?.data || {};
    const msgs = d.message_list || [];
    out({
      ok: true,
      convId: d.conv_id,
      title: d.conv_title,
      messageCount: msgs.length,
      messages: msgs.map((m) => ({
        messageId: m.message_id,
        question: m.question,
        answer: m.answer,
        mode: m.mode,
        status: m.result_status,
        refs: (m.reference_contents || []).length,
        images: (m.images || []).length,
        videos: (m.videos || []).length,
        apps: (m.apps || []).length,
      })),
    });
    break;
  }

  case 'abstract': {
    const r = await getMomentAbstracts({ auth, ids: pos[1] || '', timeoutMs: TIMEOUT });
    out(r.ok ? { ok: true, data: r.json?.data ?? r.json } : { ok: false, error: r.error, status: r.status });
    if (!r.ok) process.exit(1);
    break;
  }

  case 'video': {
    const r = await getVideoResources({ auth, videoIds: pos[1] || '', timeoutMs: TIMEOUT });
    out(r.ok ? { ok: true, data: r.json?.data ?? r.json } : { ok: false, error: r.error, status: r.status });
    if (!r.ok) process.exit(1);
    break;
  }

  case 'guide': {
    const r = await getSearchGuide({ auth, conversationId: pos[1] || '', timeoutMs: TIMEOUT });
    out(r.ok ? { ok: true, data: r.json?.data ?? r.json } : { ok: false, error: r.error, status: r.status });
    if (!r.ok) process.exit(1);
    break;
  }

  default:
    out({ ok: false, error: 'unknown_command', cmd, hint: '跑 `node scripts/cli.mjs --help`' });
    process.exit(1);
}