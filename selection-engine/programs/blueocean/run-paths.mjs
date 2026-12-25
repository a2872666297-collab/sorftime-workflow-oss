// run-paths.mjs — 蓝海主程序的路径与动态加载助手（从 blueocean.mjs 拆出，行为不变）
import {join} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

const HERE = fileURLToPath(new URL('../', import.meta.url));
const REPO = join(HERE, '..', '..');
const mod = (rel) => pathToFileURL(join(REPO, rel)).href;

export {HERE, REPO, mod};
