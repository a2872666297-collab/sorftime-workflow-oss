// select-probe.mjs — 选品探路分支（只跑发现层、写 probe.json、打印判断与清理本轮缓存；从 select.mjs 拆出，行为不变）
import {writeFileSync} from 'node:fs';
import {resolve as resolvePath} from 'node:path';
import {probeDiscovery} from './select/flow.mjs';
import {cleanupRunCache} from './select/run-cache.mjs';

export async function runSelectProbe(opts) {
  const {settings, adapter, directions, market, product, policy, seed, now, args, outDir, log} = opts;
  const {here, platform, site, ephemeralCacheDir, budgetStats} = opts;
  const probe = await probeDiscovery({
    adapter,
    keywords: directions,
    marketNarrow: settings.market ?? market,
    needMarkets:
      settings.indexSeedCount && settings.indexSeedCount > 0
        ? Math.min(80, Math.max(24, settings.indexSeedCount * 2))
        : 80,
    maxKeywords: settings.indexSeedCount,
    pagesPerSeed: settings.indexPages,
    keepOrder: settings.directionSample?.source === 'validated-bank',
    seed,
    priceMin: product.priceMin,
    priceMax: product.priceMax,
    salesMin: settings.salesFloor,
    salesMax: settings.salesCeiling,
    excludeWords: settings.excludeWords ?? [],
    allowRegulated: Boolean(args['allow-regulated']),
    strictChinaSeller: policy.strictChinaSeller === true,
    today: now,
    log,
  });
  const probeFile = resolvePath(outDir, 'probe.json');
  writeFileSync(
    probeFile,
    JSON.stringify(
      {
        generatedAt: new Date().toISOString(),
        platform,
        site,
        settings: {seeds: settings.indexSeedCount, pagesPerSeed: settings.indexPages},
        ...probe,
      },
      null,
      1,
    ) + '\n',
  );
  log(
    `探路：${probe.keywords.length} 个词 → ${probe.categories} 个类目（门禁剔除 ${probe.skipped}）｜行业 ${Object.entries(
      probe.industries,
    )
      .map(([k, v]) => `${k} ${v}`)
      .join('、')}`,
  );
  log(`探路结果写入 ${probeFile}；真实调用 ${budgetStats().calls} 次，没扫类目、没查详情`);
  log('判断：类目数 ≥ 目标×5 就可以正式跑；不到就换词或加 --pages-per-seed 再探一次');
  // 探路也会写本轮缓存目录（listBoard 走 cache）；成功结束前同样清掉，别等 24 小时兜底
  cleanupRunCache(ephemeralCacheDir, here('out/cache'), {log});
  return null;
}
