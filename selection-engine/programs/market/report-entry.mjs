// report-entry.mjs — 市场体检渲染的分发入口（RENDER / renderMarket）（从 report.mjs 按职责拆出）

import {renderStructure, renderVoice} from './stage34-render.mjs';
import {MISSING} from './report-core.mjs';
import {renderDiscover, renderKeywords, renderPreference, renderTrend} from './report-views-a.mjs';
import {
  renderCompliance,
  renderCreator,
  renderFavorites,
  renderHistory,
  renderKeyword,
  renderMercado,
  renderMonitoring,
  renderSeller,
  renderSocial,
  renderTree,
} from './report-views-b.mjs';
import {renderCategory} from './report-category.mjs';

export const RENDER = {
  preference: renderPreference,
  category: renderCategory,
  discover: renderDiscover,
  keywords: renderKeywords,
  favorites: renderFavorites,
  trend: renderTrend,
  keyword: renderKeyword,
  seller: renderSeller,
  creator: renderCreator,
  social: renderSocial,
  compliance: renderCompliance,
  history: renderHistory,
  tree: renderTree,
  mercado: renderMercado,
  monitoring: renderMonitoring,
  structure: renderStructure,
  voice: renderVoice,
};
export function renderMarket(out) {
  const fn = RENDER[out.view];
  if (!fn) throw new Error(`没有这种体检视角：${out.view}`);
  let md = fn(out);
  if (out.errors?.length)
    md += '\n## 没取到的\n\n' + out.errors.map((e) => `- ${e.step}：${e.error}`).join('\n') + '\n';
  if (md.includes('undefined')) md = md.replaceAll('undefined', MISSING);
  return md;
}
