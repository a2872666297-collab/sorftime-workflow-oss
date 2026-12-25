// run-args.mjs — 蓝海相关 CLI 脚本共用的 --name=value 读取与数字转换（不依赖 run-cli 的大段帮助文案）
export const arg = (name, dflt = null) => {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.split('=').slice(1).join('=') : dflt;
};

export const numArg = (v, d) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : d;
};
