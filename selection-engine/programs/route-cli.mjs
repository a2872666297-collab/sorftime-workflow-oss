// route-cli.mjs — route 命令行入口（main/executePlan）（从 route.mjs 按职责拆出；直接运行守卫留在 route.mjs）

import {profileLine, loadProfileFile, saveProfileFile} from './seller-profile.mjs';
import {BLOCK_LABELS, HELP} from './route-language.mjs';
import {extractCompareTable, resumeWorkflowGraph, runWorkflowGraph} from './route-graph.mjs';
import {makeStepRunner, plan} from './route-plan.mjs';
import {renderBalance, renderPlan, renderStopGuidance} from './route-render.mjs';

/** CLI：默认只出计划（不花积分）；加 --run 才真跑 */
export async function main(argv = process.argv.slice(2)) {
  const {parseArgs} = await import('./shared.mjs');
  const args = parseArgs(argv);
  if (args.help) {
    const lines = [HELP.title, '', ...HELP.usage, '', '支持的问法：'];
    for (const s of HELP.supported) lines.push(`- ${s}`);
    lines.push('', '限制：');
    for (const s of HELP.limits) lines.push(`- ${s}`);
    console.log(lines.join('\n'));
    return null;
  }
  const utterance = argv.filter((a) => !a.startsWith('--')).join(' ');
  const savedProfile = loadProfileFile();

  // 主路径（2026-12-02）：理解归大模型，这里只收结构化 ask 并校验。见 docs/ask-schema.md。
  if (args.ask) {
    const {loadAsk, validateAsk} = await import('./ask.mjs');
    const {planFromAsk} = await import('./plan.mjs');
    const raw = loadAsk(String(args.ask));
    const v = validateAsk(raw);
    if (!v.ok) {
      console.error('[route] ask 不合法，没跑：');
      for (const e of v.errors) console.error(`  - ${e}`);
      console.error('  契约见 docs/ask-schema.md；能跑什么：node selection-engine/programs/run.mjs --menu');
      process.exitCode = 2;
      return null;
    }
    const p = planFromAsk(v.ask, {savedProfile, source: `ask.json`});
    console.log(`[route] ${profileLine(p.profileResolved)}`);
    // 三种"听不懂"的后两种：做不到 / 有两种理解。都不许硬跑。
    if (p.blocked) {
      if (p.blocked.kind === 'unsupported') {
        console.log('**这个做不到。**');
        console.log(`- 你要的：${p.blocked.what}`);
        if (p.blocked.why) console.log(`- 为什么：${p.blocked.why}`);
        console.log('- 目录里没有对应环节。硬套一个像的只会给你一份没用的报告，所以停在这儿。');
      } else {
        console.log('**这句话有两种理解，先确认一种再跑：**');
        p.blocked.options.forEach((o, i) => console.log(`${i + 1}. ${o.label}`));
        console.log('（把选中的那种写成 stages 再给我）');
      }
      console.log('\n[route] 没跑，没花积分。');
      return p;
    }
    console.log('**这份计划来自 ask.json（大模型理解 + 程序校验）**');
    if (v.ask.wants?.count) console.log(`- 你要 ${v.ask.wants.count} 个：跑完会对着这个数报缺口，不够就说不够`);
    if (v.ask.assumptions?.length) console.log(`- 假设：${v.ask.assumptions.join('；')}`);
    console.log(renderPlan(p));
    if (!args.run) {
      console.log('\n[route] 只出计划，没花积分。确认后加 --run 执行。');
      return p;
    }
    return executePlan(p, args);
  }

  const p = plan(utterance, {...args, savedProfile});
  if (args.remember) {
    const saved = saveProfileFile(p.profile);
    console.log(`[route] 画像已记住：${JSON.stringify(saved)}`);
  }
  console.log(`[route] ${profileLine(p.profileResolved)}`);
  console.log('[route] ⚠️ 低置信度：下面这份计划是**关键词猜的**，不是理解。');
  console.log(
    '   它只认写死的词表（"测品"不在表里就会被带到别处）。正式跑请用 --ask=<ask.json>，格式见 docs/ask-schema.md。',
  );
  console.log(renderPlan(p));
  if (!args.run) {
    console.log('\n[route] 只出计划，没花积分。确认后加 --run 执行。');
    return p;
  }
  return executePlan(p, args);
}
/** 执行已确认的计划：--ask 与关键词兜底共用同一条执行链 */
export async function executePlan(p, args) {
  const {main: runMain} = await import('./run.mjs');
  const skipped = [];
  const {stats: budgetStats} = await import('../platforms/core/budget.mjs');
  const runner = makeStepRunner({
    skipped,
    calls: () => Number(budgetStats?.().calls) || 0,
    log: (msg) => console.log(msg),
    run: async (_step, stepArgs) => runMain(stepArgs),
  });
  let balanceBefore = null;
  try {
    const {fetchCreditLeft} = await import('../platforms/core/usage.mjs');
    balanceBefore = (await fetchCreditLeft())?.creditLeft ?? null;
    console.log(`[route] 跑前余额 ${balanceBefore}`);
  } catch (err) {
    console.log(`[route] 跑前余额没取到：${String(err?.message ?? err).slice(0, 50)}`);
  }
  const approveCredits = Boolean(
    args['approve-credits'] || args.approve || process.env.SORFTIME_APPROVE_CREDITS === '1',
  );
  const chain = args.resume
    ? await resumeWorkflowGraph(
        p,
        String(args.resume),
        {approved: !args.reject, actor: 'seller', note: args.note ?? null},
        {runner, persist: true},
      )
    : await runWorkflowGraph(p, {runner, approveCredits, persist: true});
  if (chain.status === 'waiting_approval') {
    const apr = chain.state?.pendingApproval;
    console.log(`[route] ⏸️ 流程已暂停等待人工批准（runId=${chain.runId}）：${apr?.reason ?? '高消耗操作'}`);
    console.log(`[route] 检查点已保存：${chain.checkpointFile}`);
    console.log(
      `[route] 批准继续：重跑命令并加上 --resume=${chain.runId} --approve；取消：--resume=${chain.runId} --reject`,
    );
    return {...p, runId: chain.runId, status: 'waiting_approval', checkpointFile: chain.checkpointFile};
  }
  let balanceAfter = null;
  try {
    const {fetchCreditLeft} = await import('../platforms/core/usage.mjs');
    balanceAfter = (await fetchCreditLeft())?.creditLeft ?? null;
  } catch {
    /* 取不到就不报，不影响结论 */
  }
  if (skipped.length) console.log(`[route] 跳过了 ${skipped.length} 步（缺参数，不是失败）`);
  if (chain.ran.length) console.log(`[route] 跑了 ${chain.ran.length} 个环节：${chain.ran.join(' → ')}`);
  else console.log('[route] ⚠️ 一步都没真跑（缺参数或报错），下面没有可用的结论。');
  const stopStep = chain.stopped ? chain.results.at(-1)?.step : p.steps[0];
  const guidance = renderStopGuidance(chain, {
    command: `run.mjs ${stopStep?.stage?.num ?? p.steps[0].stage.num} --id=<ASIN>`,
    platform: p.profile.platform,
  });
  console.log('');
  console.log(guidance);
  console.log('');
  console.log(renderBalance(balanceBefore, balanceAfter));
  // 合并结论（2026-12-08）：各步的结果由程序合起来——对得上的摆一起、对不上的单列、不下推荐强度。
  // 以前这一步没有：执行器只把每步的结论标签列一遍，"把选品说的和趋势说的放在一起"全靠大模型在对话里现写。
  let synth = null;
  const {shanghaiDay} = await import('./shared.mjs');
  const day = shanghaiDay();
  try {
    const {synthesize} = await import('./synthesis.mjs');
    synth = synthesize({plan: p, chain, day, blockLabels: BLOCK_LABELS});
  } catch (err) {
    console.log(`[route] 合并结论没写成：${String(err?.message ?? err).slice(0, 80)}`);
  }
  // 落盘：卖家可以把这份清单转给运营照着改
  try {
    const {mkdirSync, writeFileSync} = await import('node:fs');
    const {resolve} = await import('node:path');
    const dir = resolve('out/route', day);
    mkdirSync(dir, {recursive: true});
    const file = resolve(
      dir,
      `${chain.stopped ? 'fix-list' : chain.ran.length ? 'passed' : 'nothing-ran'}-${p.intent.id ?? 'task'}.md`,
    );
    writeFileSync(file, `# 这轮跑完该做什么\n\n${guidance}\n`);
    console.log(`[route] 清单已写入 ${file}`);
    if (synth) {
      const {renderSynthesis} = await import('./synthesis.mjs');
      const base = resolve(dir, `summary-${p.intent.id ?? 'task'}`);
      writeFileSync(`${base}.md`, `${renderSynthesis(synth)}\n`);
      writeFileSync(`${base}.json`, `${JSON.stringify(synth, null, 1)}\n`);
      console.log(`[route] 合并结论已写入 ${base}.md`);
    }
    // 对比模式额外导出一张干净的表格，方便直接贴群
    if (p.compareIds?.length >= 2) {
      const table = extractCompareTable(guidance) ?? '';
      if (table) {
        const cmpFile = resolve(dir, `compare-${p.compareIds.length}品-${shanghaiDay()}.md`);
        writeFileSync(
          cmpFile,
          `# 对比表（${p.compareIds.join(' vs ')}）\n\n${table.replace(/^\*\*对比表：\*\*\n?/, '').trim()}\n\n> 口径不同不硬比：价格带、评论基数、上架时间都不一样。\n`,
        );
        console.log(`[route] 对比表已单独导出 ${cmpFile}`);
      }
    }
  } catch (err) {
    console.log(`[route] 清单没写成：${String(err?.message ?? err).slice(0, 60)}`);
  }
  return p;
}
