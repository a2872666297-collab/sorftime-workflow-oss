// menu.mjs — 能力菜单：从 workflows.json 现生成给大模型看的最短清单
//
// 为什么要有它（2026-12-02）：路由该由大模型理解，但大模型得先知道"这儿能干什么"。
// 手写菜单必然漂移（presets.mjs 的"≤$20"写成 15–20 就是前科），所以菜单只能从目录生成。
// 每条只留四样：编号 / 名字 / 它回答什么问题 / 它要什么输入——足够判断"这句话该跑哪个"，
// 不塞参数与预设细节（那些用 run.mjs --list 或 docs 现查）。
import {loadCatalog} from './catalog.mjs';

/** 菜单一行：编号. 名字｜答：<question>｜要：<input> */
export function menuLine(stage) {
  return `${stage.num}. ${stage.name}｜答：${stage.question}｜要：${stage.input}`;
}

/**
 * 生成菜单行。question / input 缺一条就抛错——目录退化了，菜单不能跟着退化。
 * @returns {string[]}
 */
export function menuLines(doc = loadCatalog()) {
  const stages = [...(doc?.stages ?? [])].sort((a, b) => a.num - b.num);
  if (!stages.length) throw new Error('workflows.json 没有 stages，生成不了菜单');
  const broken = stages.filter((s) => !s.question || !s.input).map((s) => s.num ?? s.key);
  if (broken.length) {
    throw new Error(
      `菜单生成失败：环节 ${broken.join('、')} 缺 question 或 input（workflows.json 要补齐，否则模型只能靠猜）`,
    );
  }
  return stages.map(menuLine);
}

/** 带头的完整菜单 */
export function renderMenu(doc = loadCatalog()) {
  const hints = (doc?.dataSurfaces ?? []).filter((x) => x.menuHint);
  return [
    '环节菜单（理解卖家的话：先看"答"这一列跟他问的对不对得上，把编号和参数写进 ask.json；本菜单由 workflows.json 生成，不要手改）',
    ...menuLines(doc),
    '',
    ...(hints.length
      ? ['数据面补充（不占环节号，可以直接跑）：', ...hints.map((x) => `${x.name}｜${x.menuHint}`), '']
      : []),
    '参数与预设：node selection-engine/programs/run.mjs --list',
    '契约与示例：docs/ask-schema.md',
  ].join('\n');
}
