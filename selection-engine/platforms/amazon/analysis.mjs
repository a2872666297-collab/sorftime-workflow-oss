// amazon/analysis.mjs — 亚马逊"分析指令"类工具（2026-12-15 接入）。
//
// 实测三件都**只回分析指令 / 框架文本**，不是算好的结果：
//   category_voc（约 10KB 指令）配 category_voc_basedata（类目月销 Top200 底数，实测约 200 积分）
//   product_financial_analysis（约 12KB 财务测算指令）
//   global_consumer_preference_analysis（约 58KB 跨站布局指令，带 {{product_name}} / {{product_definition}} 占位符）
// 所以这里只负责"取到指令 + 把调用方给的输入填进占位符 + 留出处"，
// 不把指令当数据、不替模型下结论。真正按指令分析由调用方（人或 AI）做。
import {int, num, provenance} from '../core/schema.mjs';
import {guardedCall as callTool} from '../core/budget.mjs';

function instructionTextOf(raw, tool) {
  if (typeof raw === 'string') return raw;
  const d = raw?.data ?? raw;
  if (typeof d === 'string') return d;
  throw new Error(`${tool} 响应缺少指令文本（data 不是字符串）`);
}

/**
 * 指令类回包 → {tool, text, templateText?, chars, substitutions, provenance}
 * substitutions 用于把模板里的 {{name}} 换成调用方给的输入；不改指令正文。
 */
export function instructionFromResponse(raw, {tool, args = null, substitutions = null} = {}) {
  const templateText = instructionTextOf(raw, tool);
  let text = templateText;
  if (substitutions) {
    for (const [key, value] of Object.entries(substitutions)) {
      text = text.split(`{{${key}}}`).join(String(value ?? ''));
    }
  }
  return {
    tool,
    text,
    ...(substitutions ? {templateText} : {}),
    chars: text.length,
    substitutions: substitutions ? Object.keys(substitutions) : [],
    provenance: provenance(tool, args ?? {}),
  };
}

/** category_voc：只给站点，回的是 VOC 分析指令（不是 VOC 结果） */
export async function fetchCategoryVoc({site = 'US'} = {}) {
  const args = {amz_site: site};
  return instructionFromResponse(await callTool('category_voc', args), {tool: 'category_voc', args});
}

/** category_voc_basedata → 类目月销 Top200 的底数（字段见下）；实测一次约 200 积分 */
export function fromVocBasedata(raw, {nodeId = null, site = 'US'} = {}) {
  if (typeof raw === 'string') {
    throw new Error(`category_voc_basedata 返回字符串（${raw.slice(0, 80)}）：没有类目底数`);
  }
  const rows = raw?.data ?? raw;
  if (!Array.isArray(rows)) throw new Error('category_voc_basedata 的 data 不是数组');
  const products = rows.map((r) => ({
    asin: r?.asin ? String(r.asin) : null,
    title: r?.title ? String(r.title) : null,
    brand: r?.brand ? String(r.brand) : null,
    price: num(r?.price),
    productDescription: r?.product_description ? String(r.product_description) : null,
    monthlySalesVolume: int(r?.monthly_sales_volume),
    customerSay: r?.customer_say ?? null,
    customerSayDetails: Array.isArray(r?.customer_say_details) ? r.customer_say_details : [],
    raw: r,
  }));
  return {
    nodeId: nodeId === null || nodeId === undefined ? null : String(nodeId),
    site,
    products,
    count: products.length,
    provenance: provenance('category_voc_basedata', {
      ...(nodeId === null || nodeId === undefined ? {} : {node_id: String(nodeId)}),
      amz_site: site,
    }),
  };
}

export async function fetchCategoryVocBasedata(nodeId, {site = 'US'} = {}) {
  if (!nodeId) throw new Error('category_voc_basedata 需要 nodeId');
  const raw = await callTool('category_voc_basedata', {node_id: String(nodeId), amz_site: site});
  return fromVocBasedata(raw, {nodeId: String(nodeId), site});
}

/** product_financial_analysis：回的是财务测算指令框架，不是算好的账 */
export async function fetchProductFinancialInstructions(productName, {site = 'US'} = {}) {
  if (!productName) throw new Error('product_financial_analysis 需要 product_name');
  const args = {product_name: String(productName), site};
  return instructionFromResponse(await callTool('product_financial_analysis', args), {
    tool: 'product_financial_analysis',
    args,
  });
}

/** global_consumer_preference_analysis：跨站布局指令模板，占位符用调用方给的输入填 */
export async function fetchGlobalPreferenceInstructions(productName, productDefinition) {
  if (!productName || !productDefinition) {
    throw new Error('global_consumer_preference_analysis 需要 product_name 和 product_definition');
  }
  const args = {product_name: String(productName), product_definition: String(productDefinition)};
  return instructionFromResponse(await callTool('global_consumer_preference_analysis', args), {
    tool: 'global_consumer_preference_analysis',
    args,
    substitutions: {product_name: args.product_name, product_definition: args.product_definition},
  });
}
