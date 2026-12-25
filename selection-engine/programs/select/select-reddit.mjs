// programs/select/select-reddit.mjs — Reddit 需求挖掘方向词（平台搜索函数由入口注入）
/** Reddit 需求挖掘：搜痛点词 → 帖子的 product 字段里被反复提到的产品词 → 当方向词（按点赞+回复加权） */
export async function directionsFromRedditWith(redditSearch, term, log) {
  const found = await redditSearch(term, {page: 1});
  if (!found.dataAvailable)
    throw new Error(`Reddit 没返回「${term}」的帖子（${found.reason ?? '无数据'}），换一个痛点词再试`);
  const counts = new Map();
  for (const p of found.posts ?? []) {
    const product = String(p?.product ?? '')
      .toLowerCase()
      .trim();
    if (product.length < 3 || product === term.toLowerCase()) continue;
    counts.set(product, (counts.get(product) ?? 0) + (p?.likes ?? 0) + (p?.replies ?? 0) + 1);
  }
  const words = [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map(([w]) => w);
  log?.(`Reddit「${term}」：${found.posts.length} 条帖，挖出产品词 ${words.join('、') || '（无）'}`);
  if (!words.length) throw new Error(`Reddit「${term}」的帖子里没有可用的产品词，换一个痛点词再试`);
  return words;
}
