// 端到端测试：真实发起一次 TapTap AI 提问并取回答案
//
// 运行：node scripts/test-ask.mjs ["植物大战僵尸2戴夫杯怎么玩"]
//
// ⚠️ 会在 TapTap 侧真实创建一条会话（这是提问接口的固有行为，无法只读验证）。
//    需要：opencli doctor 绿 + Chrome 已登录 sight.taptap.cn。
//
// 这个测试的价值在于覆盖三层：
//   1. opencli 调用链能跑通（spawn + 文件 fd 绕沙盒管道限制）
//   2. 页面内 fetch 能通过鉴权（httpOnly cookie 由浏览器自动带上）
//   3. SSE 增量文本能正确拼接成完整答案

import { openSession, closeSession, askFull } from './page-ask.mjs';

const SESSION = process.env.TAPTAP_AI_TEST_SESSION || 'taptap-ai-test';
const QUESTION = process.argv[2] || '植物大战僵尸2戴夫杯怎么玩';

const fail = (msg) => {
  console.error('FAIL: ' + msg);
  process.exit(1);
};

const opened = openSession(SESSION);
console.log('open:', JSON.stringify(opened));
if (!opened.ok) fail('打开浏览器会话失败: ' + opened.error);

let r;
try {
  r = await askFull({
    session: SESSION,
    question: QUESTION,
    timeoutMs: 120000,
    pollMs: 1500,
    onProgress: (p) => console.log(`  ... ${p.events} events, ${p.chars} chars`),
  });
} finally {
  closeSession(SESSION);
}

if (!r.ok) fail('提问失败: ' + r.error);

console.log('\n--- 结果 ---');
console.log('convId  :', r.convId);
console.log('事件数  :', r.events);
console.log('耗时    :', (r.elapsedMs / 1000).toFixed(1), 's');
console.log('答案长度:', r.text.length);

if (!r.convId) fail('没有拿到 convId');
if (!r.events) fail('没有收到任何 SSE 事件');
if (r.text.length < 100) fail('答案过短，可能拼接有问题: ' + r.text.length);
if (r.timedOut) fail('超时未拿到完整答案');

console.log('\n--- 答案前 300 字 ---');
console.log(r.text.slice(0, 300));
console.log('\nPASS');
