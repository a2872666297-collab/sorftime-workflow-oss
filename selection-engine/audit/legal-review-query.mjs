// legal-review-query.mjs — 检索词调用、深度档位扩展、外观命中、品牌/标题词与发明专利排序（2026-12-18 由 legal-review.mjs 按 F-008 拆分）。
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const REPO = path.resolve(HERE, '..', '..');

/** 优化检索词（--query / --optimized-query）调用与 --include 专利并入；原地更新 utilityHits */
export async function applyQuerySearch({args, ASIN, utilityHits, guardedCall}) {
  // 优化检索词（2026-12-15）：--query= 直接给；--optimized-query=1 读
  // out/legal-review/search/<ASIN>.json 里的 best；命中只取这一组，避免旧关键词噪声混进来。
  let searchedWith = null;
  let queryError = null;
  {
    let q = args.query ? String(args.query) : '';
    if (!q && args['optimized-query']) {
      const sf = path.join(REPO, 'out/legal-review/search', `${ASIN}.json`);
      if (fs.existsSync(sf)) {
        try {
          q = String(JSON.parse(fs.readFileSync(sf, 'utf8')).best ?? '');
        } catch {
          /* 读不了就不用 */
        }
      }
    }
    if (q && guardedCall) {
      try {
        const res = await guardedCall('patent_search_from_keyword', {keyword: q, country: ['US'], page: 1});
        const rows = res?.data ?? [];
        const next = new Map();
        for (const h of rows) {
          const no = String(h.publication_no ?? '');
          if (!no || /^USD\d+S$/i.test(no) || /^US\d{6,}S\d?$/i.test(no)) continue;
          if (next.has(no)) continue;
          next.set(no, {
            no,
            title: h.title ?? '',
            applicant: h.applicant ?? '',
            publicationDate: h.publication_date ?? '',
            applicationDate: h.application_date ?? '',
          });
        }
        if (next.size) {
          utilityHits.clear();
          for (const [k, v] of next) utilityHits.set(k, v);
          searchedWith = q;
        }
      } catch (e) {
        queryError = String(e?.message ?? e).slice(0, 100);
      }
    }
    // 额外指定的专利（如跨检索词去重后发现的相关专利）直接并入
    for (const no of String(args.include ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)) {
      if (utilityHits.has(no) || /^USD\d+S$/i.test(no)) continue;
      let detail = null;
      try {
        detail = JSON.parse(fs.readFileSync(path.join(REPO, 'out/legal-review/cache', `${no}.json`), 'utf8')).detail;
      } catch {
        /* 没有缓存就先用空标题，后面取详情 */
      }
      utilityHits.set(no, {
        no,
        title: detail?.title ?? '',
        applicant: detail?.applicant ?? '',
        publicationDate: detail?.publication_date ?? '',
        applicationDate: detail?.application_date ?? '',
      });
    }
  }
  return {searchedWith, queryError};
}

/** 深度档位同义词/相关词命中并集；原地更新 utilityHits */
export function expandQueryHits({DEPTH, ASIN, cand, utilityHits}) {
  // 深度档位：同义词/相关词命中并集（deep 看近年、max 也看主词全部；都只保留标题与商品词相关的）
  let expandedCount = 0;
  let queryUnion = [];
  if (DEPTH.expandQueries) {
    const sf = path.join(REPO, 'out/legal-review/search', `${ASIN}.json`);
    if (fs.existsSync(sf)) {
      try {
        const sj = JSON.parse(fs.readFileSync(sf, 'utf8'));
        const union = new Map();
        for (const c of sj.candidates ?? [])
          for (const h of c.hits ?? []) {
            const no = String(h.publication_no ?? '');
            if (no && !union.has(no)) union.set(no, h);
          }
        queryUnion = [...union.values()];
        const core =
          String(cand.title ?? '')
            .toLowerCase()
            .match(/[a-z][a-z]{3,}/g) ?? [];
        const generic = new Set([
          'with',
          'for',
          'and',
          'the',
          'set',
          'pcs',
          'pack',
          'large',
          'small',
          'grids',
          'velvet',
          'vintage',
        ]);
        const coreWords = [...new Set(core.filter((w) => !generic.has(w)))];
        for (const h of queryUnion) {
          const no = String(h.publication_no ?? '');
          if (!no || utilityHits.has(no) || /^USD\d+S$/i.test(no)) continue;
          const year = Number(String(h.publication_date ?? '').slice(0, 4));
          if (year < 2010) continue;
          const t = String(h.title ?? '').toLowerCase();
          if (!coreWords.some((w) => t.includes(w))) continue;
          utilityHits.set(no, {
            no,
            title: h.title ?? '',
            applicant: h.applicant ?? '',
            publicationDate: h.publication_date ?? '',
            applicationDate: h.application_date ?? '',
          });
          expandedCount += 1;
        }
      } catch {
        /* 扩展失败不影响主流程 */
      }
    }
  }
  return {expandedCount, queryUnion};
}

/** 外观命中列表（含 deep/max 追加的 USD 外观） */
export function buildDesignHits({cand, review, confirmed, DEPTH, queryUnion}) {
  const designHits = (cand.patentImage?.allBlocking ?? []).map((h) => ({
    no: h.no,
    title: h.title ?? '',
    status: h.status ?? null,
    similarity: h.similarity ?? null,
    photo: h.photo ?? null,
    grade: review[h.no] ?? null,
    confirmed: confirmed.has(h.no),
  }));
  // deep/max：关键词/并集里出现的 USD 外观也列入；没有视觉分级就标"待复核"，不能自动当 C
  if (DEPTH.designExtra) {
    const seen = new Set(designHits.map((d) => d.no));
    for (const h of queryUnion) {
      const no = String(h.publication_no ?? '');
      if (!/^USD\d+S\d*$/i.test(no) || seen.has(no)) continue;
      const year = Number(String(h.publication_date ?? '').slice(0, 4));
      if (year < 2005) continue;
      seen.add(no);
      designHits.push({
        no,
        title: h.title ?? '',
        status: null,
        similarity: null,
        photo: null,
        grade: review[no] ?? null,
        confirmed: confirmed.has(no),
        extra: true,
      });
    }
  }
  return designHits;
}

/** 品牌可能只在市场行里；商品标题词用于词面核对 */
export function resolveBrandAndTitleWords({cand, candRun, ASIN}) {
  // 品牌可能只在市场行里（老候选文件的 brand 为空）
  let brand = cand.brand ?? null;
  if (!brand) {
    const boFile = path.join(candRun, 'blueocean.json');
    if (fs.existsSync(boFile)) {
      try {
        const bo = JSON.parse(fs.readFileSync(boFile, 'utf8'));
        for (const m of bo.passedMarkets ?? [])
          for (const r of m.rows ?? []) if (String(r.asin) === ASIN) brand = r.brand ?? brand;
      } catch {
        /* 读不出来就留空 */
      }
    }
  }

  // 商品标题词（词面核对只认这个；不代表产品真实结构）
  const titleWords = String(cand.title ?? '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 4);
  return {brand, titleWords};
}

/** 关键词命中按标题词重合 + 公开日新旧排序，取前 MAX_CLAIMS 件 */
export function rankUtilityHits({utilityHits, MAX_CLAIMS, titleWords}) {
  // 关键词命中按"标题词重合 + 新"排序，取前 N 件拉权利要求
  // 优先看 2010 年以后公开的：老专利（1920s 的皮革机器）即使标题重合高也早已过期，
  // 对"现在能不能做"没有风险意义；近年专利少时才回落到全部。
  const allUtility = [...utilityHits.values()];
  const recentUtility = allUtility.filter((h) => Number(String(h.publicationDate ?? '').slice(0, 4)) >= 2010);
  const utilityPool = recentUtility.length >= MAX_CLAIMS ? recentUtility : allUtility;
  const utilityRanked = utilityPool
    .map((h) => {
      const words = String(h.title ?? '')
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter((w) => w.length >= 4);
      const overlap = words.length ? words.filter((w) => titleWords.includes(w)).length / words.length : 0;
      return {...h, overlap: Math.round(overlap * 100) / 100};
    })
    .sort((a, b) => b.overlap - a.overlap || String(b.publicationDate).localeCompare(String(a.publicationDate)))
    .slice(0, MAX_CLAIMS);
  return utilityRanked;
}
