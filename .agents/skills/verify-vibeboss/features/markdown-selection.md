# Markdown 预览选中加入对话

## 子功能

渲染预览右键添加引用、复制原文、保留草稿和输入焦点。

## 入口

打开临时项目的可写会话，在右侧「文件」打开 Markdown 文件，点眼睛图标切到渲染预览。网页端按 test-t3-app 验。macOS 原生菜单需另用 Electron 验。

## 操作

在工作副本根目录构建桌面端。下面的启动方式单独隔离应用数据和 Chromium 配置，不需要开发服务器。在同一个终端保留进程号。

```sh
vp run build:desktop
node apps/desktop/scripts/ensure-electron-runtime.mjs
qa=$(mktemp -d /private/tmp/vb-mdqa.XXXXXX)
mkdir -p "$qa/home/Library/Application Support" "$qa/state" "$qa/demo-proj/docs"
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

1. 等日志出现 `backend ready`，核对端口和临时数据目录。打开临时项目和测试会话。已有隔离测试数据可按 test-t3-app 的 SQLite 说明在启动前准备。无需发送消息。
2. 输入草稿，鼠标拖选含加粗和列表项的两行，右键选区，截图菜单。点「添加到对话」后直接打字，截图输入框。全选复制草稿查纯文本，确认草稿保留、相对路径用反引号包裹、每行原文前有 `> `、续写与引用间有空行。
3. 再次拖选，点「复制」，核对剪贴板只有选中的原文。清空选区再右键正文，确认只有原生菜单。选中两行后右键另一段，如果高亮已变，不能操作旧选区。切回源码和普通文本，确认没有新增菜单项。
4. 只退出本次启动的客户端。必要时用 `kill -TERM "$desktop_pid"`，再用 `wait "$desktop_pid"` 等待退出。用 `lsof` 核对日志中的端口已释放。证据只留本地。

## 容易出错

macOS 右键按下时会自动选词。用系统鼠标事件在正文上右键，观察菜单和高亮。单独触发网页 contextmenu 事件不能验证这个行为。截取系统菜单时要包含菜单浮窗。
