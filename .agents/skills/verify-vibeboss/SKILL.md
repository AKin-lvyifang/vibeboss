---
name: verify-vibeboss
description: VibeBoss 本地验收，适用于首次启动安装引导、ACP 内置工具、服务插件与登录、豆包账户、今天页、Markdown 预览选中加入对话和个人记忆生成与整理。在待验工作副本执行，使用临时数据。
---

## 1. 启动

从仓库根目录运行，要求已装项目依赖、Node 24.13 或项目指定版本。下面的命令在同一个终端依次执行。

```sh
set -o pipefail
proof=$(mktemp -d "$PWD/node_modules/verify-vibeboss-XXXXXX")
verify="$PWD/.claude/skills/verify-vibeboss"
git status --short --branch | tee "$proof/git.log"
git rev-parse HEAD | tee -a "$proof/git.log"
(cd apps/server && node --input-type=module < "$verify/mcp.mjs") 2>&1 | tee "$proof/mcp.log"
```

脚本自己启动项目 MCP HTTP 服务，使用随机端口、临时令牌和只会返回成功的 probe 工具。服务就绪后才启动 stdio 子进程，测试结束自动关闭。全程不用真实数据库或账号。只做应用界面验收时，网页端按 test-vibeboss-app 操作，macOS 原生菜单按 features/markdown-selection.md 启动隔离桌面端，子任务仅在明确要求启动独立实例时按[首次启动安装引导](features/first-run-guide.md)隔离环境。

## 2. 体检

```sh
grep -F "HEAD $(git rev-parse HEAD) http://127.0.0.1:" "$proof/mcp.log" | grep 'direct 200'
```

每次启动先由服务进程直接请求自己的随机端口，校验临时凭证及协议版本。对照日志中的 PID、提交、端口和 HTTP 200。失败先查第一条报错，不能转连日常实例。真实豆包登录不在体检范围。

## 3. 操作

按 [功能清单](features/README.md) 的入口逐项验。第一步已经用真正的标准输入输出发过两套协议。验收插件、登录或网关时读 [服务插件与登录](features/service-plugins.md)。账户和今天页改动用下面两条命令。

```sh
(cd apps/server && node --input-type=module < "$verify/account.mjs") 2>&1 | tee "$proof/account.log"
vp test run apps/server/src/vibeboss/today/ apps/web/src/components/settings/acpLocalPresets.test.ts --maxWorkers=3 --reporter=verbose 2>&1 | tee "$proof/today.log"
```

## 4. 证据

保存上述日志，报告路径、命令、平台、失败和跳过项。核对工具实际命中次数、二维码文件内容与登录状态变化。只记录会话编号是否存在，不打印凭证。模拟平台、临时程序和真机分开汇报。

## 5. 清理

两个脚本自己关闭服务和子进程、删除临时模拟程序。检查进程正常退出、日志出现 closed，且该端口已释放。不要按进程名批量结束。日志留在本地，勿提交。

```sh
grep '^closed ' "$proof/mcp.log"
port=$(sed -n 's|^closed http://127.0.0.1:\([0-9]*\)/mcp.*|\1|p' "$proof/mcp.log")
test -n "$port" && ! lsof -nP -iTCP:"$port" -sTCP:LISTEN
ls -l "$proof"
```

## 6. 辅助脚本

两份脚本须像上面那样从 apps/server 用标准输入加载，才能按服务端依赖解析。需要复现 #53 的旧桥时另跑下列命令，直接从 Git 读取旧模块，保留现在的服务端和设置。只在已知旧桥确实缺少版本头时设置 QA_BASE。

```sh
(cd apps/server && QA_BASE=02f6b5fda2 node --input-type=module < "$verify/mcp.mjs") 2>&1 | tee "$proof/comparison.log"
```
