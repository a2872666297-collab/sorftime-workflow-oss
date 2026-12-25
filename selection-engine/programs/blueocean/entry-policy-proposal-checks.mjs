// entry-policy-proposal-checks.mjs — 入口策略提议校验子步骤（从 entry-policy.mjs 拆出，行为不变）

export function applyDroppedAndOverrides(aiResult, gates, out, overrides, deps) {
  const {GATE_LABELS, cleanReason} = deps;
  // 2026-12-20 评审补：任务校验器丢弃的不合规条目也记进 rejected，不能静默消失
  for (const d of Array.isArray(aiResult?.dropped) ? aiResult.dropped : []) {
    if (!d || !d.key) continue;
    out.rejected.push({
      key: d.key,
      label: GATE_LABELS[d.key] ?? d.key,
      reason: cleanReason(d.reason) ?? '提议不合规被校验器丢弃',
    });
  }
  // 2026-12-19 复核补：显式参数/打法（--age-max-months、--price-max、--sales-max、--max-variations、--mode）
  // 覆盖的门槛强制保持硬门槛与显式值，agent 不得放宽或改软。
  const fmtGateValue = (v) =>
    v === null || v === undefined ? '不限' : typeof v === 'object' ? `${v.min}–${v.max}` : String(v);
  for (const g of gates) {
    const ov = overrides?.[g.key];
    if (!ov) continue;
    const ovValue =
      ov && typeof ov === 'object' && Object.prototype.hasOwnProperty.call(ov, 'value') ? ov.value : undefined;
    const explicitValue =
      ovValue !== undefined ? ovValue : g.baseline && typeof g.baseline === 'object' ? {...g.baseline} : g.baseline;
    const baselineText = fmtGateValue(g.baseline);
    const profileCeiling = g.ceiling;
    const profileCeilingText =
      profileCeiling === null || profileCeiling === undefined
        ? ''
        : typeof profileCeiling === 'object'
          ? `，画像能力上限 ${profileCeiling.min}–${profileCeiling.max}`
          : `，画像能力上限 ${profileCeiling}`;
    g.overridden = true;
    g.profileCeiling = profileCeiling;
    if (explicitValue === null) {
      // 明确不限（例如 --max-variations=off）：不是硬门槛，照实写“不限/不计”
      g.mode = 'soft';
      g.value = null;
      g.ceiling = null;
      g.reason = `显式覆盖：${g.label}按显式约束不限（不淘汰；画像基线 ${baselineText}${profileCeilingText}）`;
    } else {
      g.mode = 'hard';
      g.value = explicitValue;
      // 2026-12-19 三评补：ceiling 同步为显式值（避免 value > ceiling 的矛盾），原画像上限另存 profileCeiling；
      // reason 用实际覆盖值重写，不再保留“≤ 基线；不再放宽”的旧文案。
      g.ceiling = explicitValue && typeof explicitValue === 'object' ? {...explicitValue} : explicitValue;
      g.reason = `显式覆盖：${g.label}按显式参数/打法/卖家约束取 ${fmtGateValue(explicitValue)}（画像基线 ${baselineText}${profileCeilingText}）`;
    }
  }
}

export function pruneOverriddenProposals(gates, proposals, out, deps) {
  const {reject} = deps;
  for (const g of gates) {
    if (!g.overridden) continue;
    if (proposals[g.key]) reject(out, g, '显式参数/打法已定，策略不改这条');
    delete proposals[g.key];
  }
}

export function applyAgeMaxMonthsProposal(byKey, proposals, out, setApplied, deps) {
  const {cleanReason, gateNumber, reject} = deps;
  // 上架月数
  {
    const g = byKey.get('ageMaxMonths');
    const p = proposals.ageMaxMonths;
    if (p) {
      const wantSoft = p.mode === undefined ? g.mode === 'soft' : p.mode === 'soft';
      const hasValue = Object.prototype.hasOwnProperty.call(p, 'value') && p.value !== undefined;
      const val = hasValue ? gateNumber(p.value) : null;
      let bad = null;
      // 2026-12-23 用户定死：上架超过 24 个月必须硬筛淘汰。显式 --age-max-months / --mode 走上面 overrides 分支（已跳过此处）。
      if (wantSoft) bad = '上架月数是卖家定死硬线（超过 24 个月直接筛掉），不能改成软门槛';
      else if (hasValue && val === null) bad = '上架月数 value 必须是数字';
      else if (!wantSoft && val === null) bad = '上架月数硬门槛必须给数字';
      else if (val !== null && g.value === null) bad = '画像已显式不限上架月数，不能改回硬门槛';
      else if (val !== null && val < 0) bad = '上架月数不能为负';
      else if (val !== null && g.ceiling !== null && val > g.ceiling)
        bad = `上架月数 ${val} 超过画像能力上限 ${g.ceiling}`;
      else if (val !== null && val > 24) bad = `上架月数 ${val} 超过 24 个月硬线（卖家定死超 2 年硬筛）`;
      if (bad) reject(out, g, bad);
      else {
        const next = val === null ? g.value : Math.round(val);
        setApplied(g, {
          mode: wantSoft ? 'soft' : 'hard',
          value: next,
          reason: cleanReason(p.reason) ?? (wantSoft ? `超过 ${next} 个月只打标签不淘汰` : `上架 ≤ ${next} 个月`),
        });
      }
    }
  }
}

export function applyVariationProposal(byKey, proposals, out, setApplied, deps) {
  const {cleanReason, gateNumber, reject} = deps;
  // 变体数
  {
    const g = byKey.get('maxVariationCount');
    const p = proposals.maxVariationCount;
    if (p) {
      const wantSoft = p.mode === undefined ? g.mode === 'soft' : p.mode === 'soft';
      // 2026-12-19 复核修正：只有显式 value === null 才算“不限变体”；
      // 缺 value / 空串 / 非法值不能默认成 null，否则会把硬门槛绕过成不限。
      const hasValue = Object.prototype.hasOwnProperty.call(p, 'value') && p.value !== undefined;
      const explicitNull = hasValue && p.value === null;
      const val = explicitNull ? null : hasValue ? gateNumber(p.value) : null;
      let bad = null;
      if (!hasValue) bad = '变体提议缺 value（不能靠缺值改成不限变体）';
      else if (!explicitNull && val === null) bad = '变体 value 必须是数字或 null';
      else if (wantSoft && !g.unlockable && g.mode !== 'soft')
        bad = `画像能力不够，不能把变体门槛改成软门槛（上限 ${g.ceiling === null ? '不限' : `${g.ceiling} 个`}）`;
      else if (explicitNull && g.ceiling !== null) bad = `变体不限超过画像能力上限 ${g.ceiling} 个`;
      else if (val !== null && val < 0) bad = '变体数不能为负';
      else if (val !== null && g.ceiling !== null && val > g.ceiling)
        bad = `变体数 ${Math.floor(val)} 超过画像能力上限 ${g.ceiling} 个`;
      if (bad) reject(out, g, bad);
      else {
        const next = val === null ? null : Math.floor(val);
        setApplied(g, {
          mode: wantSoft || next === null ? 'soft' : 'hard',
          value: next,
          reason:
            cleanReason(p.reason) ??
            (next === null ? '不限变体' : wantSoft ? `超过 ${next} 个变体只打标签` : `最多 ${next} 个变体`),
        });
      }
    }
  }
}

export function applyCertificationProposal(byKey, proposals, out, setApplied, deps) {
  const {cleanReason, reject} = deps;
  // 认证（只有能做认证的画像才允许把“要认证就淘汰”改成软门槛）
  {
    const g = byKey.get('certification');
    const p = proposals.certification;
    if (p) {
      const wantSoft = p.mode === undefined ? g.mode === 'soft' : p.mode === 'soft';
      if (wantSoft && !g.unlockable && g.mode !== 'soft') {
        reject(out, g, '画像没有认证能力，需要认证的品必须继续硬淘汰');
      } else {
        setApplied(g, {
          mode: wantSoft ? 'soft' : 'hard',
          value: !wantSoft,
          reason: cleanReason(p.reason) ?? (wantSoft ? '需要认证只打标签不淘汰' : '需要认证的品直接淘汰'),
        });
      }
    }
  }
}

export function applyBandProposals(byKey, proposals, out, setApplied, deps) {
  const {cleanReason, gateNumber, reject} = deps;
  // 售价带 / 月销带（区间型）
  for (const [key, policyKey] of [
    ['priceBand', '售价'],
    ['salesBand', '月销'],
  ]) {
    const g = byKey.get(key);
    const p = proposals[key];
    if (!p) continue;
    const wantSoft = p.mode === undefined ? g.mode === 'soft' : p.mode === 'soft';
    const vObj = p.value && typeof p.value === 'object' ? p.value : {};
    const hasMin = Object.prototype.hasOwnProperty.call(vObj, 'min') && vObj.min !== undefined;
    const hasMax = Object.prototype.hasOwnProperty.call(vObj, 'max') && vObj.max !== undefined;
    const propMin = hasMin ? gateNumber(vObj.min) : null;
    const propMax = hasMax ? gateNumber(vObj.max) : null;
    const min = propMin === null ? g.value.min : propMin;
    const max = propMax === null ? g.value.max : propMax;
    let bad = null;
    if ((hasMin && propMin === null) || (hasMax && propMax === null)) bad = `${policyKey}带 min/max 必须是数字`;
    else if (wantSoft && !g.unlockable && g.mode !== 'soft') bad = `画像能力不够，${policyKey}带不能改成软门槛`;
    else if (!(min >= 0)) bad = `${policyKey}下限不能为负`;
    // 2026-12-23：max=null 代表不设上限（ceiling.max=null 同样视为无上限），不能再和 null 比大小
    else if (max !== null && max !== undefined && !(max > min)) bad = `${policyKey}带 ${min}–${max} 不成立`;
    else if (min < g.ceiling.min) bad = `${policyKey}下限 ${min} 低于画像允许的 ${g.ceiling.min}`;
    else if (
      max !== null &&
      max !== undefined &&
      g.ceiling.max !== null &&
      g.ceiling.max !== undefined &&
      max > g.ceiling.max
    )
      bad = `${policyKey}上限 ${max} 超过画像能力上限 ${g.ceiling.max}`;
    if (bad) reject(out, g, bad);
    else
      setApplied(g, {
        mode: wantSoft ? 'soft' : 'hard',
        value: {min, max},
        reason: cleanReason(p.reason) ?? `${policyKey}带 ${min}–${max}`,
      });
  }
}
