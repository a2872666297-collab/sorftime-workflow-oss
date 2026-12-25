// legal-review-report.mjs — 法律审核材料 Markdown 渲染与结构确认清单（2026-12-18 由 legal-review.mjs 按 F-008 拆分，逐字保留原渲染口径）。
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const REPO = path.resolve(HERE, '..', '..');

export async function renderLegalReviewMarkdown(input) {
  const {ASIN, cand, brand, candRun} = input;
  const {DEPTH, expandedCount, charts, utilityHits} = input;
  const {cacheDir, guardedCall} = input;
  const L = [];
  L.push(`# 法律审核准备材料 · ${ASIN}`, '');
  L.push('> 这不是律师意见，也不是侵权/不侵权结论。这是把证据、权利要求文字比对和缺口整理出来，供律师审核。', '');
  L.push(`- 商品：${cand.title ?? ''}`);
  L.push(`- 品牌：${brand ?? '未提供'}`);
  L.push(`- 类目：${cand.market ?? ''}｜售价：$${cand.price ?? '?'}`);
  L.push(`- 候选来源：${candRun}`);
  L.push(
    `- 调查深度：${DEPTH.label}（${DEPTH.key}）${expandedCount ? `；并入同义词/相关词命中 ${expandedCount} 件` : ''}`,
  );
  pushLegalOverview(L, input);
  pushDesignReviewSection(L, input);
  pushUtilityReviewSection(L, input);
  // max：主词命中里没做权利要求对照的，也逐件核法律状态（写缓存，2b 表直接读）
  if (DEPTH.statusAll && guardedCall) {
    await refreshUnchartedUtilityDetails({guardedCall, charts, utilityHits, cacheDir});
  }
  pushUtilityHitTable(L, input);
  pushTrademarkSection(L, input);
  L.push('', '## 4. 需要律师回答的问题', '');
  L.push('- 上面的独立权利要求，按商品实际结构逐项读，哪些特征缺失、哪些是等同替换？');
  L.push('- 外观命中里未确认/复核为 B 的，与商品整体视觉效果是否近似？');
  L.push('- 商标：如果换自有品牌销售，还有没有需要避开的近似注册？');
  pushGapsSection(L, input);
  L.push('- 权利要求对照只用了商品标题词面，没有实物拆解或结构照片。');
  L.push('- 没有做等同原则、审查历史禁反言、现有技术抗辩分析。');
  L.push('- 没有覆盖版权、外观设计以外的非专利商标/商业外观。');
  return `${L.join('\n')}\n`;
}

function pushLegalOverview(L, input) {
  const {designHits, charts, utilityHits, relevance, pick, trademark, classifyLegalStatus} = input;
  L.push('', '## 0. 速览', '');
  {
    const cCount = designHits.filter((d) => d.confirmed && d.grade === 'C').length;
    const unconfirmed = designHits.filter((d) => !(d.confirmed && d.grade === 'C')).map((d) => d.no);
    const withDetail = charts.filter((c) => c.detail?.legal_bucket);
    const buckets = withDetail.reduce(
      (m, c) => ((m[c.detail.legal_bucket] = (m[c.detail.legal_bucket] ?? 0) + 1), m),
      {},
    );
    const maxOverlap = Math.max(0, ...charts.flatMap((c) => c.chart.map((x) => x.overlap ?? 0)));
    const conflicts = withDetail.filter((c) => c.detail.status_conflict).map((c) => c.no);
    // 2026-12-18 复核修：同轮已核实的状态（statusFromRound）单独汇总，不再与“法律状态未核”并存；
    // 已有详情（legal_bucket）的不重复计进同轮核实。
    const detailNoSet = new Set(withDetail.map((c) => c.no));
    const roundStatuses = [...utilityHits.values()].filter((h) => h.statusFromRound && !detailNoSet.has(h.no));
    const roundBuckets = roundStatuses.reduce(
      (m, h) => ((m[h.statusFromRound] = (m[h.statusFromRound] ?? 0) + 1), m),
      {},
    );
    const roundText = Object.entries(roundBuckets)
      .map(([k, v]) => `${k} ${v}`)
      .join('，');
    const uncoveredCount = Math.max(0, utilityHits.size - withDetail.length - roundStatuses.length);
    const dBuckets = designHits
      .map((d) => (d.detail ? classifyLegalStatus(d.detail.legal_status).bucket : '未核'))
      .reduce((m, b) => ((m[b] = (m[b] ?? 0) + 1), m), {});
    L.push(
      `- 外观：${designHits.length} 件命中，已确认错配（C）${cCount} 件${unconfirmed.length ? `；未闭合：${unconfirmed.join('、')}` : ''}；法律状态：${Object.entries(
        dBuckets,
      )
        .map(([k, v]) => `${k} ${v}`)
        .join('，')}`,
    );
    if (relevance)
      L.push(
        `- 同轮关键词相关性（AI 读标题，非律师判断）：判定 ${relevance.judged ?? '缺'} 条（同品 ${relevance.same ?? 0} / 相关 ${relevance.related ?? 0} / 无关 ${relevance.unrelated ?? 0}）；本表只列 same/related`,
      );
    if (pick?.ftoTriage)
      L.push(`- 同轮 FTO triage：${pick.ftoTriage.result ?? '缺'} — ${pick.ftoTriage.reason ?? '缺'}`);
    L.push(
      `- 发明/实用：关键词命中 ${utilityHits.size} 件；取到详情 ${withDetail.length} 件${
        withDetail.length
          ? `（法律状态：${Object.entries(buckets)
              .map(([k, v]) => `${k} ${v}`)
              .join('，')}${roundText ? `；同轮官方核实：${roundText}` : ''}${
              uncoveredCount > 0 ? `；其余 ${uncoveredCount} 件未核` : ''
            }）`
          : roundText
            ? `（本次未另取详情；同轮官方核实：${roundText}${
                uncoveredCount > 0 ? `；其余 ${uncoveredCount} 件未核` : ''
              }）`
            : '（法律状态未核）'
      }；独立权利要求逐特征词面核对最高重合 ${Math.round(maxOverlap * 100)}%${conflicts.length ? `；⚠ 状态与预估到期日矛盾：${conflicts.join('、')}（需复核）` : ''}`,
    );
    L.push(
      `- 商标：${trademark ? `列表品牌 ${trademark.brand}，在册命中 ${trademark.liveCount} 条${trademark.exactLive?.length ? '（同名在册）' : ''}` : '未查'}`,
    );
    L.push('- 结论：这是给律师审的材料，不是"没风险"的结论；缺口见第 5 节。');
  }
}

function pushDesignReviewSection(L, input) {
  const {designHits, visionApplied, classifyLegalStatus} = input;
  L.push('', '## 1. 外观专利（图搜命中）', '');
  if (designHits.length) {
    L.push('| 公告号 | 标题 | 法律状态 | 复核 | 已确认 | 附图（全部） |');
    L.push('| --- | --- | --- | --- | --- | --- |');
    for (const d of designHits) {
      const st = d.detail ? classifyLegalStatus(d.detail.legal_status) : null;
      const legal = st ? `${st.bucket}（${st.normalized}，原始值 ${d.detail.legal_status}）` : (d.status ?? '未核');
      const photos = d.detail?.photos?.length ? d.detail.photos : d.photo ? [d.photo] : [];
      const figs = photos.length ? photos.map((u, i) => `[${i + 1}](${u})`).join(' ') : '-';
      L.push(
        `| ${d.no} | ${String(d.title).replace(/\|/g, '/')} | ${legal} | ${d.grade ?? '未分级'} | ${d.confirmed ? '是' : '否'} | ${figs} |`,
      );
    }
  } else {
    L.push('没有外观命中记录。');
  }
  if (visionApplied.length)
    L.push(
      '',
      `> 外观分级来源：同轮桥接视觉复核（写入 ${visionApplied.join('、')}；C = 不同外观/错配，单遍复核，不是法律意见）。`,
      '',
    );
}

function pushUtilityReviewSection(L, input) {
  const {utilityHits, charts, searchedWith, queryError, utilityReview} = input;
  L.push('', '## 2. 发明/实用专利：关键词命中与权利要求对照', '');
  L.push(
    `关键词检索命中 ${utilityHits.size} 件（去重后）；取标题最相关的 ${charts.length} 件拉权利要求做词面核对。`,
    '',
  );
  if (searchedWith) L.push(`- 本次检索词（优化后）：\`${searchedWith}\``);
  if (queryError) L.push(`- 优化检索词调用失败：${queryError}（沿用旧关键词命中）`);
  if (!charts.length) L.push('没有可用的发明专利命中。');
  for (const c of charts) {
    L.push(`### ${c.no} · ${c.title}`, '');
    const legalLine = c.detail
      ? `法律状态：${c.detail.legal_bucket}（${c.detail.legal_normalized}，原始值 ${c.detail.legal_raw}）；预估到期：${c.detail.estimated_expiry_date ?? '未给'}；数据更新：${c.detail.data_updated_at ?? '未知'}${c.detail.status_conflict ? `；⚠ 状态=expired 但预估到期日仍在未来，需复核${c.detail.google_status ? `（Google Patents：${c.detail.google_status.ok ? c.detail.google_status.status : '没查到：' + c.detail.google_status.error}）` : ''}` : ''}`
      : c.statusFromRound
        ? `法律状态：本次未另取详情（同轮官方核实：${c.statusFromRound}）`
        : '法律状态：未核（没取到专利详情）';
    L.push(`- 申请人：${c.applicant || '未知'}｜公开日：${c.publicationDate || '未知'}｜${legalLine}`);
    if (!c.detail && c.statusFromRound)
      L.push(`- 同轮官方核实状态：${c.statusFromRound}（来自同轮 FTO 底稿核销口径，本材料未重新拉详情）`);
    L.push(
      `- 关键词命中相关度：标题词重合 ${Math.round((c.overlap ?? 0) * 100)}%；这只是检索相关度，是否与商品相关要律师按权利要求和实物判断`,
    );
    if (c.claimsSource) L.push(`- 权利要求来源：${c.claimsSource}`);
    if (utilityReview[c.no])
      L.push(`- 已有复核：${utilityReview[c.no].verdict}（${utilityReview[c.no].reviewer ?? '人工/模型'}）`);
    if (c.error) L.push(`- 权利要求没拉到：${c.error}`);
    if (!c.claimsAvailable) {
      L.push('');
      continue;
    }
    L.push(`- 权利要求：共 ${c.claimsCount} 条｜下表只做词面重合，不是侵权判断`, '');
    for (const ch of c.chart) {
      L.push(
        `**独立权利要求 ${ch.claimNo}（词面重合 ${ch.overlap === null ? '?' : Math.round(ch.overlap * 100) + '%'}）**`,
        '',
      );
      const brief = (arr, n = 5) =>
        arr
          .slice(0, n)
          .map((s) => String(s).slice(0, 120))
          .join('；') + (arr.length > n ? ` …（共 ${arr.length} 项）` : '');
      L.push(`- 标题里能对上的特征：${ch.matched.length ? brief(ch.matched) : '无'}`);
      L.push(`- 标题里没出现的特征（不代表产品没有，需看实物/拆解）：${ch.missing.length ? brief(ch.missing) : '无'}`);
      L.push('');
    }
  }
}

async function refreshUnchartedUtilityDetails({guardedCall, charts, utilityHits, cacheDir}) {
  const charted = new Set(charts.map((c) => c.no));
  for (const [no] of utilityHits) {
    if (charted.has(no)) continue;
    const cf = path.join(cacheDir, `${no}.json`);
    let have = false;
    try {
      have = Boolean(JSON.parse(fs.readFileSync(cf, 'utf8')).detail);
    } catch {
      /* 没缓存就当没有 */
    }
    if (have) continue;
    try {
      const res = await guardedCall('patent_request', {publication_no: no, refresh: true});
      const d = res?.data ?? res;
      if (d?.publication_no)
        fs.writeFileSync(cf, `${JSON.stringify({fetchedAt: new Date().toISOString(), detail: d}, null, 1)}\n`, 'utf8');
    } catch {
      /* 查不到就留未核 */
    }
  }
}

function pushUtilityHitTable(L, input) {
  const {utilityHits, charts, classifyLegalStatus} = input;
  // 关键词命中全清单：哪些核了、哪些没核，一眼看清
  L.push('## 2b. 关键词命中全清单（去重）', '');
  {
    const checked = new Map(charts.map((c) => [c.no, c]));
    const all = [...utilityHits.values()].sort((a, b) =>
      String(b.publicationDate).localeCompare(String(a.publicationDate)),
    );
    // 2026-12-18 复核修：只有真的取到法律状态详情才算“已核”；同轮官方核实的单列，不混进“未核”
    const detailCount = all.filter((h) => checked.get(h.no)?.detail?.legal_bucket).length;
    const claimsCount = charts.filter((c) => c.claimsAvailable).length;
    const roundCount = all.filter((h) => !checked.get(h.no)?.detail?.legal_bucket && h.statusFromRound).length;
    const uncovered = all.filter((h) => !checked.get(h.no)?.detail?.legal_bucket && !h.statusFromRound).length;
    L.push(
      `共 ${all.length} 件；取到法律状态详情 ${detailCount} 件（其中做了权利要求对照 ${claimsCount} 件）${
        roundCount ? `；同轮官方核实 ${roundCount} 件（采用同轮 FTO 底稿状态，未另拉详情）` : ''
      }${uncovered ? `；其余 ${uncovered} 件只进了关键词命中清单，未核法律状态、未做权利要求对照` : ''}。`,
      '',
    );
    L.push('| 公告号 | 标题 | 申请人 | 公开日 | 已核 |');
    L.push('| --- | --- | --- | --- | --- |');
    for (const h of all) {
      const c = checked.get(h.no);
      let cachedBucket = null;
      try {
        const cf = path.join(REPO, 'out/legal-review/cache', `${h.no}.json`);
        if (fs.existsSync(cf)) {
          const d = JSON.parse(fs.readFileSync(cf, 'utf8')).detail;
          if (d?.legal_status !== undefined)
            cachedBucket = `${classifyLegalStatus(d.legal_status).bucket}（仅核了状态）`;
        }
      } catch {
        /* 没缓存 */
      }
      const roundStatus = h.statusFromRound ? `同轮官方核实：${h.statusFromRound}` : null;
      const cell = c
        ? (c.detail?.legal_bucket ?? roundStatus ?? '未取到详情')
        : (cachedBucket ?? roundStatus ?? '未核');
      L.push(
        `| ${h.no} | ${String(h.title).replace(/\|/g, '/')} | ${String(h.applicant || '').replace(/\|/g, '/')} | ${h.publicationDate || ''} | ${cell} |`,
      );
    }
  }
}

function pushTrademarkSection(L, input) {
  const {trademark} = input;
  L.push('## 3. 商标', '');
  if (trademark) {
    L.push(
      `- 竞品列表品牌「${trademark.brand ?? ''}」：USPTO 公开库在册命中 ${trademark.liveCount ?? '?'} 条；这是竞品自己的品牌，私标用自有品牌即可，不算产品风险`,
    );
    for (const x of trademark.exactLive ?? [])
      L.push(`  - 同名：${x.serial} ${x.wordmark}（${(x.classes ?? []).join('/')}）${x.status ?? ''}`);
    L.push(`- 说明：${trademark.note ?? ''}`);
    if (trademark.ownBrands?.length) {
      for (const ob of trademark.ownBrands) {
        if (!ob.ok) L.push(`- 你的品牌「${ob.brand}」：没查成（${ob.error}）`);
        else L.push(`- 你的品牌「${ob.brand}」：在册命中 ${ob.liveCount ?? '?'} 条；${ob.note ?? ''}`);
      }
    } else {
      L.push('- 自有品牌：未提供（用 `--seller-brand=你的品牌` 查真正的风险对象）');
    }
    L.push('- 这是公开库初筛，不是 clearance；图形/普通法权利没查。');
  } else {
    L.push('- 还没有商标检索记录（先跑 `node selection-engine/audit/trademark-check.mjs --run=...`）。');
  }
}

function pushGapsSection(L, input) {
  const {utilityHits, charts} = input;
  L.push('', '## 5. 缺口（这份材料没做到的）', '');
  {
    const detailRows5 = charts.filter((c) => c.detail?.legal_bucket);
    const detailNos5 = new Set(detailRows5.map((c) => c.no));
    const roundRows = [...utilityHits.values()].filter((h) => h.statusFromRound && !detailNos5.has(h.no));
    const roundBuckets5 = roundRows.reduce((m, h) => ((m[h.statusFromRound] = (m[h.statusFromRound] ?? 0) + 1), m), {});
    const roundText5 = Object.entries(roundBuckets5)
      .map(([k, v]) => `${k} ${v}`)
      .join('，');
    const remaining5 = Math.max(0, utilityHits.size - detailRows5.length - roundRows.length);
    const bits = [`取到专利详情 ${detailRows5.length} 件`];
    if (roundText5) bits.push(`另有 ${roundRows.length} 件采用同轮已核实的官方状态（${roundText5}），本材料未另拉详情`);
    if (remaining5 > 0) bits.push(`其余 ${remaining5} 件未逐件核`);
    L.push(
      `- 法律状态：共 ${utilityHits.size} 件关键词命中，${bits.join('；')}；补充用 Sorftime \`patent_request\` 或 USPTO TSDR。`,
    );
  }
}

export function renderStructureChecklist({ASIN, charts}) {
  // 结构确认清单：拿样品/问卖家时逐项打勾用；标题词面只是初筛，不能代替实物确认
  const CK = [
    `# ${ASIN} 结构确认清单（样品/卖家拍照用）`,
    '',
    '> 每条是独立权利要求里拆出来的特征。请按实物逐项确认：有 / 没有 / 不确定；"标题没出现"只表示商品标题没写到，不代表实物没有。',
    '',
  ];
  for (const c of charts) {
    if (!c.chart?.length) continue;
    CK.push(`## ${c.no} · ${c.title}`, '');
    if (c.detail)
      CK.push(
        `法律状态：${c.detail.legal_bucket}（${c.detail.legal_normalized}）｜标题词重合 ${Math.round((c.overlap ?? 0) * 100)}%`,
        '',
      );
    for (const ch of c.chart) {
      CK.push(
        `### 权利要求 ${ch.claimNo}（词面重合 ${ch.overlap === null ? '?' : Math.round(ch.overlap * 100) + '%'}）`,
        '',
      );
      const cap = (arr, n) => arr.slice(0, n).map((f) => String(f).slice(0, 200));
      for (const f of cap(ch.matched, 8)) CK.push(`- [ ] （标题里出现过）${f}`);
      for (const f of cap(ch.missing, 12)) CK.push(`- [ ] （标题里没出现）${f}`);
      const more = Math.max(0, ch.matched.length - 8) + Math.max(0, ch.missing.length - 12);
      if (more) CK.push(`- （还有 ${more} 条特征，完整列表见 ${ASIN}.json）`);
      CK.push('');
    }
  }
  return `${CK.join('\n')}\n`;
}
