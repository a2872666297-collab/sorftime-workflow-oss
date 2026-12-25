// picks-sheet-render.mjs — 合并清单的 Markdown 表格/正文与网页图片墙（从 picks-sheet.mjs 拆出）
import path from 'node:path';
import {
  LEAD_LABEL,
  LEAD_NOTE,
  CROWDED_LABEL,
  RIVAL_QUIET_MAX,
  SEEN_ORDER,
  isBackup,
  bySeen,
  headroomText,
  thumbUrl,
  tally,
  rivalText,
  mdCell,
  clip,
  money,
  idLabelOf,
  sourceLineOf,
  foreignTitle,
  carriedNote,
  localImageFile,
  localImageMarkdown,
} from './picks-sheet-common.mjs';

export function table(list, {why = false, image = true, idLabel = 'ASIN', imagesDir = null} = {}) {
  const head = [
    idLabel,
    ...(image ? ['图'] : []),
    '类目',
    '类目余量',
    '按词找的对手',
    '品',
    '售价',
    '月销',
    '评论',
    '重量',
    '配送费占售',
    '广告占售',
    '提醒',
    '算过账',
    '来自种子',
    ...(why ? ['为什么'] : []),
  ];
  const align = [
    '---',
    ...(image ? ['---'] : []),
    '---',
    '---',
    '---',
    '---',
    '---:',
    '---:',
    '---:',
    '---:',
    '---:',
    '---:',
    '---',
    '---',
    '---',
    ...(why ? ['---'] : []),
  ];
  const out = [`| ${head.join(' | ')} |`, `| ${align.join(' | ')} |`];
  for (const x of list) {
    const cells = [
      x.id,
      ...(image ? [x.image ? `![主图](${thumbUrl(x.image, 120)})` : localImageMarkdown(x, imagesDir)] : []),
      mdCell(x.market),
      headroomText(x),
      rivalText(x),
      mdCell(clip(x.title, 60)),
      money(x.price),
      x.sales ?? '缺',
      x.reviews ?? '缺',
      x.weightKg == null ? '缺' : `${x.weightKg}kg`,
      x.fee == null ? '缺' : `${Math.round(x.fee * 100)}%`,
      x.ad == null ? '缺' : `${Math.round(x.ad * 100)}%`,
      x.hints.join('、') || '干净',
      x.dived ?? '—',
      x.seed ?? '?',
      ...(why ? [mdCell(x.why)] : []),
    ];
    out.push(`| ${cells.join(' | ')} |`);
  }
  return out;
}

export function renderMd(sheet, {image = true, imagesDir = null} = {}) {
  const {leads, backups, crowded = [], dupes, dropped, cut: cutList, stats, day, runs, sameStats} = sheet;
  const idLabel = idLabelOf(sheet);
  const tbl = (list, {why = false} = {}) => table(list, {why, image, idLabel, imagesDir});
  // 照记分牌登记找回来的线索（上一份清单自己也没了）：见过没见过、类目都没记，单独一节，不混进"从没见过"里
  const restored = leads.filter((x) => x.fromWatchlist);
  const RESTORED_NOTE =
    '这些品今天登记进过观察名单，但它们所在那一轮的输出文件已经不在磁盘上，上一份清单里也没有了：照登记把编号、标题、售价、月销、评论留下来，类目、图、见过没见过这些没登记的写"没记 / 缺"；品来源是按平台推的（亚马逊 = 隐赚榜、别的平台 = 畅销榜）。没有被任何规则剔除，也没有重新判。';
  const L = [];
  L.push(`# 隐赚榜选品汇总（${day}）`, '');
  L.push(
    `当天 ${runs.length} 轮真跑的结果并成一份，按${idLabel}去重。**${LEAD_LABEL} ${leads.length} 条**（同一种货只算一条）：从没见过 **${stats.bySeen['从没见过'] ?? 0}** 条、今天前几轮见过 ${stats.bySeen['今天前几轮见过'] ?? 0} 条、往日见过 ${stats.bySeen['往日见过'] ?? 0} 条${restored.length ? `、另有 ${restored.length} 条是照记分牌登记找回来的（见过没见过没记）` : ''}；其中不带任何提醒的 ${stats.clean} 条。`,
    '',
  );
  if (crowded.length) {
    L.push(
      `**另有 ${crowded.length} 条${CROWDED_LABEL}**：本身过了初筛，但它是所在类目的主流款、而那个类目评论不多的品分不到量，从线索里拿出来单列在后面。`,
      '',
    );
  }
  if (carriedNote(stats.carried)) L.push(carriedNote(stats.carried), '');
  if (stats.rivals?.found) {
    L.push(
      `**按词找过对手的有 ${stats.rivals.found} 条线索**（其中 ${stats.rivals.withRivals} 条找到了对手，另外 ${stats.rivals.found - stats.rivals.withRivals} 条搜的词都跑偏了、没找到）：拿每个品自己的流量词去搜，本地模型判过每个词对口不对口，对手只算对口的词搜回来的。"新面孔卖得动" = 对手里近一年上架、月销 200 以上的有几个，新人进不进得去看这个数最直接；${stats.rivals.quiet ? `其中 ${stats.rivals.quiet} 条老人焊死（老链接评论过千、新面孔卖得动不到 ${RIVAL_QUIET_MAX + 1} 个），排在各档最后、提醒里写明。` : `没有老人焊死的（老链接评论过千、新面孔卖得动不到 ${RIVAL_QUIET_MAX + 1} 个）。`}`,
      '',
    );
  }
  if (dupes.length)
    L.push(`有 ${dupes.length} 条和上面的是同一种货（换个类目名又出了一条），列在后面，不重复计数。`, '');
  L.push(`另外有 **${backups.length} 条同类目备胎**：全部的线都过了，只是同一个类目已经留了更优的，排在文末。`, '');
  if (sheet.diveStats?.leads) {
    L.push(
      `**算过账的有 ${sheet.diveStats.leads} 条线索**（深挖过，见同一目录的 \`hidden-profit-dive.md\`）：${Object.entries(
        sheet.diveStats.tally,
      )
        .map(([k, v]) => `${k} ${v} 条`)
        .join(
          '、',
        )}。"为正" = 扣完拿货、关税、头程、佣金、FBA 费、退货、广告后每件还剩钱；"为正但${CROWDED_LABEL}" = 账是正的，但所在类目评论不多的品分不到量；账不全或拿货价存疑的不算数。${sheet.diveStats.crowded ? `类目难进的那一组里算过账的 ${sheet.diveStats.crowded} 条。` : ''}`,
      '',
    );
  }
  L.push(sourceLineOf(leads), '');
  L.push(LEAD_NOTE, '');
  L.push(
    `带图的版本：同一目录的 \`hidden-profit-picks.html\`，用浏览器打开是一面图片墙。这份文档里每行也带一张小图（要联网才显示）。`,
    '',
  );
  L.push(
    `合并时按现在的中国卖家禁忌规则重判过：剔除 ${cutList.length} 个（枪械弹药 / 防身警械 / 烟具电子烟 / 二手翻新回收），降为"中国卖家不碰（待核）" ${dropped.length} 个（涉枪周边 / 成人用品 / 已知大牌${sheet.usedSense ? ' / 本地模型常识闸' : ''}），都列在文末并写明原因。`,
    '',
  );
  L.push(
    `"见过" = 同一个${idLabel}以前进过清单（含待核备胎），这一轮重新取数重判、仍然过线。"从没见过" = 以前连清单都没进过。`,
    '',
  );
  L.push('', '## 轮次', '', '| 轮 | 种子 | 调用 | 当时判可做 | 同类目备胎 |', '| --- | --- | ---: | ---: | ---: |');
  for (const run of runs) {
    L.push(
      `| ${run.name} | ${run.seed} | ${run.calls} | ${run.rows.filter((x) => x?.verdict === '可做').length} | ${run.rows.filter(isBackup).length} |`,
    );
  }
  for (const seen of ['从没见过', '今天前几轮见过', '往日见过']) {
    const g = leads.filter((x) => x.seen === seen && x.index && !x.fromWatchlist);
    if (!g.length) continue;
    L.push(
      '',
      `## ${LEAD_LABEL} · ${seen}（${g.length} 条，对手里新面孔卖得动多的、类目余量松的排前面，不带提醒的排前面；对手老人焊死的排在最后）`,
      '',
      ...tbl(g),
    );
  }
  if (restored.length)
    L.push(
      '',
      `## 照记分牌登记找回来的${LEAD_LABEL}（${restored.length} 条）`,
      '',
      RESTORED_NOTE,
      '',
      ...tbl(restored),
    );
  if (crowded.length) {
    L.push(
      '',
      `## ⚠️ 所在类目新人难进（${crowded.length} 条，从线索里拿出来的）`,
      '',
      '这些品本身过了初筛，而且是它们所在类目的主流款（品名带着类目名），但那个类目里评论 500 以内的品只分得到"为什么"那一栏写的那么点销量——新人进去拿不到量。这是**类目的数**：档位线是我们按样本定的自定线、没验证过，所以只拿出来单列，不算剔除。大类里的小众款（品名和类目名对不上）不按这个拿，它们带星号留在线索里。',
      '',
      ...tbl(crowded.sort(bySeen), {why: true}),
    );
  }
  if (dupes.length) {
    const t = [`| ${idLabel} | 图 | 品 | 和谁是同一种货 | 货名 |`, `| --- | --- | --- | --- | --- |`];
    for (const x of dupes) {
      t.push(
        `| ${x.id} | ${x.image ? `![主图](${thumbUrl(x.image, 120)})` : '没图'} | ${mdCell(clip(x.title, 60))} | ${x.dup.of}（原来是${x.was}） | ${mdCell(x.dup.kind)} |`,
      );
    }
    L.push('', `## 同一种货（${dupes.length} 条，已留下面的那一条，不重复计数）`, '', ...t);
  }
  const nb = backups.filter((x) => x.index);
  if (nb.length)
    L.push(
      '',
      `## 同类目备胎（${nb.length} 条，过了线、同类目已留更优的；从没见过 ${tally(nb)['从没见过'] ?? 0} 条）`,
      '',
      ...tbl(nb),
    );
  const foreign = leads.filter((x) => !x.index && !x.fromWatchlist);
  if (foreign.length) L.push('', `## ${foreignTitle(foreign)}（${foreign.length} 条）`, '', ...tbl(foreign));
  if (dropped.length)
    L.push(
      '',
      `## 中国卖家不碰（${dropped.length} 个，从线索 / 备胎里摘出来的，留作参考）`,
      '',
      ...tbl(dropped.sort(bySeen), {why: true}),
    );
  if (cutList.length) L.push('', `## 已剔除（${cutList.length} 个）`, '', ...tbl(cutList.sort(bySeen), {why: true}));
  L.push(
    '',
    '## 口径',
    '',
    `- 数据来自各轮 select.json 的 picklist，数字是接口当时返回的值，没重新取数。`,
    `- "广告占售" = 主词每单广告费 ÷ 售价，是"每单都靠大词广告带来"的保守估算，超过 50% 只提醒不拦：要按本品自己的长尾词再核。`,
    `- "配送费占售" 超过 30% 只提醒：小件配送费有地板价，该在算账时看。`,
    `- "类目余量" = 所在类目里评论 ≤500 的品分到的销量占比（验类目时接口给的数）：三成以上"松"、两三成"有缝"、一到两成"偏紧"、不到一成"被焊死"。档位线是按样本定的自定线，没验证过。带星号 = 品名和类目名对不上（大类里的小众款），类目的数不一定说的是它的对手；对得上的主流款才会按这个数被拿出来单列。`,
    `- "按词找的对手" = 拿这个品自己的流量词（买家搜什么找到它）去搜，各搜前 20 名合在一起去掉重复（\`audit/competitors-by-word.mjs\`）。流量词会跑偏（装饰假书的词搜回来的是毯子），所以每个词由本地模型判过对口不对口，只算对口的词搜回来的；全不对口的拿它的货名补搜一次，还搜不到的写"词不对口"；只搜到两三个的，说明这个词搜不出东西，别当成"没对手"。"新面孔卖得动" = 其中近一年上架、月销 200 以上的有几个——新人进不进得去，这个数最直接。老链接评论过千、新面孔卖得动不到 ${RIVAL_QUIET_MAX + 1} 个的，提醒里写一句、排到最后。线是我们自己定的、没验证过，所以只排先后，不剔除。没找过的写"没找"。`,
    `- 禁忌规则以 seller-taboos.mjs 为准：平台禁售和国内禁售禁运的才剔除，涉枪周边、成人用品、大牌只降为待核。${sheet.usedSense ? '' : '这次没跑本地模型常识闸（加 --sense 可跑）。'}`,
    `- 同一种货怎么判：词面先找"可能是一种货"的候选对，再让本地模型逐对判；拿不准按"不是"算，两条都留。${sameStats ? `这次候选 ${sameStats.pairs} 对，判为同一种货并掉 ${sameStats.merged} 条${sameStats.unanswered ? `，${sameStats.unanswered} 对没拿到结论` : ''}。` : '这次没做这一步。'}`,
  );
  return `${L.join('\n')}\n`;
}

export const esc = (s) =>
  String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

export const productUrl = (id) => (/^[A-Z0-9]{10}$/.test(String(id)) ? `https://www.amazon.com/dp/${id}` : null);

export function renderHtml(sheet, {imagesDir = null} = {}) {
  const {leads, backups, crowded = [], dupes, dropped, cut: cutList, stats, day} = sheet;
  const card = (x, {why = false} = {}) => {
    // 亚马逊的商品链接：别的平台的编号也可能正好是 10 位字母数字，不能一律拼成亚马逊的链接
    const url = !x.platform || x.platform === 'amazon' ? productUrl(x.id) : null;
    const local = x.image ? null : localImageFile(x.id, imagesDir);
    const img = x.image
      ? `<div class="pic"><img src="${esc(thumbUrl(x.image, 300))}" alt="" loading="lazy" onerror="this.parentNode.classList.add('none');this.remove()"></div>`
      : local
        ? `<div class="pic"><img src="images/${esc(path.basename(local))}" alt="" loading="lazy"></div>`
        : '<div class="pic none">没图</div>';
    const tags = [
      ...(x.dived
        ? [`<span class="tag dived">${x.dived === '为正' ? '✓ 算过账' : '算过账'}：${esc(x.dived)}</span>`]
        : []),
      ...x.hints.map((h) => `<span class="tag hint">${esc(h)}</span>`),
      ...(x.dup ? [`<span class="tag dup">和 ${esc(x.dup.of)} 是同一种货：${esc(x.dup.kind)}</span>`] : []),
      ...(x.headroom?.tier
        ? [
            `<span class="tag headroom${x.headroom.tier === 'tight' || x.headroom.tier === 'sealed' ? ' tight' : ''}">类目余量 ${esc(headroomText(x))}</span>`,
          ]
        : []),
      ...(x.rivals
        ? [
            `<span class="tag rival${x.rivals.n && !x.rivalHint ? '' : ' quiet'}">${
              x.rivals.n
                ? `对手 ${esc(x.rivals.n)} · 最高评论 ${esc(x.rivals.maxReviews ?? '缺')} · 新面孔卖得动 ${esc(x.rivals.freshSelling ?? '缺')}`
                : `词不对口（搜回 ${esc(x.rivals.scanned ?? '?')} 条，都不是它的对手）`
            }${x.rivals.judged ? '' : '（词没判对口）'}</span>`,
          ]
        : []),
      ...(x.hints.length === 0 && !x.dup && !x.dived ? ['<span class="tag ok">不带提醒</span>'] : []),
    ].join('');
    return `<a class="card${x.hints.length ? ' warn' : ''}${why ? ' drop' : ''}"${url ? ` href="${url}" target="_blank" rel="noopener"` : ''}>${img}<div class="title">${esc(x.title)}</div><div class="meta">${esc(money(x.price))} · 月销 ${esc(x.sales ?? '缺')} · 评论 ${esc(x.reviews ?? '缺')}${x.weightKg == null ? '' : ` · ${esc(x.weightKg)}kg`}</div>${tags ? `<div class="tags">${tags}</div>` : ''}<div class="asin">${esc(x.id)} · ${esc(x.market)}</div>${why && x.why ? `<div class="why">${esc(x.why)}</div>` : ''}</a>`;
  };
  const sections = [];
  const restored = leads.filter((x) => x.fromWatchlist);
  for (const seen of ['从没见过', '今天前几轮见过', '往日见过']) {
    const g = leads.filter((x) => x.seen === seen && x.index && !x.fromWatchlist);
    if (g.length)
      sections.push({
        id: `lead-${SEEN_ORDER[seen]}`,
        title: `${LEAD_LABEL} · ${seen}`,
        note: '过了初筛，还没算账',
        items: g,
      });
  }
  if (restored.length)
    sections.push({
      id: 'restored',
      title: `照记分牌登记找回来的${LEAD_LABEL}`,
      note: '所在那一轮的输出已经不在磁盘上、上一份清单里也没有了，照记分牌的登记留下来；类目、图、见过没见过没记',
      items: restored,
      cls: 'muted',
    });
  if (crowded.length)
    sections.push({
      id: 'crowded',
      title: `⚠️ 所在类目新人难进`,
      note: '它是所在类目的主流款，而那个类目评论不多的品分不到量；从线索里拿出来的',
      items: crowded.sort(bySeen),
      why: true,
      cls: 'muted',
    });
  if (dupes.length)
    sections.push({id: 'dupes', title: '同一种货', note: '已留下面的那一条，不重复计数', items: dupes, cls: 'muted'});
  const nb = backups.filter((x) => x.index);
  if (nb.length)
    sections.push({id: 'backups', title: '同类目备胎', note: '过了线，同类目已留更优的', items: nb, cls: 'muted'});
  const foreign = leads.filter((x) => !x.index && !x.fromWatchlist);
  if (foreign.length)
    sections.push({id: 'foreign', title: foreignTitle(foreign), note: '', items: foreign, cls: 'muted'});
  if (dropped.length)
    sections.push({
      id: 'dropped',
      title: '中国卖家不碰',
      note: '从线索 / 备胎里摘出来的，留作参考',
      items: dropped.sort(bySeen),
      why: true,
      cls: 'drop',
    });
  if (cutList.length)
    sections.push({id: 'cut', title: '已剔除', note: '', items: cutList.sort(bySeen), why: true, cls: 'drop'});
  const nav = sections.map((s) => `<a href="#${s.id}">${esc(s.title)} <b>${s.items.length}</b></a>`).join('');
  const body = sections
    .map(
      (s) =>
        `<section id="${s.id}" class="${s.cls ?? ''}"><h2>${esc(s.title)} <b>${s.items.length}</b>${s.note ? `<small>${esc(s.note)}</small>` : ''}</h2><div class="grid">${s.items.map((x) => card(x, {why: s.why})).join('')}</div></section>`,
    )
    .join('');
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>隐赚榜选品汇总（${esc(day)}</title>
<style>
body{margin:0;padding:24px;font:14px/1.5 -apple-system,"Segoe UI","Microsoft YaHei",sans-serif;color:#222;background:#fafafa}
h1{font-size:22px;margin:0 0 8px}
h2{font-size:17px;margin:28px 0 12px;padding-bottom:6px;border-bottom:2px solid #333}
h2 small{font-weight:normal;color:#777;margin-left:10px;font-size:13px}
.lead{max-width:900px;margin:6px 0}
nav{display:flex;flex-wrap:wrap;gap:8px;margin:16px 0 4px}
nav a{background:#fff;border:1px solid #ddd;border-radius:999px;padding:4px 12px;color:#222;text-decoration:none}
nav b{color:#555;margin-left:4px}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(200px,1fr));gap:12px}
.card{display:flex;flex-direction:column;gap:6px;background:#fff;border:1px solid #e3e3e3;border-radius:10px;padding:10px;color:#222;text-decoration:none}
.card:hover{border-color:#999}
.card.warn{border-left:4px solid #e8a13a}
.card.drop,.card.drop:hover{border-left:4px solid #c62828}
section.muted .card{opacity:.72}
section.drop .card{opacity:.62}
.pic{height:170px;display:flex;align-items:center;justify-content:center;background:#fff;border:1px solid #f0f0f0;border-radius:6px;color:#bbb;font-size:13px}
.pic img{max-width:100%;max-height:170px;object-fit:contain}
.title{font-size:13px;line-height:1.35;display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden;min-height:52px}
.meta{color:#555;font-size:12px}
.tags{display:flex;flex-wrap:wrap;gap:4px}
.tag{font-size:11px;padding:1px 7px;border-radius:999px;background:#f1f1f1;color:#444}
.tag.hint{background:#fdf1dc;color:#8a5a00}
.tag.ok{background:#e6f4ea;color:#1e6b36}
.tag.dup{background:#eae4f5;color:#4a2f7a}
.tag.dived{background:#dbe9f7;color:#17456e}
.tag.headroom{background:#eee;color:#555}
.tag.headroom.tight{background:#fbe0e0;color:#8a1c1c}
.tag.rival{background:#e6f0f7;color:#1d4e6b}
.tag.rival.quiet{background:#fbe0e0;color:#8a1c1c}
.asin{color:#999;font-size:11px}
.why{font-size:12px;color:#a33;background:#fff6f6;padding:6px;border-radius:6px}
footer{margin:36px 0 12px;color:#666;font-size:12px;max-width:900px}
</style>
</head>
<body>
<h1>隐赚榜选品汇总（${esc(day)}）</h1>
<p class="lead">当天 ${sheet.runs.length} 轮真跑的结果并成一份，按${idLabelOf(sheet)}去重。<b>${LEAD_LABEL} ${leads.length} 条</b>（同一种货只算一条）：从没见过 ${stats.bySeen['从没见过'] ?? 0} 条、往日见过 ${(stats.bySeen['往日见过'] ?? 0) + (stats.bySeen['今天前几轮见过'] ?? 0)} 条；不带任何提醒的 ${stats.clean} 条。${crowded.length ? `另有 <b>${crowded.length} 条${CROWDED_LABEL}</b>（所在类目评论不多的品分不到量，单列在后面）。` : ''}${stats.rivals?.found ? `按词找过对手的 <b>${stats.rivals.found} 条</b>（找到对手的 ${stats.rivals.withRivals} 条），${stats.rivals.quiet ? `其中 <b>${stats.rivals.quiet} 条老人焊死</b>（红标，排在各档最后）。` : '没有老人焊死的。'}` : ''}${esc(sourceLineOf(leads))}${carriedNote(stats.carried) ? ` ${esc(carriedNote(stats.carried).replace(/\*\*/g, ''))}` : ''}</p>
<p class="lead">${esc(LEAD_NOTE)}</p>
${
  sheet.diveStats?.leads
    ? `<p class="lead"><b>算过账的有 ${sheet.diveStats.leads} 条</b>（见同目录 hidden-profit-dive.md）：${Object.entries(
        sheet.diveStats.tally,
      )
        .map(([k, v]) => `${esc(k)} ${v} 条`)
        .join('、')}。蓝标的卡片是深挖过的。</p>`
    : ''
}
<nav>${nav}</nav>
${body}
<footer>${esc(LEAD_NOTE)} 数字来自各轮 select.json，是接口当时返回的值，没重新取数。合并时按现在的中国卖家禁忌规则重判过。图是亚马逊的主图小图，要联网才显示。</footer>
</body>
</html>
`;
}
