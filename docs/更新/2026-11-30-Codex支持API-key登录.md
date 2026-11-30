# Codex 支持 API key 登录

## 需求

想同时有两个 Codex 提供方：一个用 ChatGPT 订阅，一个用 OpenAI API key。之前设置页的 Codex 账户只能在内嵌终端里跑 `codex login`，填 key 要自己去终端。

## 做法

- 「用已有 CLI」的 Codex 账户行多一种登录方式：下拉选「API key」→ 点登录 → 填 key → 连接。服务端用 `codex login --with-api-key` 写进这个提供方的 CODEX_HOME，key 走标准输入，不进命令行参数，也不存进 VibeBoss 设置。
- 「添加提供方 → 手动配置」新建的 Codex，没填 CODEX_HOME / 独立主目录时，自动设独立主目录 `~/.codex-t3/<实例 ID>`：登录凭证单独存，聊天记录和配置照样共用 `~/.codex`。这样新加的 Codex 登录（含 API key）不会顶掉默认 Codex 或 Codex 桌面版的登录。

## 复用的 T3 能力

- 通用登录接口的多登录方式（`methods` + `methodId`）和「credentials」交互：设置页已有下拉框和填写表单，界面没改。
- Codex 独立主目录（shadow home，`shadowHomePath`）。

## 改动文件

- `apps/server/src/vibeboss/TerminalAuth.ts`（可选的 API key 方式）、新增 `TerminalAuth.test.ts`
- `apps/server/src/provider/Drivers/CodexDriver.ts`（接上 `--with-api-key`）
- `apps/web/src/components/settings/AddProviderInstanceDialog.tsx`、`.logic.ts`（新加 Codex 自动独立主目录）

## 跟进上游注意

- `CodexDriver.ts` 里 `makeTerminalAuth({ … apiKey })` 一段是 VibeBoss 加的，合上游时保留。
- `AddProviderInstanceDialog.tsx` 保存时的 `withPrivateCodexLogin(...)` 一处保留。
