# ADR-0003：tag 触发的发布草稿与可核对的工件

- **状态**：Accepted
- **日期**：2026-12-15
- **相关**：`.github/workflows/release.yml`、`scripts/release/release.mjs`、`README.md` 的“发版（草稿 Release）”、ADR-0001、ADR-0002

## 背景

仓库已有 SemVer tag（v1.0.0 / v1.0.1 / v1.0.2）和 `CHANGELOG.md`，但没有发版校验：tag、`package.json` 和 CHANGELOG 可以写得不一致；没有固定的发布工件（源码包、校验和、SBOM、说明）；每一步靠人记。另一方面，`AGENTS.md` 写明“不做真实发布”，且当时是私有仓库、没有服务器端分支保护。自动把 release 公开会绕过人的确认。

## 决策

### 1. 只自动建草稿，不自动公开

- 新增 `.github/workflows/release.yml`：推 `v*` tag 或手动指定已有 tag 触发；`permissions: contents: write` 只用于创建 draft release 与上传附件，使用官方 `actions/checkout`、`actions/setup-node`、`actions/upload-artifact` 与 GitHub 托管 runner 预装的 `gh`，不引入第三方发布 action。
- 触发后先跑 `scripts/release/release.mjs --tag="$TAG" --strict-tag`，再跑 lint、format、typecheck、arch、SAST、审计、`npm test`、`gate:fast`；通过后生成工件并用 `gh release create --draft --verify-tag` 建草稿，不传 `--latest`，不自动改发布状态。
- 同名 release 已存在时 workflow 主动失败，不覆盖已有发布或草稿；重试需先到 GitHub 处理旧草稿。这是有意的“停下等人”，不是幂等替换。

### 2. 本地脚本先做可测试的校验与工件

- `scripts/release/release.mjs` 是 `// @ts-check`；`npm run release:verify` 校验 `tag === package.json version`、CHANGELOG 存在该版本段落，且 `[未发布]` 无正文；`--strict-tag` 进一步要求 tag 指向 HEAD。
- `--build` / `npm run release:build` 要求已跟踪工作区干净、tag 存在；用 `git archive` 只打包已跟踪文件（不夹带 `out/`、原始留痕或凭证），生成：
  - `sorftime-workflow-<version>.zip`；
  - `SHA256SUMS`（zip、SBOM、说明三个文件的 sha256）；
  - `sbom.cdx.json`（`npm sbom --sbom-format=cyclonedx --sbom-type=application`）；
  - `release-notes.md`（CHANGELOG 同版本段落原文）；
  - `manifest.json`（version、tag、commit、archive sha256、generatedAt 等）。
- 工件写 `out/release/<tag>/`（已在 gitignore 的 `out/` 下）；脚本不创建 tag、不 push、不调用 GitHub API。
- 新增 `tests/release.test.mjs`：版本/未发布段校验、在临时 git 仓库里真实 `git archive` + 校验和/说明/清单、tag 不在 HEAD 时拒绝，以及 workflow 的静态约定（tag 触发、draft、contents write）。

### 3. 不自动升版本、不在本轮发布

- 写这份 ADR 时 `package.json` 仍是 1.0.2、`CHANGELOG.md` 的 `[未发布]` 有内容。这是当时“未准备发版”的事实：`npm run release:verify` 当时应失败并提示先升版。
- 当时不改版本号、不创建本地 tag、不 push、不触发 GitHub workflow；等运行者决定下一次版本号，再按 README 的步骤升版、提交、打 tag。后续 v1.0.3 的升版和草稿 Release 由另行确认的发布准备完成，不改变“自动化不自行决定版本”这条规则。

## 后果

- **得到**：tag 与版本/说明不一致时，release workflow 在早期就失败；草稿附带可复核的源码归档、sha256、SBOM 与说明；本地可先验证同一套逻辑；草稿公开仍由人点击。
- **代价与限制**：
  - 没有产物签名、GitHub artifact attestation 或可验证构建来源；SHA256SUMS 不是抗篡改的签名。SBOM 是 npm 生成的内容清单，不能证明依赖没有漏洞。截至 2026-12-15，GitHub artifact attestations 在 Free/Pro/Team 只对公开仓库开放（私有仓库需要 Enterprise Cloud），所以没有在 release workflow 里添加一个当前必然失败的 attest 步骤；以后升级计划或公开仓库时再开。
  - Release workflow 还没在 GitHub 上实际跑过（这些提交尚未推送），本地验证只覆盖脚本和 YAML 格式/静态约定；第一次推 tag 时要先看 run 日志与草稿内容。
  - Actions 仍按版本 tag 引用，没有锁到 commit SHA；发布权限 `contents: write` 是该 job 必需但也比只读 CI 宽，应避免在该 job 执行任意不受信 PR 代码（它只由 tag / 手动触发）。
  - 没有自动 bump、自动生成 tag 或自动发布；这些是刻意不做的。
