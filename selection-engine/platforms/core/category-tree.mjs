// category-tree.mjs — 类目树解析共用逻辑（Shopee / Temu / Walmart 回包结构相同：{data:[{category_name,node_id,children}]}）
/**
 * 类目树回包 → [{name, nodeId, children:[{name,nodeId}]}]（只保留有 nodeId 的层级）。
 * @param {any} raw 接口原始回包
 * @param {{tool: string, invalidHint?: string}} opts tool 名用于报错；invalidHint 指定非法参数提示
 */
export function parseCategoryTreeLevels(raw, {tool, invalidHint = 'site/node_id 可能非法'} = {}) {
  if (typeof raw === 'string') throw new Error(`${tool} 返回非数组字符串（${raw.slice(0, 60)}）：${invalidHint}`);
  const rows = raw?.data ?? raw;
  if (!Array.isArray(rows)) throw new Error(`${tool} 的 data 不是数组`);
  return rows
    .map((r) => ({
      name: r?.category_name ?? null,
      nodeId: r?.node_id == null ? null : String(r.node_id),
      children: Array.isArray(r?.children)
        ? r.children
            .map((c) => ({name: c?.category_name ?? null, nodeId: c?.node_id == null ? null : String(c.node_id)}))
            .filter((c) => c.nodeId !== null)
        : [],
    }))
    .filter((x) => x.nodeId !== null);
}
