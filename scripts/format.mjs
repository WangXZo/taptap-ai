// 提问格式规范化（纯函数，便于单独测试）
//
// 业务约定：TapTap AI 的提问格式是「游戏名 + 问题」，
// 且游戏名尽量用全称「植物大战僵尸2」而不是简称「PVZ2」。
// 这个模块只负责把用户口语化的输入整理成符合约定的问句，
// 不做任何 IO、不发请求，所以可以放心 import 来测试。

/** 游戏全称（唯一真相，改这里就全改） */
export const GAME_FULL = '植物大战僵尸2';

/**
 * 把问题规范成「植物大战僵尸2 + 问题」
 *
 * 规则（按顺序，先命中先返回）：
 *   1. 已经以全称开头 → 原样返回（只去掉首尾空白）
 *   2. 开头是 PVZ2 / PVZ 2 / 植物大战僵尸 2 / 植物大战僵尸 → 替换成全称
 *   3. 其它 → 前面补全称
 *
 * 注意第 2 条的 `植物大战僵尸\s*2?` 同时覆盖「植物大战僵尸」无数字的情形，
 * 因为用户在口语里经常漏掉「2」。
 *
 * @param {string} raw 用户原始输入
 * @returns {string} 规范化后的问句
 */
export function normalizeQuestion(raw) {
  const q = String(raw || '').trim();
  if (!q) return q;
  if (q.startsWith(GAME_FULL)) return q;
  const m = q.match(/^(pvz\s*2|植物大战僵尸\s*2?)[\s:：\-—]*/i);
  if (m) return GAME_FULL + q.slice(m[0].length);
  return GAME_FULL + q;
}