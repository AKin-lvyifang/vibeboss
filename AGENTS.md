# VibeBoss（本仓库）

VibeBoss 是基于 T3 Code 的分支，对外只叫 VibeBoss（界面里不出现 T3）。内核持续跟进 T3：仓库不会自动同步，定期手动合并 `upstream/main`。

这一节只写在这个仓库里做事的硬规矩，保持短。细则在项目记忆（`.vibeboss-memory/`，只在本机，VibeBoss 会话会告知位置）的 `spec/` 里，用到时再读，这里不重复：做界面读 `design-taste.md` 和 `手机宽度布局.md`，发版和合并 PR 读 `发版与PR权限.md`，叫法查 `术语表.md`，排查故障先找 `排查-*.md`。新定的长期规矩也写进 `spec/`，这里只加一句指向。下面的英文部分是 T3 上游的原文，讲这个代码库怎么干活；和这一节冲突时以这一节为准。

- 先用 T3 已有的能力和规范（组件、设置、RPC、`delegate_task`、Boring sidebar 等），缺什么再加；不另起一套。
- 新功能放新文件（`vibeboss/`、`VibeBoss*`），上游文件只加入口；要藏的上游功能用过滤，不删。这样合并上游时冲突少。
- 合并上游后跑 `vp run vibeboss:rebrand`，再按 `docs/更新/` 各篇的「合并上游注意」检查。保留 `LICENSE` 里 T3 的版权声明（MIT 要求）。
- 用户能看到的地方严禁出现「T3 Code」（界面、翻译、系统权限弹窗、安装包说明）。新写的文案直接写 VibeBoss；提交前检查会跑 `vp run vibeboss:brand-check` 拦住漏网的；发版前用 `--artifact` 查安装包。
- 每个功能写一篇 PRD：动手的人边做边写到主工作目录（`git worktree list` 的第一行）的 `docs/更新/`，格式见那里的 README；主控的方案放 `docs/claude建议/`。这两个文件夹只留本机，已在 .gitignore 里忽略，不提交，功能分支的工作副本里没有。英文部分 Documentation、Plans 两节管的是公开文档，不管这两个文件夹。
- 没有手机 App，只做桌面和网页。英文部分要求检查 mobile 的地方不适用，`apps/mobile` 不用跟着改。
- 网页版会在手机浏览器里用：写或改任何页面、弹窗、面板时，同时做好手机宽度的布局，交付前在 390px 和 360px 宽度实际操作一遍，不能有滑不到、点不到的内容。动手前先读项目记忆的 `spec/手机宽度布局.md`。
- PR 说明按 `.github/pull_request_template.md` 写全五节：问题、改动、影响范围、验证、合并上游注意。用大白话，没测的要写明，不附截图。缺标题或留空过不了「PR 说明检查」。英文部分的 Surfaces 一节不用写。发版和合并上游的 PR 用自己的格式。
- 不跑 evals：改默认规则、提示词、工具描述这类给模型看的文字，不需要跑 `evals/`，英文部分 Evals 一节不适用。

## Review guidelines

评审外部 PR 时，按 [SECURITY.md 的评审规则](SECURITY.md#review-guidelines)重点查恶意代码、模型调用被劫持、登录和远程校验被绕过，有依据的严重问题按 P0/P1 报告。
合并上游的大 PR 优先看与上游不一致的部分，没看完要写明范围。

# Working in this codebase

VibeBoss is a desktop workbench for coding and office agents. A Node WebSocket server wraps provider CLIs and agents (Codex, Claude Code, Antigravity, and ACP agents such as Doubao Work) and serves web, desktop, and mobile clients. Users bring their own subscriptions.

## What we do not compromise on

### 1. Open at the core

All the code is public under MIT. The license covers source code only, not names or branding; see [TRADEMARK.md](TRADEMARK.md).

### 2. Performance without compromise

We regularly audit for performance regressions, often caused by sending too much data over websockets, css animations causing gpu spikes, lists being hard to render, and more. Make sure all changes are considerate of performance impact.

### 3. Remote ready

The websocket layer enables remote use: connecting directly over the local network or through Tailscale. VibeBoss never sends users to a hosted web app; pairing links are always direct. Make sure new features work over a remote connection.

### 4. Multi-surface

There are 3 app surfaces: **web**, **desktop**, and **mobile**.

**Desktop** is what users install. It is a full Electron app that bundles the server runner, and it can act as the host server for remote connections.

**Web** is the same UI served locally by the server.

**Mobile** is a React Native app that connects to a server to control work remotely.

## How to approach changes

Prefer ambitious ideas, simple systems, and software that feels obvious. Do not preserve complexity just because it already exists. Do not introduce machinery because it looks architecturally impressive. Understand the real constraint, then fight for the smallest model that makes the correct behavior unsurprising.

Channel both "measure twice, cut once" and "yagni". Fight scope creep. Try to honor the dev's intent in both a minimal and realistic fashion.

The rest of this document is meant to help you navigate the codebase and make changes effectively. Think of these instructions less as "hard rules", more as "good defaults". The developer's preferences should be able to override anything here.

Of note: Most contributions come from agents running inside VibeBoss itself, often controlled remotely. This means you should be careful about accessing data, killing dev servers, and other things that may damage the VibeBoss instance that the contributor is using.

## Terminology

- **you** = the agent reading this file. **we / us / maintainers** = the people maintaining VibeBoss. **user** = person driving agents in VibeBoss. **agent** = agent running inside VibeBoss.

## Before you propose or ship

- **Fix the cause before adding UI.** Try a better default, automatic detection, or removing the confusing state. Don't propose new steps, settings, warnings or badges unless asked. Honest errors and a warning before deleting data are fine. Never make the everyday view worse for a rare case.
- **Protect the core paths:** startup, opening a thread, sending a message, starting a turn, streaming. If the normal case now waits on anything new, time it before and after in a repo the size of this one and put both numbers in the PR. A rare bug does not justify a delay on every message.
- **Protect mobile updates and GitHub quota.** Before you call a PR ready, check whether it changes the `apps/mobile` native fingerprint or makes more GitHub requests. If it does, say so first.
- **Don't kill the user's work.** Restarting a provider session can kill dev servers, databases and jobs. Before a restart the user didn't ask for (compaction, suggestions, updates, cleanup), check for them and skip it if any are running.
- **Don't bury the cost.** Right after the problem and fix, say what gets slower, restarts, disappears, changes by default, or went untested on a main path. Use plain words. If there is nothing, add nothing.
- **Trust the model.** Give agents the goal, context and tools, and try the simplest instruction first. Add prompt rules, output repair or restrictions only for a failure you have seen in a current model.
- **Keep the diff the size of the ask.** If it doubles, stop, look for a simpler design, and tell the developer. Fix review findings a real user would hit, plus data loss and your own regressions. Decline the rest with a reason. Never edit review rules to pass review.
- **Don't rewrite Theo's words.** If `git blame` shows Theo last touched any copy (docs, FAQ, descriptions), warn the contributor and get Theo's approval before changing it. Removals are usually fine, but be careful.
- **Finish the job.** "Revert it" includes opening the PR, with no screenshots. If it isn't clear what to revert, ask first. Say "fixed" only after you saw it fail and then pass. If a change touches saved data or sign-in, test it on a copy of an existing install.

## Protect the running app

Use your judgment on defaults. If the developer's request conflicts with a rule here, follow the request and say which rule you broke. Still ask before losing data, opening a security hole, touching the live install, publishing a release, or changing other people's PRs.

- Keep `~/.vibeboss/userdata` read-only. Never serve from it, clean it up or symlink it into dev. Copy settings or secrets only when needed. Linked worktrees seed automatically from small databases.
- For fresh history, stop the target dev server and check disk space first. Migration replaces the destination database with a filtered snapshot of `statev2.sqlite`. In a linked worktree, run `vp run migrate-dev-db`. In a plain clone or main checkout, run `vp run migrate-dev-db --base-dir .t3` then `vp run dev --home-dir .t3` from the repo root.
- Keep servers, Metro and builds attached to your shell unless asked otherwise. Use the harness stop command (`vp` may leave children running). Never kill by name, path or pattern. Only kill a PID captured at launch or, on Linux, the owner of your port from `ss -H -ltnp` after verifying `/proc/<pid>/cwd` is your worktree.
- Bound ad hoc build, bundle and replay loops. On Linux use `systemd-run --user --scope --quiet --collect --slice-inherit -p MemoryMax=4G -p MemorySwapMax=0 -- timeout -k 10 300 <command>`. Where unavailable, cap item count and runtime. After exit 137, shrink the job before retrying.

## Working locally

- Wait while `.t3/setup-running` names a live PID. Never race installs. Check `.t3/setup-failed` for errors. If no `.t3/setup-*` marker exists, run `vp i`. Put extra worktrees next to this one and remove them when done.
- [Dev setup, ports and auth](docs/operations/00_development.md). Keep browser dev single-origin for remote users. Leave `VITE_HTTP_URL` and `VITE_WS_URL` unset.
- To share, run `vp run dev --share --home-dir .t3` from the repo root and give the user the full `pairingUrl:` unopened. Never consume their link or configure `tailscale serve` manually. Mint a replacement with `node apps/server/src/bin.ts pair --base-dir .t3` from the same root.

## Hit every surface

The most common defect here is fixing only the path you tested.

- Ship user-visible changes together on web, desktop (Electron wraps web), `apps/mobile` and `apps/mobile-nitro`. Follow [client parity](docs/internals/18_client-parity.md). Only platform-specific work or a missing existing feature excuses an omission. Never defer a client on a new feature. Core shortcuts include iPad hardware keyboards on both mobile clients.
- Check chat, Settings, command palette and keybindings. Every way in needs a way out and a way to see it (snooze, find snoozed threads, unsnooze). Check local, remote, relay and tunnel use across devices and environments.
- Decide support for each [provider adapter](docs/internals/03_providers.md). Gate behavior on capabilities and keep accounts separate by provider instance.
- Put non-rendering client logic in `packages/client-runtime` even for one client. Search the runtime and every app for copies and fix them together.
- Add each command field to both the wire schema in `packages/contracts` and the matching MCP input. Expose user commands through a shared service reachable by MCP and scheduled tasks.
- [Translate UI changes](docs/internals/14_i18n.md). Run `vp run i18n:generate` in each affected app (`apps/web`, `apps/desktop`, or `apps/mobile` for both mobile clients). Translate the catalogs and run `vp run i18n:check` at the root. Marketing uses `apps/marketing/src/i18n`.

## Taste

Consult the [internal docs](docs/README.md#internals) for unfamiliar constraints or when crossing a trust boundary.

- Complexity belongs at the adapter boundary. Orchestration stays pure, UI stays dumb. Prefer inferred types. Avoid `any`.
- Keep contracts to schemas and small derived helpers. Use `packages/shared` subpath exports for server/client utilities. No barrel exports in `packages/shared`.
- In `apps/server`, keep transport handlers thin. Use [Effect services](docs/internals/02_effect-services.md) with `Effect.fn("Service.operation")`. For Effect API questions see `.repos/effect/LLMS.md`. Never edit or import vendored `.repos/` references. For sparse checkouts use `git show origin/main:.repos/<path>`.
- Client mutations use `createEnvironmentRpcCommand`. Declare protected methods in `CLIENT_GUARDED_RPC_SCOPES`, gate UI with `permissionAtom` and enforce access on the server. Keep raw RPC clients inside `rpc/`.
- [Web UI primitives](docs/internals/10_web-ui.md) own their styling. Derive state during render and act in handlers. Reserve effects for external synchronization and explain each with `// oxlint-disable-next-line t3code/no-unreasoned-state-sync -- <why>`. Avoid continuously repainting animations. They peg the GPU on high-refresh displays.
- Read [SECURITY.md](SECURITY.md) before audits or report triage. For auth, MCP, guest links and assets, check the [trust boundaries](docs/internals/04_environment-auth.md).

## Verifying

- Run `vp test run <files>` and `vp run check <paths>`. Omitting paths checks the entire workspace (~12 GB RAM). Plain `vp lint` and `vp check` fail on the `effecttsgo` plugin. Run Effect snippets from the owning package. Before pushing run `vp run check:changed`. Leave repo-wide checks to CI unless asked.
- Prove every fix. Keep tests only for [realistic, consequential regressions](docs/internals/15_testing.md#what-to-test) missed by existing checks. Extend existing coverage at one layer. Avoid standalone test files for single fixes. Cosmetic polish needs captures only. Keep focused coverage for orchestration, persistence, auth, git safety and provider protocols. Drain async work without sleeps or polling. Use [browser tests](docs/internals/15_testing.md#web-browser-tests) only for behavior that needs a browser. For real-app proof see [Scenarios](docs/internals/15_testing.md#scenarios).
- For visible changes the primary agent walks the integrated flow in a real client, inspects layout and interactions, and fixes rough edges. Use `test-vibeboss-app` or `test-vibeboss-mobile`. Subagents never launch dev servers. Run `vp run mobile:install <ios|android> [device-id]` before Metro. Use free Replay (dev) unless the behavior requires a real provider, then choose its cheapest suitable model.
- Before changing model-facing instructions, MCP descriptions or schemas, or generated titles, read [evals/README.md](evals/README.md) and run the relevant evals. For behavior bugs add a case that fails before the fix and passes afterward.

## Pull requests

- Only open a PR when asked. "Revert it", "ship it" and "get this in" count as asking. One request, one PR unless asked to split. Check `git remote get-url origin` before forge commands and use the matching tools. See [contribution policy](CONTRIBUTING.md#one-problem).
- Use a plain conventional title and the [PR template](.github/pull_request_template.md), including **Surfaces**, verification and model/harness credit. Capture before/after images for UI changes, except reverts, and a short video for motion or timing. Upload PR evidence to GitHub. Never commit PR-only assets.
- End commit messages with all `Co-authored-by` lines together: no blank line between them, nothing after them. GitHub drops the credit of any line outside the last paragraph.
- When babysitting, call `watch_pull_request` and end the turn. Never poll. Verify findings against source, fix real ones and explain dismissals. Stay quiet until something changes. Stop when bots are green on the latest commit.

## Documentation

Correct outdated guidance in place. Most changes need no new docs.

- Keep `docs/internals/` for durable decisions, cross-component constraints and traps the code can't explain. Link to source. Skip field lists, control flow, file catalogs and PR summaries. Comment only on a constraint the code cannot show (1–4 lines).
- `docs/user/` helps users accomplish tasks. Maintainer runbooks belong in `docs/operations/`. Track work in issues or project items. Keep plans, research and scratch files outside the worktree.
