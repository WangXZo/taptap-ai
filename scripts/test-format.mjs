// 提问格式规范化测试
//
// 运行：node scripts/test-format.mjs
//
// 「游戏名 + 问题、游戏名用全称」是 TapTap AI 的提问约定，
// 这里锁死各种口语输入 → 实际发出问句的映射，防止有人改坏前缀逻辑。

import { normalizeQuestion, GAME_FULL } from './format.mjs';

const cases = [
  // [输入, 期望输出]
  ['戴夫杯怎么玩', '植物大战僵尸2戴夫杯怎么玩'],
  ['PVZ2戴夫杯玩法', '植物大战僵尸2戴夫杯玩法'],
  ['pvz2 戴夫杯玩法', '植物大战僵尸2戴夫杯玩法'],
  ['pvz 2 戴夫杯玩法', '植物大战僵尸2戴夫杯玩法'],
  ['植物大战僵尸2戴夫杯玩法', '植物大战僵尸2戴夫杯玩法'],
  ['植物大战僵尸 2 戴夫杯玩法', '植物大战僵尸2戴夫杯玩法'],
  ['植物大战僵尸戴夫杯怎么玩', '植物大战僵尸2戴夫杯怎么玩'],
  ['植物大战僵尸2糯米天师免费送', '植物大战僵尸2糯米天师免费送'],
  ['  戴夫杯  ', '植物大战僵尸2戴夫杯'],
];

let pass = 0;
const fails = [];

for (const [input, expect] of cases) {
  const got = normalizeQuestion(input);
  if (got === expect) {
    pass++;
    console.log(`OK   ${JSON.stringify(input).padEnd(30)} -> ${got}`);
  } else {
    fails.push([input, expect, got]);
    console.log(`FAIL ${JSON.stringify(input).padEnd(30)} -> ${got}   期望: ${expect}`);
  }
}

// 边界：空输入不应崩
const empty = normalizeQuestion('');
const emptyOk = empty === '';
if (emptyOk) pass++;
else fails.push(['(空串)', '', empty]);

// 不变量：输出必须以全称开头
for (const [input] of cases) {
  const got = normalizeQuestion(input);
  if (!got.startsWith(GAME_FULL)) {
    fails.push([input, `以 ${GAME_FULL} 开头`, got]);
  } else {
    pass++;
  }
}

console.log(`\n${pass}/${cases.length * 2 + 1} 通过`);
if (fails.length) {
  console.log('\n失败项:');
  for (const f of fails) console.log('  ', JSON.stringify(f));
  process.exit(1);
}
console.log('全部通过');
