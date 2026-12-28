# 首次启动安装引导

## 子功能

首次弹窗、安装分组、按预设添加和安装、登录校验、回到原智能体、指定智能体开始对话。覆盖重新打开、只读连接与旧服务端。

## 入口

全新数据启动，或没有可用智能体时重启。手动入口有首页无项目时的「打开设置引导」和设置 → 智能体提供方顶部。设置搜索「设置引导」也应能定位。

## 操作

1. 先按主技能体检。在仓库根目录另开一个终端，只在任务明确要求时启动独立实例。下面是 macOS 的隔离方式。不要继承日常数据目录或账号，不在系统全局目录安装。运行前核对 `npm prefix -g` 确实在临时目录。开发版默认会建项目，用环境变量关闭。

   ```sh
   qa=$(mktemp -d)
   echo "$qa"
   mkdir -p "$qa/home" "$qa/prefix"
   export HOME="$qa/home" npm_config_prefix="$qa/prefix"
   export npm_config_userconfig="$HOME/.npmrc" npm_config_cache="$HOME/.npm"
   export PATH="$qa/prefix/bin:$HOME/.local/bin:$PWD/node_modules/.bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
   unset CODEX_HOME CLAUDE_CONFIG_DIR DEEPSEEK_API_KEY ANTHROPIC_API_KEY OPENAI_API_KEY T3CODE_HOME VIBEBOSS_HOME XDG_CONFIG_HOME XDG_DATA_HOME XDG_CACHE_HOME
   export T3CODE_AUTO_BOOTSTRAP_PROJECT_FROM_CWD=0
   npm prefix -g
   node_modules/.bin/vp run dev --home-dir "$qa/state" --no-seed
   ```

2. 按 test-vibeboss-app 用独立隐私标签访问启动日志的配对链接。核对进程、端口、baseDir 和首页「暂无项目」。截图用 `preview_snapshot` 的 `includeImage`，把图片内容存到临时目录。不要保存配对页或在报告里贴令牌。
3. 等检测结束，对照临时 HOME 和 PATH 核对已安装、未安装、已安装未添加三种情况。对 TRAE 和一个 npm 预设点「安装」，确认真实文件和 `--version`，核对临时 settings.json 的实例数，不输出环境变量。已支持的提供方在引导里直接安装。点「去登录」或「在设置中打开」，核对两步卡片和选中项。分别关闭设置和在「关闭（Esc）」提示出现时普通点击「返回引导」，应回原智能体并自动检测。
4. 安装 WorkBuddy 前，仅在临时 .npmrc 写入下面三行。检查失败原因、展开日志、重试、取消。移除这三行恢复正常源再试。安装时切到另一家再回来，确认不重复建实例。仅删除本轮创建的测试实例，保持页面不刷新，再次添加必须生效。

   ```ini
   @tencent-ai:registry=http://127.0.0.1:9/
   fetch-retries=1
   fetch-retry-mintimeout=6000
   ```

5. 没有项目时，登录状态未知但可用的 ACP 应有灰色「可用」。点「开始对话」，检查新草稿、临时工作区和选中模型，不发送消息。先测「稍后再说」、两个手动入口及有可用智能体时重启不弹，再给 dsh 填临时无效 Key，失焦后等校验，确认拒绝且回引导没有「开始对话」。只查测试字符串是否出现在服务日志，不打印密钥。安装日志另测 URL、Authorization、环境变量和带引号的 JSON 凭据字段。
6. 用 900 × 750 检查卡片是否在首屏、滚动后是否可点，切明暗色及英文走一遍，检查可见文字并跑 `vp run vibeboss:brand-check`。用同一临时环境的 `node apps/server/src/bin.ts pair --base-dir "$qa/state" --scope orchestration:read` 生成只读链接，在隔离来源配对，确认提示无权限且无安装入口。
7. 新前端连接不返回 acpPresets 的旧服务端。选 WorkBuddy → 添加并设置 → 在终端安装，检查命令已经填好，不按回车。旧版、本地只读配对、模拟 Windows 和真实远程机分别报告。每次只开一个开发实例。结束后关测试标签，只中断自己保留的终端，核对两个端口已释放，保留截图和脱敏日志。

## 容易出错

- 先区分系统代理失败和包版本不可用。遇到 ETARGET，在同一临时环境用 `npm view @deepseek-ai/dsh dist-tags`，再分别对原包名和显式 `@latest` 做 `npm install -g --dry-run`。手工装好只能验证后续流程。
- 成功执行安装命令、检测到 CLI、账号已登录是三个不同结果。切回总览或刷新时要等检测完成，记录中间状态与最终状态。只读时还要检查名称是否被权限说明挤掉。
