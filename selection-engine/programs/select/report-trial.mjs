// report-trial.mjs — 报告渲染：专利初筛、本周动作、精铺方案与精铺试水清单
import {isMissing} from './rules.mjs';
import {
  ACTION_LABELS,
  PENDING,
  actionOf,
  cell,
  exitRulesLine,
  fieldOf,
  idOf,
  numOf,
  oneLine,
  stageOf,
  table,
  textOf,
  truncate,
} from './report-common.mjs';

export function renderReportTrial({report, m, push, labels, usd}) {
  // 专利初筛（2026-11-30）：免费关键词级，只列有命中的品。
  // 口径写在标题下第一句：命中不证明侵权，0 命中不证明安全；图搜只对入围品做。
  // 只在真跑过（attempted>0）时渲染；源不可用/部分失败单独一行，不逐个品刷屏。
  // 位置按任务约定：分层清单之后、精铺试水清单之前。
  const patentScreen = report.patentScreen;
  if (patentScreen?.enabled === true && (numOf(patentScreen.attempted) ?? 0) > 0) {
    push('## 专利初筛（关键词级）', '');
    const screened = numOf(patentScreen.screened) ?? 0;
    const attempted = numOf(patentScreen.attempted) ?? 0;
    push(
      screened > 0
        ? `关键词级初筛，覆盖 ${screened} 个品（主词去重后 ${attempted} 个词）；命中不证明侵权，0 命中不证明安全；外观图搜只对入围品做。`
        : `关键词级初筛：${attempted} 个主词都没拿到结果，本轮等于没查；没查的品不能当"没问题"。`,
      '',
    );
    // 官方源核对（2026-12-01）：只列真查过的词，官方返回申请人/公开号/日期
    if (report.patentScreen?.officialLookups > 0) {
      push(
        `官方源核对：查了 ${report.patentScreen.officialLookups} 个词、命中 ${report.patentScreen.officialHits} 个（60 额度/次）。` +
          '官方源同样只覆盖标题命中，换个叫法就打不到。',
        '',
      );
    } else {
      push(
        '官方源核对：**本轮没开**（`--patent-keyword-lookups=N`，60 额度/次）。上面只有免费源的结果，别当已核实。',
        '',
      );
    }
    const hitRows = (report.candidates ?? []).filter(
      (c) => c?.patentScreen?.ok === true && (numOf(c.patentScreen.total) ?? 0) > 0,
    );
    if (hitRows.length) {
      push(
        table(
          [labels.id ?? '编号', '关键词', '命中数', '最近公开号', '标题截断', '日期'],
          hitRows.map((c) => {
            const top = (c.patentScreen.items ?? [])[0] ?? {};
            return [
              idOf(c),
              cell(c.patentScreen.keyword, PENDING),
              cell(c.patentScreen.total),
              cell(top.pubNo, PENDING),
              truncate(top.title ?? '', 30) || PENDING,
              cell(top.date, PENDING),
            ];
          }),
        ),
        '',
      );
    } else if (screened > 0) {
      push('已查的关键词里没有命中（0 命中只代表关键词没撞上，不代表不侵权）。', '');
    }
    if (patentScreen.ok !== true) {
      const reason = oneLine(patentScreen.note ?? '原因没记录');
      push(`- ${/^专利初筛源不可用/.test(reason) ? reason : `源不可用：${reason}`}；没查的品不能当"没问题"。`, '');
    } else if ((numOf(patentScreen.failed) ?? 0) > 0) {
      push(`- ${patentScreen.failed} 个关键词没查成：${oneLine(patentScreen.note ?? '原因没记录')}`, '');
    }
    push(
      '口径：只查美国外观设计（design），关键词最多取前两个词；免费源不返回法律状态，命中等级只用于排序复核，永远不给 high——high 只能来自外观图搜。',
      '',
    );
  }

  // 本周动作（2026-11-30）：组合视图给的动作，由台账状态与规则算出来，不是本报告的判断。
  // 没启用时整段明说，不报错、不留空标题。
  push('## 本周动作', '');
  if (!Array.isArray(report.portfolio)) {
    push('本轮未启用组合视图（加 --portfolio 才有）。', '');
  } else {
    const portfolio = report.portfolio.filter((x) => x && typeof x === 'object');
    if (!portfolio.length) {
      push('本轮无。', '');
    } else {
      push(
        table(
          ['品', '阶段', '动作', '触发原因', '退出线', '下次复核'],
          portfolio.map((x) => {
            const action = actionOf(x);
            const id = idOf(x);
            const title = textOf(x.title);
            return [
              title ? `${id} · ${truncate(title, 30)}` : id,
              stageOf(x),
              action?.kind ? ACTION_LABELS[action.kind] : PENDING,
              action?.reason ? oneLine(action.reason) : PENDING,
              exitRulesLine(fieldOf(x, 'exitRules')),
              textOf(x.nextReview) ?? PENDING,
            ];
          }),
        ),
        '',
      );
    }
    push('这些动作由台账状态与规则算出来，不是人工判断；缺数据的标"待核"。', '');
  }

  // 精铺方案（2026-11-30）：垂类由程序自动选，人在结果上审。先给"为什么选它"，再给三档。
  if (m.settings?.spread && report.vertical?.enabled) {
    const v = report.vertical;
    push('## 精铺方案（自动选题）', '');
    if (v.chosen) {
      push(
        `垂类：**${v.chosen}**（${v.categories ?? '?'} 个细分类目${v.score !== null && v.score !== undefined ? `，分数 ${v.score}` : ''}）——${(v.reasons ?? []).join('；')}。`,
        '',
      );
      const alts = (v.alternates ?? []).filter((a) => (a.key ?? a.seed) !== v.chosen);
      if (alts.length)
        push(
          `没选的备选：${alts.map((a) => `${a.key ?? a.seed}（${a.categories ?? '?'} 类${a.score !== undefined && a.score !== null ? `，${a.score}` : ''}）`).join('、')}。`,
          '',
        );
    } else {
      push(`没有哪个垂类凑够类目（${v.note ?? '原因没记录'}）：本轮退回跨类目取品，结果只当候选看。`, '');
    }
    const tp = report.trialPlan;
    if (tp) {
      push(
        `分档（单 SKU 首单上限 $${tp.capitalCapUsd}）：主力 ${tp.main.length} 个（余量 ≥15pt）、试款 ${tp.trial.length} 个（10–15pt）、观察 ${tp.watch.length} 个；目标 ${tp.target} 个${tp.shortfall ? `，差 ${tp.shortfall} 个` : '，够了'}。`,
        '',
      );
      const basisLabel = (b) =>
        ({'same-offer': '同款报价', 'similar-estimate': '相似品估算'})[String(b)] ?? (b ? String(b) : '待核');
      const rows = [
        ...tp.main.map((x) => [
          '主力',
          x.id,
          x.market,
          `${x.gapPt ?? '待核'}pt`,
          usd(x.capitalUsd),
          basisLabel(x.costBasis),
          '余量够、首单在上限内',
        ]),
        ...tp.trial.map((x) => [
          '试款',
          x.id,
          x.market,
          `${x.gapPt ?? '待核'}pt`,
          usd(x.capitalUsd),
          basisLabel(x.costBasis),
          '余量 10–15pt，先小量试',
        ]),
        ...tp.watch.map((x) => [
          '观察',
          x.id,
          x.market,
          `${x.gapPt ?? '待核'}pt`,
          '待核',
          basisLabel(x.costBasis),
          x.reason ?? '不够档',
        ]),
      ];
      if (rows.length) push(table(['档位', labels.id, '细分类目', '余量', '首单', '成本口径', '说明'], rows), '');
      // 2026-12-01：两种成本口径混在一张表里比毛利是错的，先把话说明白
      if (rows.some((r) => r[5] === '相似品估算')) {
        push(
          '> 成本口径：「同款报价」是 1688 真报价；「相似品估算」拿相似品价格推算，毛利会偏乐观——同一个数不能跟同款报价直接比。',
          '',
        );
      }
      if (tp.note) push(tp.note, '');
    }
  }

  // 精铺试水清单（2026-11-30）：精铺模式一次出一批，不逐品查专利，只报到岸成本与试水预算。
  // 2026-11-30 修：清单只放"达到试水线"的品（成本算得出、毛利为正、广告余量 ≥0），
  // 打不正/算不出的不进来，单列原因——不能一边推荐一边说别碰。
  if (m.settings?.spread) {
    const rowsAll = (report.finalists ?? []).filter((c) => c.econ?.status === 'ok' && !isMissing(c.econ.landedCost));
    const readyOf = (c) => (c.trial ? c.trial.ready === true : true);
    const rows = rowsAll.filter(readyOf);
    const blocked = rowsAll.filter((c) => !readyOf(c));
    // 起订量判定（2026-11-30）：1688 报价里带 min_order_quantity，拿不到就写"待核"，不默认一件起订。
    const fitLabel = (fit) => {
      if (!fit || fit.verdict === 'unknown') return PENDING;
      if (fit.verdict === 'fits') return '可小单';
      if (fit.verdict === 'negotiate') return `需谈 ${fit.multiple ?? '?'}×`;
      if (fit.verdict === 'bulk-only') return `整批 ${fit.multiple ?? '?'}×`;
      return PENDING;
    };
    push('## 精铺试水清单（一批，按首批整包数算）', '');
    if (rows.length) {
      push(
        table(
          [
            '细分类目',
            labels.id,
            '品型',
            '售价',
            '整包到岸',
            '成本口径',
            '起订',
            '试水预算',
            '毛利率',
            '每单广告',
            '余量',
            '近14天',
          ],
          rows.map((c) => [
            c.market,
            c.id,
            cell(c.productType),
            usd(c.price),
            usd(c.econ.landedCost),
            c.econ.costBasis === 'similar-estimate' ? '相似品估算' : '同款',
            fitLabel(c.supplyFit),
            // 到岸成本是整包价（2026-11-30 与 capital-cycle 对齐）：必须乘整包数，
            // 乘散件数会把多件装的首批预算放大 itemsPerPackage 倍（6 件装 = 放大 6 倍）。
            usd(
              c.econ.landedCost *
                (Number.isInteger(c.packagesWanted) && c.packagesWanted > 0
                  ? c.packagesWanted
                  : (m.settings.qty ?? 150)),
            ),
            `${cell(c.econ.marginPct)}%`,
            usd(c.econ.adCostPerOrder),
            `${cell(c.econ.gapPt)}pt`,
            c.salesTrend?.ok ? `${c.salesTrend.pct > 0 ? '+' : ''}${c.salesTrend.pct}%` : '缺',
          ]),
        ),
        '',
      );
      push(
        `试水预算 = 整包到岸价 × 整包数；整包数 = floor(${m.settings.qty ?? 150} 件 ÷ 每包件数)，单件装就是 ${m.settings.qty ?? 150} 包。起订 = 1688 报价的起订量 ÷ 试水整包数：可小单 ≤1 倍、需谈 1–3 倍、整批 >3 倍，拿不到就"待核"。不含广告费、平台月租与退货损耗。标“相似品估算”的成本是同类报价，不是同款，上架前必须拿样核；标“同款”的也仍要拿样比对。`,
        '',
      );
    } else {
      push('这一轮没有算出到岸成本的品：看下面的候选，或换一批方向词重跑。', '');
    }
    // 没进试水的：只报原因与数量，逐品明细还在分层清单/JSON 里
    const cautious = rows.filter((c) => c.trial?.caution);
    if (cautious.length) {
      push(
        `其中 ${cautious.length} 个是"勉强打平"（余量 0 到 -5pt），可以小试但要盯 ACOS：${cautious.map((c) => c.id).join('、')}。`,
        '',
      );
    }
    if (blocked.length) {
      const byReason = new Map();
      for (const c of blocked) {
        const r = c.trial?.reason ?? '没判';
        byReason.set(r, (byReason.get(r) ?? 0) + 1);
      }
      push(
        `深挖 ${rowsAll.length} 个，达到试水线 ${rows.length} 个；没进 ${blocked.length} 个：` +
          [...byReason.entries()].map(([r, n]) => `${r} ${n} 个`).join('；') +
          '。没进试水不是判死刑：成本没算出来的补报价，打不正的换定价或换品。',
        '',
      );
    }
    const target = Number(m.settings.deep) || 0;
    if (target && rows.length < target) {
      push(
        `本轮只凑到 ${rows.length} 个能试（目标 ${target} 个）：类目池或合格品不够，加方向词/放宽条件再跑，别拿打不正的凑数。`,
        '',
      );
    }
  }
}
