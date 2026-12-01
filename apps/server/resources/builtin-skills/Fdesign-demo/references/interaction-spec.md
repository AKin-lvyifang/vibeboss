# UED 交互设计稿 · 规范（呈现规范 + 方法论参考）

> **这份规范分两层，定位不同，请分清：**
>
> - **第一部分 · 呈现规范（强制）**：规定交互设计稿的 HTML 要怎么写、长什么样。只要产出 HTML，就必须遵守。
> - **第二部分 · 方法论参考（可选）**：给"交互怎么设计"提供一套成熟思路作参考。调用方（人或 Agent）可按需采纳，不强制照搬。
>
> 调用方负责把交互结论想清楚，本规范负责用统一、稳定、好看的 HTML 把它呈现出来；方法论部分帮你想得更周全。
>
> **通用行为约定（触发后怎么产出）**：用户说「建一个 APP 的交互稿 / 出一份交互设计稿」且**未指定范围** → 默认产出**全流程 8 章节完整稿**；若用户**指定某页面 / 某流程**（如「出一下登录页」「把复盘流程画出来」）→ 只产出对应范围的页面交互说明 + 线框图，不必铺开全产品。
>
> **端型分支（线框图形态由端型决定）**：
> - 用户说「App / 移动端 / 手机 / 小程序」或**未提端型** → 线框图用**手机小格**（`.wf-grid` 多列，跳转顺序一格一格连起来，见第六章 6.2）。
> - 用户说「桌面端 / Web / 后台 / 管理端 / PC 端」→ 线框图用**桌面窗口单列**（`.desk-grid` 竖向一列，一个接一个，见第六章 6.3），**不**用手机小格。


# 第一部分 · HTML 呈现规范（强制）

## 一、输出格式要求

- **只输出一个自包含 HTML 文件**：CSS 全部内联在 `<style>`，不引任何外部资源（CDN / 外部字体 / 外链图片），不引 JS 框架（极简交互允许原生 `<script>`）。
- 文件命名建议：`{产品名}-交互设计稿-v1.html` 或 `{产品名}-低保真原型-v1.html`。
- 响应式：版心 `max-width:1100px` 居中；窄屏线框图自动换行。
- 默认浅色主题。语言中文，字体用系统字体：`-apple-system,"SF Pro Text","PingFang SC","Helvetica Neue",Helvetica,Arial,sans-serif`。

## 二、Design Tokens（必须照搬）

- 页面背景 `#f5f5f7` ｜ 卡片 `#ffffff` ｜ 主文字 `#1d1d1f` ｜ 次文字 `#6e6e73` ｜ 弱文字 `#86868b` ｜ 分隔线 `#d2d2d7`
- 点缀蓝 `#0066cc` ｜ 正面绿 `#34c759` ｜ 强调橙 `#ff9f0a` ｜ 警示红 `#ff3b30`
- 卡片圆角 `20px` ｜ 小模块圆角 `12px` ｜ 标签圆角 `20px`
- 版心 `1100px` ｜ 正文 `15px` ｜ 行高 `1.7` ｜ 标题字重 `600`
- 线框图手机边框 `#1d1d1f` ｜ 占位块浅灰 `#f2f2f7` ｜ 占位块边框 `#c7c7cc` ｜ 高能量深色区 `#10131a`
- 桌面窗口边框 `#1d1d1f`（同手机边框，保持视觉一致）

## 三、HTML 章节模板（建议按此顺序完整呈现）

以下为推荐的章节 `div.card` 顺序。**呈现规范建议尽量按此顺序、完整给出**，便于读者系统理解一个产品的交互全貌。若有章节确无内容可省略，但顺序保持。

```html
<div class="card">
  <div class="h2"><span class="sq">1</span><h2>章节标题</h2></div>
  … 内容 …
</div>
```

推荐的章节顺序：
1. 核心用户与核心任务
2. 完整页面清单
3. 页面树与导航层级
4. 每个页面的职责、入口与出口
5. 页面之间的跳转关系
6. 主流程、异常流程与返回路径
7. 每页必须设计的状态
8. 核心页面低保真线框图

## 四、组件 CSS 规范

统一在 `<style>` 内定义以下类，HTML 直接套用：

```css
.card{background:#fff;border:1px solid #d2d2d7;border-radius:20px;padding:32px;margin-bottom:24px;}
.h2{display:flex;align-items:center;gap:10px;margin-bottom:16px;}
.h2 .sq{background:#f5f5f7;color:#1d1d1f;font-size:13px;font-weight:600;border-radius:8px;padding:3px 10px;}
.h2 h2{font-size:20px;font-weight:600;letter-spacing:-0.01em;}
.h3{font-size:16px;font-weight:600;margin:22px 0 8px;}
.tag{display:inline-block;font-size:12px;background:#f5f5f7;color:#6e6e73;border-radius:20px;padding:2px 10px;margin:2px 4px 2px 0;}
.tag.blue{color:#0066cc;}.tag.green{color:#34c759;}.tag.orange{color:#ff9f0a;}.tag.red{color:#ff3b30;}
table{width:100%;border-collapse:collapse;font-size:13.5px;margin:8px 0;}
th,td{border-bottom:1px solid #d2d2d7;padding:10px 8px;text-align:left;vertical-align:top;}
th{color:#6e6e73;font-weight:600;font-size:12.5px;}
.callout{background:#f5f5f7;border-left:2px solid #d2d2d7;padding:12px 16px;border-radius:8px;font-size:14px;margin-top:16px;}
.callout.blue{border-left-color:#0066cc;}.callout.orange{border-left-color:#ff9f0a;}
.tree{font-size:14px;line-height:1.9;}
.tree .t1{font-weight:600;font-size:15px;margin-top:6px;}
.tree .indent{margin-left:22px;}
.tree .indent2{margin-left:44px;color:#6e6e73;font-size:13.5px;}
.flow{display:flex;flex-wrap:wrap;gap:6px;align-items:center;font-size:13px;margin:10px 0;}
.flow .step{background:#f5f5f7;border-radius:10px;padding:6px 12px;}
.flow .step.warn{background:#fff;border:1px solid #ff9f0a;color:#ff9f0a;}
.flow .arr{color:#86868b;}
ul.clean{list-style:none;padding-left:0;}
ul.clean li{padding:5px 0 5px 22px;position:relative;font-size:14px;}
ul.clean li:before{content:"";position:absolute;left:4px;top:14px;width:6px;height:6px;border-radius:50%;background:#d2d2d7;}
```

- 表格：仅横向细线分隔，无竖线；表头小字灰色加粗。
- 语义标签用文字颜色（蓝/绿/橙/红）表达，不用彩色大底块。
- Callout 左侧 2px 细线：蓝=规则，橙=注意。

## 五、低保真线框图 CSS 规范

> 线框图分两种形态，由**端型**决定（见开头「端型分支」）：
> - **移动端** → 5.1〜5.3（手机小格）
> - **桌面端 / Web** → 5.4〜5.5（桌面窗口单列）

### 5.1 手机外框

```css
.wf-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(190px,1fr));gap:20px;margin-top:14px;}
.phone{border:1.5px solid #1d1d1f;border-radius:26px;background:#fff;height:400px;padding:10px 8px;display:flex;flex-direction:column;gap:5px;overflow:hidden;}
.wf .ttl{font-size:13px;font-weight:600;margin-bottom:6px;}
.wf .sub{font-size:11.5px;color:#86868b;margin-top:6px;line-height:1.5;}
```

- 基准高度 400px，宽度自适应（约 190–240px）。不用刘海，保持干净轮廓。
- 多个手机用 `grid auto-fill` 排列，窄屏自动换行。

### 5.2 内部占位块（Wireframe Blocks）

统一用 `.wb` 类，通过变体表达层级。**移动端与桌面端共用同一套占位块**，保证视觉一致：

```css
.wb{border:1px dashed #c7c7cc;border-radius:7px;background:#f2f2f7;color:#6e6e73;font-size:10px;display:flex;align-items:center;justify-content:center;text-align:center;padding:3px 4px;line-height:1.35;flex:none;}
.wb.dark{background:#10131a;border-color:#10131a;color:#8a91a2;}
.wb.ghost{background:transparent;border-style:dashed;color:#86868b;}
.wb.grow{flex:1;}
.wbrow{display:flex;gap:5px;flex:none;}
.wbrow .wb{flex:1;}
.wb.tab{background:#fff;border:1px solid #d2d2d7;}
.wb.pill{border-radius:20px;}
.wb.main{border:1.5px solid #1d1d1f;background:#fff;color:#1d1d1f;font-weight:600;}
```

| 类名 | 用途 | 视觉 |
|---|---|---|
| `.wb` | 普通内容区 | 浅灰底，虚线边框，10px 字 |
| `.wb.dark` | 高能量区 | 深色底 `#10131a`，灰字 |
| `.wb.ghost` | 辅助/弱提示 | 透明底，虚线边框 |
| `.wb.main` | 唯一主操作 | 白底，1.5px 实线黑框，加粗 |
| `.wb.tab` | Tab / 导航项 | 白底，1px 浅灰边框 |
| `.wb.pill` | Pill / 头像位 | 圆角 20px |
| `.wb.grow` | 撑满剩余空间 | `flex:1` |

- 占位块里用纯文字标签说明这是什么（如「Hero Echo」「输入框」「用户消息块」）。
- 关键信息直接写在块内（如「参考了 1 条记忆 ›」「已改好」），而非无意义灰条。

### 5.3 手机单元结构

```html
<div class="wf">
  <div class="ttl">O01 初次见面</div>
  <div class="phone">… .wb 占位块 …</div>
  <div class="sub">一屏只做一件事（设计说明，由调用方填写）。</div>
</div>
```

### 5.4 桌面窗口外框（桌面端 / Web）

```css
.desk-grid{display:flex;flex-direction:column;gap:36px;margin-top:14px;}
.desk{border:1.5px solid #1d1d1f;border-radius:12px;background:#fff;overflow:hidden;display:flex;flex-direction:column;width:100%;}
.desk .winbar{height:30px;background:#f5f5f7;border-bottom:1px solid #d2d2d7;display:flex;align-items:center;gap:6px;padding:0 12px;flex:none;}
.desk .winbar .dot{width:9px;height:9px;border-radius:50%;background:#d2d2d7;}
.desk .topbar{height:46px;background:#fff;border-bottom:1px solid #d2d2d7;display:flex;align-items:center;gap:10px;padding:0 14px;flex:none;}
.desk .body{display:flex;min-height:320px;}
.desk .side{width:196px;border-right:1px solid #d2d2d7;padding:12px 10px;display:flex;flex-direction:column;gap:7px;flex:none;background:#fafafa;}
.desk .content{flex:1;padding:16px;display:flex;flex-direction:column;gap:8px;}
```

- 桌面窗口**占满版心宽度**（不限制为小格），高度由内部内容决定（`.body` 设 `min-height`）。
- 顶部窗口栏（三个圆点）仅作装饰，表达"这是一个浏览器 / 桌面窗口"；不需要可省略。
- 多个窗口用 `.desk-grid`（竖向单列 `flex-direction:column`）堆叠，**一个接一个**。

### 5.5 桌面内部布局（窗口栏 + 顶部栏 + 侧栏 + 内容区）

典型后台 / Web 应用三段式结构：

- `.desk .topbar`：顶部导航（产品名 / 主导航菜单 / 用户位），用 `.wb.tab` / `.wb.pill` 表达菜单项。
- `.desk .side`：左侧栏（功能导航树），用若干 `.wb` 横条表达菜单项，当前项用 `.wb.main` 标出。
- `.desk .content`：右侧内容区，用 `.wb` / `.wb.grow` / `.wb.dark` 表达列表、卡片、图表位、主操作区。

```html
<div class="desk">
  <div class="winbar"><span class="dot"></span><span class="dot"></span><span class="dot"></span></div>
  <div class="topbar">
    <div class="wb" style="width:120px">产品名</div>
    <div class="wb.tab">导航A</div>
    <div class="wb.tab">导航B</div>
    <div class="wb.pill" style="margin-left:auto">用户</div>
  </div>
  <div class="body">
    <div class="side">
      <div class="wb.main">当前菜单</div>
      <div class="wb">菜单项</div>
      <div class="wb">菜单项</div>
    </div>
    <div class="content">
      <div class="wb dark" style="height:54px">页面标题区</div>
      <div class="wb grow">内容列表 / 表格位</div>
      <div class="wb main" style="height:40px;width:160px">主操作</div>
    </div>
  </div>
</div>
```

## 六、页面跳转 / 流程呈现 CSS 规范

### 6.1 横向流程 `.flow`

表达「步骤 → 步骤 → 结果」（适用于第 5 章跳转关系，移动端 / 桌面端通用）：

```html
<div class="flow">
  <span class="step">打开 App</span><span class="arr">→</span>
  <span class="step">H01 首页</span><span class="arr">→</span>
  <span class="step">H02 对话</span>
</div>
```

异常/警告步骤加 `.warn`（白底橙框橙字）。

### 6.2 移动端小页面互相连接展示

当用户要求「页面跳转顺序用线框图一格一格小页面互相连接展示」（移动端场景）时：

1. 在线框图上方用 `.flow` 把相关页面 ID 按跳转顺序连起来。
2. 在 `.wf-grid` 里**按相同顺序**摆放对应手机线框图，让用户一眼看到页面流。
3. 分支/返回用 `.callout` 或 `.sub` 文字说明（如「H02 → H05 → S04 为深链，不新建副本」）。

### 6.3 桌面端竖向单列窗口序列

当用户设计**桌面端 / Web 应用**，需要看页面形态时：

1. 在 `.desk-grid` 里**竖向单列**摆放桌面窗口线框图（每个窗口占满版心宽度，上下堆叠，**一个接一个**）。
2. 窗口内部按 5.4 / 5.5 的三段式（窗口栏 → 顶部栏 → 侧栏 + 内容区）画。
3. 窗口之间按「页面顺序」或「跳转顺序」上下排列；每个窗口下方 `.sub` 写一条设计说明（如「D01 控制台首页：左侧为功能导航，右侧默认展示今日概览」）。
4. **不**用 `.flow` 把小格连起来——桌面端信息密度高，单列大图 + 文字跳转说明（见第 5 章跳转关系）更清晰。页面跳转关系仍可在第 5 章用 `.flow` 文字流程表达。

## 七、完整骨架（可直接复制）

```html
<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>{产品名} · 交互设计稿 v1</title>
<style>
:root{--bg:#f5f5f7;--card:#fff;--ink:#1d1d1f;--sub:#6e6e73;--weak:#86868b;--line:#d2d2d7;--blue:#0066cc;--green:#34c759;--orange:#ff9f0a;--red:#ff3b30;}
*{box-sizing:border-box;margin:0;padding:0;}
body{background:var(--bg);color:var(--ink);font-family:-apple-system,"SF Pro Text","PingFang SC","Helvetica Neue",Helvetica,Arial,sans-serif;line-height:1.7;font-size:15px;}
.wrap{max-width:1100px;margin:0 auto;padding:24px 20px 80px;}
.head{margin:32px 0 36px;}
.head h1{font-size:32px;font-weight:600;letter-spacing:-0.02em;}
.head p{color:var(--sub);font-size:15px;margin-top:8px;}
.card{background:var(--card);border:1px solid var(--line);border-radius:20px;padding:32px;margin-bottom:24px;}
.h2{display:flex;align-items:center;gap:10px;margin-bottom:16px;}
.h2 .sq{background:var(--bg);color:var(--ink);font-size:13px;font-weight:600;border-radius:8px;padding:3px 10px;}
.h2 h2{font-size:20px;font-weight:600;letter-spacing:-0.01em;}
.h3{font-size:16px;font-weight:600;margin:22px 0 8px;}
p{margin-bottom:10px;}
.tag{display:inline-block;font-size:12px;background:var(--bg);color:var(--sub);border-radius:20px;padding:2px 10px;margin:2px 4px 2px 0;}
.tag.blue{color:var(--blue);}.tag.green{color:var(--green);}.tag.orange{color:var(--orange);}.tag.red{color:var(--red);}
table{width:100%;border-collapse:collapse;font-size:13.5px;margin:8px 0;}
th,td{border-bottom:1px solid var(--line);padding:10px 8px;text-align:left;vertical-align:top;}
th{color:var(--sub);font-weight:600;font-size:12.5px;}
.callout{background:var(--bg);border-left:2px solid var(--line);padding:12px 16px;border-radius:8px;font-size:14px;margin-top:16px;}
.callout.blue{border-left-color:var(--blue);}.callout.orange{border-left-color:var(--orange);}
.tree{font-size:14px;line-height:1.9;}
.tree .t1{font-weight:600;font-size:15px;margin-top:6px;}
.tree .indent{margin-left:22px;}
.tree .indent2{margin-left:44px;color:var(--sub);font-size:13.5px;}
.tree .note{color:var(--weak);font-size:13px;}
.flow{display:flex;flex-wrap:wrap;gap:6px;align-items:center;font-size:13px;margin:10px 0;}
.flow .step{background:var(--bg);border-radius:10px;padding:6px 12px;}
.flow .step.warn{background:#fff;border:1px solid var(--orange);color:var(--orange);}
.flow .arr{color:var(--weak);}
ul.clean{list-style:none;padding-left:0;}
ul.clean li{padding:5px 0 5px 22px;position:relative;font-size:14px;}
ul.clean li:before{content:"";position:absolute;left:4px;top:14px;width:6px;height:6px;border-radius:50%;background:var(--line);}
/* mobile wireframes */
.wf-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(190px,1fr));gap:20px;margin-top:14px;}
.wf .ttl{font-size:13px;font-weight:600;margin-bottom:6px;}
.wf .sub{font-size:11.5px;color:var(--weak);margin-top:6px;line-height:1.5;}
.phone{border:1.5px solid var(--ink);border-radius:26px;background:#fff;height:400px;padding:10px 8px;display:flex;flex-direction:column;gap:5px;overflow:hidden;}
.wb{border:1px dashed #c7c7cc;border-radius:7px;background:#f2f2f7;color:var(--sub);font-size:10px;display:flex;align-items:center;justify-content:center;text-align:center;padding:3px 4px;line-height:1.35;flex:none;}
.wb.dark{background:#10131a;border-color:#10131a;color:#8a91a2;}
.wb.ghost{background:transparent;border-style:dashed;color:var(--weak);}
.wb.grow{flex:1;}
.wbrow{display:flex;gap:5px;flex:none;}
.wbrow .wb{flex:1;}
.wb.tab{background:#fff;border:1px solid var(--line);}
.wb.pill{border-radius:20px;}
.wb.main{border:1.5px solid var(--ink);background:#fff;color:var(--ink);font-weight:600;}
/* desktop web wireframes */
.desk-grid{display:flex;flex-direction:column;gap:36px;margin-top:14px;}
.desk{border:1.5px solid var(--ink);border-radius:12px;background:#fff;overflow:hidden;display:flex;flex-direction:column;width:100%;}
.desk .winbar{height:30px;background:var(--bg);border-bottom:1px solid var(--line);display:flex;align-items:center;gap:6px;padding:0 12px;flex:none;}
.desk .winbar .dot{width:9px;height:9px;border-radius:50%;background:var(--line);}
.desk .topbar{height:46px;background:#fff;border-bottom:1px solid var(--line);display:flex;align-items:center;gap:10px;padding:0 14px;flex:none;}
.desk .body{display:flex;min-height:320px;}
.desk .side{width:196px;border-right:1px solid var(--line);padding:12px 10px;display:flex;flex-direction:column;gap:7px;flex:none;background:#fafafa;}
.desk .content{flex:1;padding:16px;display:flex;flex-direction:column;gap:8px;}
.foot{color:var(--weak);font-size:13px;margin-top:8px;text-align:center;}
</style>
</head>
<body>
<div class="wrap">

<div class="head">
  <h1>{产品名} · 交互设计稿</h1>
  <p>依据《{产品名} PRD》整理 · {日期} · 状态：草案</p>
</div>

<!-- 章节：建议按序完整给出，每个 .card 一个章节 -->
<div class="card">
  <div class="h2"><span class="sq">1</span><h2>章节标题</h2></div>
  …
</div>

<!-- 移动端线框图章节示例 -->
<div class="card">
  <div class="h2"><span class="sq">8</span><h2>核心页面低保真线框图（移动端）</h2></div>
  <p>灰色块 = 内容区；深色块 = 高能量区；粗框块 = 唯一主操作。</p>
  <div class="wf-grid">
    <div class="wf">
      <div class="ttl">页面 ID 名称</div>
      <div class="phone">… .wb 占位块 …</div>
      <div class="sub">设计说明（调用方填写）。</div>
    </div>
  </div>
</div>

<!-- 桌面端线框图章节示例：竖向单列，一个接一个 -->
<div class="card">
  <div class="h2"><span class="sq">8</span><h2>核心页面低保真线框图（桌面端）</h2></div>
  <p>灰色块 = 内容区；深色块 = 高能量区；粗框块 = 唯一主操作。窗口竖向单列，一个接一个。</p>
  <div class="desk-grid">
    <div class="wf">
      <div class="ttl">D01 控制台首页</div>
      <div class="desk">
        <div class="winbar"><span class="dot"></span><span class="dot"></span><span class="dot"></span></div>
        <div class="topbar"><div class="wb" style="width:120px">产品名</div><div class="wb.tab">导航A</div><div class="wb.tab">导航B</div><div class="wb.pill" style="margin-left:auto">用户</div></div>
        <div class="body">
          <div class="side"><div class="wb.main">当前菜单</div><div class="wb">菜单项</div><div class="wb">菜单项</div></div>
          <div class="content"><div class="wb dark" style="height:54px">页面标题区</div><div class="wb grow">内容列表 / 表格位</div><div class="wb main" style="height:40px;width:160px">主操作</div></div>
        </div>
      </div>
      <div class="sub">设计说明（调用方填写）。</div>
    </div>
  </div>
</div>

<div class="foot">{产品名} · 交互设计稿 v1 · 线框图为结构示意</div>

</div>
</body>
</html>
```


# 第二部分 · 交互设计方法论参考（可选采纳）

> 以下不是强制要求，而是一套成熟的思考清单。当你要设计一份交互稿、又怕漏掉某些维度时，可逐项对照。

## 参考 A · 从「用户与任务」出发，再谈页面

- 先明确**核心用户是谁**（一两句话画像）、**他们最高频的任务是什么**（1–3 个）。
- 页面不是凭空列的，是从「任务需要哪些步骤、每步落在哪个界面」反推出来的。
- 这一原则对应第一部分第三章的第 1、2 节：先交代用户与任务，再列页面清单。

## 参考 B · 每页都要说清「入口 / 出口」

- 每个页面在清单里标注：**从哪里来（入口）**、**能去哪里（出口）**。
- 好处：跳转关系才能连得起来，不会出现"到了这页不知道怎么出去"。
- 这一原则对应第一部分第三章的第 3、4、5 节：页面树 → 每页入口出口 → 跳转关系，三者是递进的。

## 参考 C · 异常流程要单独列，不混在主流程里

- 主流程只画"顺利时怎么走"；网络失败、空数据、权限不足、操作超时等，**单列**异常流程。
- 异常步骤用 `.flow .warn`（橙框）标出，一眼区分正常/异常路径。
- 这一原则对应第一部分第三章的第 6 节（主流程 / 异常流程 / 返回路径）。

## 参考 D · 返回路径要统一约定

- 明确三类返回：系统返回键、页面内「返回/关闭」、异常兜底返回。
- 跨深链（如从推送直达三级页）返回时，回到哪一层要写清楚，避免"返回后迷失"。
- 这一原则同样对应第 6 节。

## 参考 E · 每页必设计的状态清单

- 一个页面至少有：空态、加载态、错误态、空数据态、正常态；表单页还要有：校验态、提交中、提交成功/失败。
- 别只画"有数据时长什么样"，把边界状态也画出来，开发才不会当场拍脑袋。
- 这一原则对应第一部分第三章的第 7 节（每页必须设计的状态）。

## 参考 F · 跳转用页面 ID 连接，深链要明确

- 给每个页面一个稳定 ID（如 `H01 首页`、`S04 设置`、`D01 控制台`）；所有流程、线框图都引用同一套 ID。
- 深链（deeplink，从外部直达内层页）要在跳转关系里单独标出，注明"不新建副本、复用同一页"。
- 这一原则对应第一部分第三章的第 5 节 + 第六章的 `.flow` 与按序小手机 / 竖向窗口。

## 参考 G · 移动端线框图按跳转顺序"一格一格连起来"

- 用户要"看页面怎么跳"（移动端）时，把相关页面排成序列：上方 `.flow` 连 ID，下方 `.wf-grid` 按同序排小手机。
- 每格下方写一条该页的设计说明（一屏一件事、主操作是什么），而不是只放灰块。
- 这一原则对应第一部分第六章 6.2。

## 参考 H · 桌面端用「竖向单列大窗口」，移动端用「小格序列」

- 端型决定线框图形态：移动端屏幕窄，用一格一格小手机连起来最直观（参考 G）；桌面端屏幕宽、信息密度高，用竖向单列的大窗口更清楚。
- 桌面端窗口内统一三段式：窗口栏（可省）→ 顶部栏 → 侧栏 + 内容区。
- 这一原则对应第一部分第六章 6.3 与第五章 5.4 / 5.5。

## 八、给模型的一句话指令

"按 UED 交互稿规范输出：单个自包含 Apple 风 HTML（大留白、系统字体、近黑字+单点缀蓝、1px 细线、大圆角无阴影）。HTML 版式必须严格遵守（章节卡片模板、CSS 线框图、页面跳转箭头）；交互设计的方法论可作为参考采纳。章节建议按 ①核心用户/任务 ②页面清单 ③页面树 ④每页入口出口 ⑤跳转关系 ⑥主流程/异常/返回 ⑦每页状态 ⑧线框图 的顺序完整给出。端型决定线框图形态：移动端用手机小格（一格一格连起来），桌面端/Web 用竖向单列窗口（一个接一个）。只输出 HTML，不要解释。"
