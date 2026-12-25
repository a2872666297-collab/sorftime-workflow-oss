// run-account-screen.mjs — 蓝海：算账闭环（拿货价/关税/头程/毛利/货源/首单/商业预算/扣广告后硬门）
// （2026-12-18 从 blueocean.mjs 拆出；2026-12-25 独立子步骤拆到 run-account-screen-helpers.mjs，行为不变）
import {join} from 'node:path';
import {
  accountStrictTailResult,
  applyAdBillToAccount,
  applyQuoteGradeGates,
  applyStrictGateMerges,
  buildCapitalSnapshot,
  finalizeAccountAfterAdsWith,
  screenCommercialBudget,
} from './run-account-screen-helpers.mjs';

export function createAccountStages(ctx) {
  const {
    SITE,
    CUR,
    ACCOUNT_N,
    MIN_MARGIN_PCT,
    P_MOQ_MAX,
    P_BUDGET_CNY,
    POLICY,
    PROFILE,
    LIVE_FX,
    REPO,
    num,
    log,
    cnyPerCurrency,
    amazonAdapterFor,
    accountPick,
    accountVerdict,
    landedUnitCost,
    strictAccountGate,
    commercialBudgetVerdict,
  } = ctx;

  // 算账闭环（2026-12-11 用户定调）：给排前面的候选跑货源 + 成本 + 毛利。
  // 用深挖同一套 runDeepDive（1688 报价 → 关税 → 头程 → 佣金/履约/退货 → 毛利），
  // 没报价、账不全、毛利低于自定线的从候选拿掉；没轮到的候选只能叫"线索"。
  const account = {limit: ACCOUNT_N, accounted: 0, dropped: [], stopped: null, minMarginPct: MIN_MARGIN_PCT};
  let accountAdapter = null;
  let accountAdapterTried = false;
  const accountDay = new Date().toISOString().slice(0, 10);

  /** 算账阶段：ok=passed、bad=rejected、watch/unknown=pending（最终按待人工） */
  async function accountScreen(p, state, {beforeAds = false} = {}) {
    if (ACCOUNT_N <= 0) {
      p.economicsStatus = 'not_run';
      p.account = {
        ...(p.account ?? {}),
        level: 'unknown',
        reasons: ['算账没开，经营证据不完整（仍按证据等级继续）'],
        missingCodes: ['ACCOUNT_NOT_RUN'],
        failureCodes: [],
      };
      return {
        status: 'manual',
        stage: 'account',
        reason: '算账没开，经营证据不完整（仍按证据等级继续）',
        reasonCodes: ['ACCOUNT_NOT_RUN'],
      };
    }
    // Defense in depth：资格门漏下来的无效售价也必须在调用 1688 之前停，不能先花 100 多积分再算不出。
    if (!(Number(p.price) > 0)) {
      p.economicsStatus = 'pending';
      return {
        status: 'manual',
        stage: 'account',
        reason: `没有有效售价（price=${p.price ?? '缺'}），未进入算账，未花积分`,
        reasonCodes: ['SALE_PRICE_UNKNOWN'],
      };
    }
    const need = ctx.canSpend('account', state);
    if (!need.ok) return {status: 'unchecked', stage: 'account', reason: need.reason};
    if (!accountAdapterTried) {
      accountAdapterTried = true;
      try {
        accountAdapter = await amazonAdapterFor({site: SITE, cacheRoot: join(REPO, 'out/cache'), day: accountDay});
      } catch (e) {
        account.stopped = `适配器没建起来：${String(e?.message ?? e).slice(0, 100)}`;
      }
    }
    if (!accountAdapter) return {status: 'unchecked', stage: 'account', reason: account.stopped ?? '适配器没建起来'};
    try {
      const r = await accountPick({pick: p, adapter: accountAdapter, site: SITE, log});
      const v = accountVerdict(r.account, {minMarginPct: MIN_MARGIN_PCT});
      const q = r.account.quote;
      applyQuoteGradeGates(v, q, P_MOQ_MAX);
      // 首单占用只算要先垫的到岸成本（货款 + 关税 + 头程）；佣金/履约/退货是成交后扣费，不混进来。
      const landedCost = landedUnitCost(r.account);
      const cashLocal = landedCost !== null ? Math.round(landedCost * POLICY.testUnits * 100) / 100 : null;
      const siteCurrency = SITE === 'US' ? 'USD' : SITE === 'GB' ? 'GBP' : 'EUR';
      const fxRate = cnyPerCurrency(LIVE_FX, siteCurrency);
      const firstCashCny = cashLocal !== null && fxRate !== null ? Math.round(cashLocal * fxRate) : null;
      p.firstOrder = {
        units: POLICY.testUnits,
        days: POLICY.testDays,
        landedUnitCost: landedCost,
        cashLocal,
        cashCny: firstCashCny,
        budgetCny: P_BUDGET_CNY,
        currency: SITE === 'US' ? 'CNY' : CUR,
        fx: {
          ok: LIVE_FX.ok,
          date: LIVE_FX.date ?? null,
          source: LIVE_FX.source ?? null,
          rate: fxRate,
          stale: Boolean(LIVE_FX.stale),
        },
        note:
          firstCashCny === null
            ? landedCost === null
              ? '首单到岸成本缺项，首批现金未折算成人民币'
              : '汇率没取到，首批现金未折算成人民币'
            : null,
      };
      p.account = {
        ...r.account,
        level: v.level,
        reasons: v.reasons,
        minMarginPct: MIN_MARGIN_PCT,
        failureCodes: [...new Set(v.failureCodes ?? [])],
        missingCodes: [...new Set(v.missingCodes ?? [])],
        // 2026-12-25：1688 库存 0 的提醒（不计入等级，只展示）
        reminders: [...new Set(v.reminders ?? [])],
      };
      account.accounted += 1;
      if (beforeAds) {
        // 先做不带广告账的算账。只有“证据完整且确实不达线”才 rejected；
        // 缺报价、缺库存、成本缺项都留 pending，不能当成已经证明不能做。
        log(
          `   算账（广告前）${p.asin}：${v.level}｜毛利 ${p.account.grossMarginPct ?? '算不出'}%｜货源 ${p.account.sourceFound ? `¥${p.account.quote?.cny ?? '?'}/件` : '没找到'}`,
        );
        if (v.failureCodes?.length) {
          account.dropped.push({asin: p.asin, title: p.title, reasons: v.reasons, account: p.account});
          p.economicsStatus = 'rejected';
          return {status: 'rejected', stage: 'account', reason: '账/货源过不去', reasonCodes: v.failureCodes};
        }
        if (v.missingCodes?.length) {
          p.economicsStatus = 'pending';
          return {
            status: 'manual',
            stage: 'account',
            reason: `证据待核实：${v.reasons.join('；') || '缺关键证据'}`,
            reasonCodes: v.missingCodes,
          };
        }
        p.economicsStatus = 'pending';
        return {status: 'pass', stage: 'account-pre'};
      }
      applyAdBillToAccount(p);
      // 最后两道硬门：扣广告后必须赚钱；1688 库存没返回（null）的缺证据不放行（库存 0 自 2026-12-25 起只提醒）。
      // 只有算出来确实 ≤0 才是已淘汰；算不出或库存没返回都进入待核实。
      const strict = strictAccountGate(p.account);
      applyStrictGateMerges(p, strict);
      log(
        `   算账 ${p.asin}：${v.level}｜毛利 ${p.account.grossMarginPct ?? '算不出'}%｜货源 ${p.account.sourceFound ? `¥${p.account.quote?.cny ?? '?'}/件` : p.account.quote?.placeholder === true ? '1688 详情全零占位（unknown）' : '没找到'}${p.account.quote?.placeholder !== true && p.account.quote?.stock === 0 && !(p.account.quote?.priceBasis === 'similar-listing' || p.account.quote?.matchReason) ? '｜库存 0' : ''}`,
      );
      if (strict.failureCodes?.length) {
        p.account.level = 'bad';
        p.economicsStatus = 'rejected';
        account.dropped.push({asin: p.asin, title: p.title, reasons: v.reasons, account: p.account});
        return {status: 'rejected', stage: 'account', reason: '账/货源过不去', reasonCodes: strict.failureCodes};
      }
      return accountStrictTailResult(p, strict);
    } catch (e) {
      if (ctx.isBudgetStopError(e)) {
        account.stopped = String(e.message ?? '').split('\n')[0];
        p.account = {level: 'unknown', reasons: ['算账时额度到线，没算完']};
        return {status: 'unchecked', stage: 'account', reason: account.stopped};
      }
      p.account = {level: 'unknown', reasons: [`算账没跑成：${String(e?.message ?? e).slice(0, 100)}`]};
      p.economicsStatus = 'pending';
      return {status: 'manual', stage: 'account', reason: '算账没跑成'};
    }
  }

  /** 首单、广告测试、回款与测试目标销量代入资金/回本算法；月销假设在结果里明写。 */
  function capitalSnapshotFor(p) {
    return buildCapitalSnapshot(p, {POLICY, PROFILE, num, landedUnitCost});
  }

  /**
   * 商业预算核验：只在首批到岸成本、广告账、扣广告后利润都通过以后才跑。
   * 预算 = 首单到岸成本 × 测试件数 + 测试广告预算；缺一项是待核，算清且超了才淘汰。
   */
  function budgetScreen(p) {
    return screenCommercialBudget(p, {account, P_BUDGET_CNY, PROFILE, commercialBudgetVerdict});
  }

  /** adsScreen 回来后，把广告账代进算账，做最终“扣广告后>0；库存没返回(缺证据)不放行”硬门（库存 0 自 2026-12-25 起只提醒）。 */
  function finalizeAccountAfterAds(p) {
    return finalizeAccountAfterAdsWith(p, {account, strictAccountGate});
  }

  return {account, accountScreen, capitalSnapshotFor, budgetScreen, finalizeAccountAfterAds};
}
