# ADR-0004：三套模型金标加本地一键入口，但不塞进托管 CI

- **状态**：Accepted
- **日期**：2026-12-15
- **相关**：`scripts/evals/model-goldens.mjs`、`selection-engine/audit/{rival-word,same-goods,seller-lens}-eval.mjs`、`README.md`

## 背景

三套本地模型金标（搜词对口 26 道、同种货 70 对、中国卖家常识闸 118 条）已经各自有评估脚本和门槛，但只能分别手敲三条长命令，没有统一退出码或运行记录。它们依赖本机 Ollama 的 `gemma4-26b:latest`，只消耗本地推理，0 Sorftime 积分。

托管 CI runner 没有用户的 Ollama、模型权重和 GPU，也还没配自托管 runner。把它们直接塞进 `gate`/CI 会让没有模型的干净环境永远失败，或者需要用假模型自欺欺人。

## 决策

1. 新增 `scripts/evals/model-goldens.mjs` 和 `npm run eval:models`：先 `localAvailable({refetch:true})` 检查 Ollama 与模型，再依次执行三套现有评估脚本（不改门槛和考题）。
2. 退出码分三种：`0` 三套全过；`1` 有套件没通过；`2` 模型/服务不可用或离线环境。模型不在时不假装通过。
3. 支持 `--check`（只查环境）、`--suite=rival-word|same-goods|seller-lens`（只跑指定套件）和 `--help`。每套的完整输出照常打印。
4. 每次运行把返回值、用时、模型、完整 stdout/stderr 写进 `out/audit/model-goldens/model-goldens-<时间>.json` 和 `latest.json`（`out/` 已忽略，且 `out/audit` 在备份范围里）。
5. 不把 `eval:models` 放进 `gate`/CI，也不创建系统定时任务。只写进 README/CONTRIBUTING 的本地检查与发版前建议；等以后有自托管 runner 再考虑自动跑。

## 后果

- 一次命令就能拿到三套金标的通过/失败结论和可追溯的原始输出；改提示词、换模型或发版前不再靠记三条命令。
- 实测（2026-12-15，本机 Ollama）：三套都通过——搜词对口约 14.5s、同种货约 11.2s、常识闸约 29.0s（合计约 55s，0 Sorftime 积分）。
- 局限没有消失：它仍然不是托管 CI 的自动门禁；模型可用性和 GPU 状态由本机决定。三套门槛是原来就写在各脚本里的自定线，不是统计保证；不跑就不知道回归没有。
