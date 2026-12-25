// is-main.mjs — CLI 入口判断集中一处：直接 `node 文件.mjs` 时 true，被 import 时 false。
// 解析成绝对路径并忽略大小写（Windows 盘符/目录大小写常不一致），替代各入口手写的多种写法。
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

/** @param {string} [moduleUrl] 调用模块的 import.meta.url（默认即当前模块） */
export function isMainModule(moduleUrl = import.meta.url) {
  if (!process.argv[1]) return false;
  return resolve(process.argv[1]).toLowerCase() === resolve(fileURLToPath(moduleUrl)).toLowerCase();
}
