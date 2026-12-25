// _cli-realtime-products-helpers.mjs — cli-realtime-products 系列测试共用的假 call 与无等待 sleep。
// 不是测试文件（不以 .test.mjs 结尾），node --test 不会单独跑它。
/** 按端点名排好的假回包，按调用顺序取；记下每次调用的端点和参数 */
export function fakeCli(responses) {
  const calls = [];
  const call = (endpoint, params, opts) => {
    calls.push({endpoint, params, opts});
    const next = responses[endpoint];
    if (!next || !next.length) throw new Error(`测试没给 ${endpoint} 准备回包`);
    const one = next.shift();
    if (one instanceof Error) throw one;
    return one;
  };
  return {calls, call};
}
export const noSleep = async () => {};
