# Markdown 预览选中加入对话

## 子功能

渲染预览右键「添加到对话」：桌面端加在原生菜单最上面，网页端是自带菜单（添加到对话 / 复制）。点击后输入框出现「文件摘录」引用胶囊，草稿和焦点保留，发给 Agent 的内容带路径、行号和源文件原文。

## 入口

打开临时项目的可写会话，在右侧「文件」打开 Markdown 文件，点眼睛图标切到渲染预览。网页端按 test-vibeboss-app 验。macOS 原生菜单需另用 Electron 验。

## 操作

在工作副本根目录构建桌面端。下面的启动方式单独隔离应用数据和 Chromium 配置，不需要开发服务器。在同一个终端保留进程号。打包的桌面端不会自动注册 Replay (dev)。下面在全新的临时数据目录里指定仓库自带的回放程序。

```sh
vp run build:desktop
node apps/desktop/scripts/ensure-electron-runtime.mjs
qa=$(mktemp -d /private/tmp/vb-mdqa.XXXXXX)
mkdir -p "$qa/home/Library/Application Support" "$qa/state/userdata" "$qa/demo-proj/docs"
node --input-type=module - "$qa/state/userdata/settings.json" <<'JS'
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
const config = {
  source: "local",
  commandPath: process.execPath,
  commandArgs: [resolve("apps/server/scripts/dev-replay-agent.ts")],
};
const devReplay = { driver: "acpRegistry", displayName: "Replay (dev)", config };
writeFileSync(process.argv[2], JSON.stringify({ providerInstances: { devReplay } }), { flag: "wx" });
JS
printf '第一行有**加粗**。\n\n- 第二行是列表\n\n结尾段落。\n' > "$qa/demo-proj/docs/draft.md"
(
  cd apps/desktop || exit 1
  exec env -i HOME="$qa/home" CFFIXED_USER_HOME="$qa/home" TMPDIR="$qa/" \
    PATH="$PATH" USER="$USER" LANG=zh_CN.UTF-8 SHELL=/bin/zsh \
    T3CODE_HOME="$qa/state" T3CODE_DISABLE_AUTO_UPDATE=1 \
    ./node_modules/electron/dist/Electron.app/Contents/MacOS/Electron \
    --lang=zh-CN --user-data-dir="$qa/home/Library/Application Support/vibeboss" dist-electron/main.cjs
) > "$qa/desktop.log" 2>&1 &
desktop_pid=$!
```

1. 等日志出现 `backend ready`，核对端口和临时数据目录。打开临时项目和测试会话。已有隔离测试数据可按 test-vibeboss-app 的 SQLite 说明在启动前准备。确认选中 Replay (dev) 的 Multi turn，先发一句取得回复，方便比较两种引用。
2. 输入草稿，鼠标拖选含加粗和列表项的两行，右键选区，截图菜单：最上面是「添加到对话」，下面一条分隔线，再下面剪切、复制、粘贴、全选等原菜单项都在。点「添加到对话」，确认草稿保留，输入框出现带引号图标的胶囊「文件名 L起 to L止」，行号对得上源文件，光标在胶囊后。再选中聊天回复中的文字点「引用」，比较两个胶囊的引号和样式。发送给 Replay (dev)，用户消息里应有文件摘录卡片。卡片只预览开头几行，完整路径、行号和原文在该消息的上下文记录里核对。
3. 清空选区再右键正文，确认只有原菜单。选中两行后右键另一段，如果高亮已变，菜单里不能有「添加到对话」。在预览里右键弹出菜单后按 Esc 关掉，再选中聊天回复里的文字右键，菜单里不能有「添加到对话」。切回源码和普通文本，确认没有新增菜单项。
4. 只退出本次启动的客户端。必要时用 `kill -TERM "$desktop_pid"`，再用 `wait "$desktop_pid"` 等待退出。用 `lsof` 核对日志中的端口已释放。证据只留本地。

## 容易出错

「添加到对话」由主进程在弹菜单时向页面要，页面每次右键只交出一次。macOS 右键按下时会自动选词。用系统鼠标事件在正文上右键，观察菜单和高亮。单独触发网页 contextmenu 事件不能验证这个行为。截取系统菜单时要包含菜单浮窗。
