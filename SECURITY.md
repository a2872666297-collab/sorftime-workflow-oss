# 安全说明

## 报告问题

本仓库是公开仓库。发现凭证泄露、供应链风险或可被滥用的漏洞时，请不要开公开 issue 附带利用细节。

- 请通过 GitHub 仓库的私密漏洞报告入口（Security → Report a vulnerability）交给仓库维护者；若该入口不可用，直接联系仓库所有者。
- 报告里只写复现所需的最少信息；不要粘贴真实 API key、Cookie、MCP Authorization 或 webhook 地址。需要样例时用明显的假令牌。
- 确认后先止损（撤销/轮换凭证、删除暴露文件），再写修复和回归测试。

## 凭证放在哪里

- Sorftime MCP 的 Authorization 在 `~/.codex/config.toml` 的 `[mcp_servers.sorftime.http_headers]`，或由 `SORFTIME_MCP_ENDPOINT` / `SORFTIME_MCP_AUTH` 覆盖。
- sorftime-cli 的凭证在 `~/.sorftime/config.json`；本地/云端 AI 凭证在环境变量或 `~/.sorftime/ai.json`。
- 失败告警 webhook 只从 `SORFTIME_ALERT_WEBHOOK` 读取；它可能含 token，按密钥对待，不进代码、日志、台账、文档或备份。
- 代码只按需读取凭证发请求；不打印、不写报告、不写留痕。不要运行会打印密钥前缀的命令。
- 备份范围刻意不包含凭证。换机后凭证需要重新配置，不能从 `out/backup/` 还原。

## 仓库已有的安全控制

- `npm run secrets:history`：gitleaks 扫整个仓库和全部历史（CI 阻断）；`secrets:staged` 在提交前扫暂存内容。
- `npm run audit:deps`：根目录与视频子项目两份锁文件的 `npm audit`，高危/严重级阻断；白名单必须写原因和日期，过期条目失效。
- `npm run lint:security`：ESLint security 规则；代码本身导致的高危项阻断，中低危只报告。
- CI 使用 `permissions: contents: read`、npm ci 和固定版本+校验和的 gitleaks；数据调用默认走额度守卫并写留痕/台账。
- Release workflow 由 `v*` tag 或手动指定已有 tag 触发，权限只有 `contents: write`（用于建草稿 release），不会自动公开；它先校验 tag 和版本，再生成并附上 CycloneDX SBOM、SHA256SUMS、源码 zip 和说明。SHA256SUMS 只证明文件内容，不是签名，也不证明构建来源。
- 测试离线且使用假 MCP 端点；`SORFTIME_OFFLINE=1` 下 CLI 通道直接拒绝，避免测试发真实请求。

## 已知限制

- 需由维护者在仓库设置里开启分支保护与 CI 必需检查；开启前，本地 pre-push 和人工纪律是补偿控制，不是服务器端保证。
- 预提交钩子可用 `--no-verify` 绕过；绕过时 CI 仍会检查，但不能把本地绿灯当安全证明。
- SAST 是规则型启发式扫描，不能替代人工威胁建模、代码审查或独立审计；仓库里没有正式威胁模型。
- Actions 仍按 tag 引用而非 commit SHA；供应链更严格的固定方式、产物签名、构建来源证明（attestation）尚未落地。SBOM 和校验和已随 release 草稿生成；公开仓库可后续开启 GitHub artifact attestations 或接入外部签名。
- 项目没有沙箱执行环境；本地脚本继承当前用户的文件与网络权限。真正的隔离靠运行环境/宿主，不要把它当成多租户隔离。
- 默认备份与原数据通常在同一块盘，防误删/逻辑损坏但不防磁盘故障；需要离机副本时把备份 `--dir=` 指到另一块盘或受控同步盘，并确认同步盘本身的访问控制。

## 依赖与供应链

- 依赖版本由 `package-lock.json` 固定，CI 用 `npm ci`。
- 新增依赖前先确认必要性和维护状态；安全公告的例外只能在 `security/audit-allowlist.json` 里写清理由、加入日期和到期日。
- Dependabot 周更打开更新 PR；合并前必须修到 CI 绿，跨大版本升级要看变更和兼容要求。

## 事件处理顺序

1. 止损：撤销/轮换泄露的凭证，必要时暂停相关自动任务。
2. 保留证据：不要重写或清空原始留痕；用快照和调用台账查范围。
3. 修复：改代码并补离线回归测试；如果凭证曾进入历史，按凭证轮换处理，不能只删当前文件。
4. 复盘：写清影响、恢复步骤、检测缺口和不会再犯的检查（新增测试、扫描规则或文档）。
