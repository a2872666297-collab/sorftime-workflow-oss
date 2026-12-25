// leads-pipeline-steps.mjs — 线索管线的轮次发现/并清单/记分牌/图落盘/盖章/深挖子步骤（从 leads-pipeline.mjs 拆出，行为不变）
import fs from 'node:fs';
import path from 'node:path';

export function resolveRunDirs({args, dayDir, repoRoot, log, readJsonSafe}) {
  // 轮次输入：--runs 点名的算数；没给就扫 <boardsRoot>/<day>/ 下带 select.json 的子目录
  let runDirs = [];
  if (args.runs) {
    runDirs = String(args.runs)
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .map((s) => (path.isAbsolute(s) ? s : path.join(repoRoot, s)));
  } else {
    try {
      runDirs = fs
        .readdirSync(dayDir, {withFileTypes: true})
        .filter((e) => e.isDirectory())
        .map((e) => path.join(dayDir, e.name))
        .filter((d) => fs.existsSync(path.join(d, 'select.json')))
        .sort();
      // 自检轮（select --selfcheck 落的 select-selfcheck/）跑的是自检样例，不是真选品：并进清单就是拿样例充数。
      // --runs 点名的不在这条上（点名了就按点名的算）
      const selfcheck = runDirs.filter((d) => readJsonSafe(path.join(d, 'select.json'))?.meta?.selfcheck === true);
      if (selfcheck.length) log(`跳过自检轮（不是真选品）：${selfcheck.map((d) => path.basename(d)).join('、')}`);
      runDirs = runDirs.filter((d) => !selfcheck.includes(d));
    } catch {
      // 这天的目录还没有：runDirs 留空，下面报
    }
  }
  return runDirs;
}

export async function runConsolidateStep(opts) {
  const {needConsolidate, runDirs, fp, picksMd, day, restore, consolidateMain, log, judgeRun} = opts;
  const {imagesRoots, carriedPrevious, picksJson, watchFile, steps} = opts;
  let failed = false;
  // 1) 并清单
  if (needConsolidate) {
    const step = {key: 'consolidate', status: 'done', inputs: runDirs.map((d) => path.basename(d)), fingerprint: fp};
    try {
      // 没给 --restore：上一份清单由 consolidate-picks 自己读（各轮都还在、没换过就不沿用）。
      // 给了 --restore：上一份清单 + 记分牌里今天的登记一起当"上一份"，各轮都在也照着找回来
      const r = await consolidateMain([`--out=${picksMd}`, ...runDirs], {
        log,
        judgeRun,
        imagesRoots,
        previous: restore ? carriedPrevious({day, picksJson, watchFile}) : undefined,
        restore,
      });
      if (!r?.ok) {
        step.status = 'failed';
        step.reason = r?.reason ?? '没跑成';
      } else {
        if (r.sheet?.day && r.sheet.day !== day)
          step.warn = `各轮 select.json 里记的日期是 ${r.sheet.day}，和 --day=${day} 对不上，文件照样落在 ${day} 目录下`;
        if (step.warn) log(`注意：${step.warn}`);
      }
    } catch (err) {
      step.status = 'failed';
      step.reason = String(err?.message ?? err).slice(0, 200);
    }
    if (step.status === 'failed') failed = true;
    steps.push(step);
  } else {
    steps.push({
      key: 'consolidate',
      status: 'skipped',
      reason: '当天的清单已经并过、输入没变（--force 可重做）',
      fingerprint: fp,
    });
    log('清单已是最新的，没重并（--force 可重做）');
  }
  return failed;
}

export async function runBaselineStep({picks, steps, trackMain, picksJson, watchFile, snapFile, rel, log}) {
  let failed = false;
  // 2) 登记记分牌（0 积分）。清单一出就登记，排在深挖前面——同一个品只认最早的基线，越早登记越好
  let baseline = null;
  if (!picks) {
    steps.push({key: 'baseline', status: 'skipped', reason: '清单不存在（并清单没成），没法登记'});
  } else {
    baseline = {key: 'baseline', status: 'done', watchFile: rel(watchFile)};
    try {
      const r = await trackMain([`--baseline=${picksJson}`], {watchFile, snapFile, log});
      if (!r?.ok) {
        baseline.status = 'failed';
        baseline.reason = 'track-picks 没跑成';
      } else {
        baseline.added = r.added ?? null;
        baseline.total = r.total ?? null;
      }
    } catch (err) {
      baseline.status = 'failed';
      baseline.reason = String(err?.message ?? err).slice(0, 200);
    }
    if (baseline.status === 'failed') failed = true;
    steps.push(baseline);
  }
  return {baseline, failed};
}

export async function runImagesStep({picks, steps, imagesDir, day, download, force, downloadImages, rel, log}) {
  // 3) 图落盘（不是 Sorftime 调用：不花积分、不写留痕）
  let images = null;
  if (!picks) {
    steps.push({key: 'images', status: 'skipped', reason: '清单不存在'});
  } else {
    images = {key: 'images', status: 'done', dir: rel(imagesDir)};
    try {
      const r = await downloadImages(picks, {dir: imagesDir, day, ...(download ? {download} : {}), force, log});
      images.stats = r.stats;
      images.htmlPath = rel(r.htmlPath);
    } catch (err) {
      images.status = 'failed';
      images.reason = String(err?.message ?? err).slice(0, 200);
    }
    steps.push(images);
  }
  return images;
}

export function runReviewStep({picks, steps, picksMd, picksJson, reviewed, stampReview, log}) {
  // 4) 看图盖章：--reviewed 才算看过；没盖章的清单头部写"图还没人看过"
  if (!picks) {
    steps.push({key: 'review', status: 'skipped', reason: '清单不存在'});
  } else {
    // 没给 --reviewed 时：清单这次重并了（新清单得重新看）或原来就没章 → 不留章；清单没重并、原来盖过章 → 原章留着。
    //（2026-12-08 真跑：盖完章再跑一遍，汇总又写回"还没人看过"，和清单头部对不上）
    const rebuilt = steps.find((s) => s.key === 'consolidate')?.status === 'done';
    const kept = !reviewed && !rebuilt ? (picks?.imageReview?.reviewedAt ?? null) : null;
    const at = reviewed ? new Date().toISOString() : kept;
    const r = stampReview({mdPath: picksMd, jsonPath: picksJson, reviewedAt: at, log});
    steps.push({
      key: 'review',
      status: r.ok ? 'done' : 'failed',
      reviewed: r.ok && at ? at : null,
      ...(r.ok && kept ? {kept: true} : {}),
      ...(reviewed && !r.ok ? {reason: '章没盖成'} : {}),
    });
  }
}

export async function buildDiveStep(opts) {
  const {picks, runDirs, rel, picksJson, diveN, imageSimilar, buyerQuestions, brandProfile} = opts;
  const {aiReport, refresh, runDive, readJsonSafe, log} = opts;
  let failed = false;
  // 5) 深挖（花积分，默认不跑；2026-12-09 起五个平台的线索都能深挖：平台由 dive-leads 按线索自己带的定）
  // 每条线索是什么平台的：清单 runs 里没记的（老结果），按编号回查各轮 select.json
  const platformOf = new Map();
  for (const d of runDirs) {
    const rep = readJsonSafe(path.join(d, 'select.json'));
    const plat = rep?.meta?.platform ?? null;
    for (const p of rep?.picklist ?? []) if (p?.id && !platformOf.has(String(p.id))) platformOf.set(String(p.id), plat);
  }
  const DIVE_PLATFORMS = ['amazon', 'walmart', 'shopee', 'tiktok', 'temu'];
  // 线索自己的平台：卡片上带的优先，没带（老清单）回查各轮；都没有就按编号长相猜亚马逊，猜不出的是 null（挑不出来）
  const platformOfLead = (x) => {
    const plat = String(x?.platform ?? platformOf.get(String(x?.id)) ?? '').toLowerCase();
    if (DIVE_PLATFORMS.includes(plat)) return plat;
    return /^B0[A-Z0-9]{8}$/.test(String(x?.id)) ? 'amazon' : null;
  };
  const leadsAll = picks?.leads ?? [];
  const diveableCount = leadsAll.filter((x) => platformOfLead(x) !== null).length;
  // 这份清单"是哪个平台的"按线索本身算，不按并进去的轮次算（一轮亚马逊选品出了 0 条线索，清单也不是"亚马逊的"）
  const leadPlatforms = [
    ...new Set(
      leadsAll
        .map((x) => platformOf.get(String(x.id)))
        .filter(Boolean)
        .map((p) => String(p).toLowerCase()),
    ),
  ];
  const listPlatforms = leadPlatforms.length
    ? leadPlatforms
    : [...new Set((picks?.runs ?? []).map((r) => r?.platform).filter(Boolean))];
  const dive = {key: 'dive', requested: diveN != null};
  if (diveN == null) {
    dive.status = 'skipped';
    dive.reason = '没给 --dive（花积分的步骤默认不跑）';
  } else if (!picks || !leadsAll.length) {
    dive.status = 'skipped';
    dive.reason = '清单里没有线索可挑';
  } else {
    const leads = leadsAll;
    const diveable = leads.filter((x) => platformOfLead(x) !== null);
    if (!diveable.length) {
      dive.status = 'skipped';
      const plats = listPlatforms;
      dive.reason = `清单里的线索都没记平台（或不是五个平台里的），深挖不知道按哪个平台取数：${plats.join('、') || '平台没记'}`;
      log(`跳过深挖：${dive.reason}`);
    } else {
      // 挑谁跟 dive-leads 一个规矩：不带提醒的先、月销高的先（只是先算谁的账，不是谁更值得做）
      const ordered = [...leads].sort(
        (a, b) => (a.hints.length ? 1 : 0) - (b.hints.length ? 1 : 0) || (b.sales ?? 0) - (a.sales ?? 0),
      );
      const chosen = ordered.filter((x) => diveable.includes(x)).slice(0, diveN);
      const unknownPlat = leads.length - diveable.length;
      if (unknownPlat > 0)
        log(
          `清单里有 ${unknownPlat} 条线索没记平台：深挖做不了，只在记了平台的 ${diveable.length} 条里挑了前 ${chosen.length} 条`,
        );
      dive.status = 'done';
      dive.n = chosen.length;
      dive.ids = chosen.map((x) => x.id);
      const diveArgs = [path.join('selection-engine', 'audit', 'dive-leads.mjs'), `--picks=${rel(picksJson)}`];
      if (unknownPlat === 0) diveArgs.push(`--pick=${chosen.length}`);
      else diveArgs.push(`--ids=${chosen.map((x) => x.id).join(',')}`);
      if (imageSimilar) diveArgs.push('--image-similar');
      if (buyerQuestions) diveArgs.push('--buyer-questions');
      if (brandProfile) diveArgs.push('--brand-profile');
      if (aiReport) diveArgs.push('--ai-report');
      if (refresh) diveArgs.push('--refresh');
      dive.command = `node ${diveArgs.map((a) => (a.includes(' ') ? `"${a}"` : a)).join(' ')}`;
      try {
        const r = await runDive(diveArgs);
        dive.stdoutTail =
          String(r?.stdout ?? '')
            .trim()
            .split('\n')
            .slice(-3)
            .join(' ｜ ')
            .slice(0, 400) || null;
      } catch (err) {
        dive.status = 'failed';
        dive.reason = String(err?.message ?? err).slice(0, 200);
        dive.tail =
          `${err?.stdout ?? ''}\n${err?.stderr ?? ''}`.trim().split('\n').slice(-3).join(' ｜ ').slice(0, 400) || null;
      }
      if (dive.status === 'failed') failed = true;
    }
  }
  return {dive, diveableCount, listPlatforms, failed};
}
