import { describe, expect, it } from "vite-plus/test";

import {
  parseVibeBossReleaseNotes,
  pickVibeBossReleaseNoteSection,
} from "./vibebossReleaseNotes.ts";

// Verbatim bodies of real releases: v0.1.60 from the GitHub API (Markdown), v0.1.57 from the
// releases.atom feed electron-updater reads (rendered HTML).
const V0_1_60_MARKDOWN =
  '<!-- release-type: feature -->\n# 0.1.60 · 新建项目按 Enter 直接创建，智能体列表加上 TRAE 和 WorkBuddy\n\n## 中文\n\n类型：功能更新\n\n### 更新内容\n\n- **新建项目按 Enter 就能创建。** 以前鼠标停在下方的选项上时，Enter 会去执行那一项，只能去点右上角的小按钮。现在鼠标停在哪里都不影响，输入名称按 Enter 直接创建；用 ↑↓ 选中某一项时，Enter 才执行那一项，⌘Enter 任何时候都直接创建。「添加现有项目」的文件夹页和克隆页同样适用。\n- **主按钮挪到右下角。** 「创建项目」「添加」等主按钮改为面板右下角的蓝色按钮，旁边标着快捷键。\n- **可以添加 TRAE CLI 和 WorkBuddy。** 在 设置 → 智能体提供方 → 添加 里搜索「TRAE」或「WorkBuddy」（也能搜「腾讯」），需先在电脑上装好对应的命令行工具。\n\n### 下载与升级\n\n在 VibeBoss 侧栏检查更新，或到本页附件下载 Apple 芯片 Mac 安装包和 Windows x64 安装包。\n\n## English\n\n**0.1.60 · Press Enter to create a project, and add TRAE or WorkBuddy as agents**\n\nType: Feature\n\n### What\'s new\n\n- **Press Enter to create a new project.** Resting the mouse on an option below no longer takes over Enter, so typing a name and pressing Enter creates the project. Enter only runs an option you pick with ↑↓, and Cmd+Enter always creates. The same applies to the folder and clone steps of "Add existing project".\n- **Primary button moved to the bottom right.** Create, Add and similar actions are now a blue button in the bottom-right corner of the palette, with its shortcut shown.\n- **Add TRAE CLI and WorkBuddy.** Search for "TRAE" or "WorkBuddy" in Settings → Agent providers → Add. Install the matching command-line tool first.\n\n### Download and upgrade\n\nCheck for updates in the VibeBoss sidebar, or download the Apple silicon Mac or Windows x64 installer from this release.';

const V0_1_57_FEED_HTML =
  '<h1>0.1.57 · 网络出口改成三家线路检测，文本生成器支持 Google</h1>\n<h2>中文</h2>\n<p>类型：功能更新</p>\n<h3>更新内容</h3>\n<ul>\n<li><strong>网络出口检测改成按线路看。</strong> 设置 → 网络 里，OpenAI、Anthropic、Antigravity 各有一张线路卡片，画出「本机 → 代理 → 出口 → 服务」这条路，并标出 DNS 在哪一站解析。打开页面会自动测一次。</li>\n<li><strong>出口 IP 和 DNS 都是在这条线路上实际测到的。</strong> 之前的检测会把不走这条线路的请求也算进来，可能误报「DNS 经过中国」。现在测不到就写测不到，并说明原因，不再打分。</li>\n<li><strong>文本生成器可以选 Google。</strong> 「添加文本生成器」的服务卡片多了 Google，可选 Gemini API，或 Agent Platform（用 express 密钥，或填项目 ID 和区域）。地址已内置，不用自己填。「自定义」挪到了「服务」标题右侧。</li>\n</ul>\n<h3>下载与升级</h3>\n<p>在 VibeBoss 侧栏检查更新，或到本页附件下载 Apple 芯片 Mac 安装包和 Windows x64 安装包。</p>\n<h2>English</h2>\n<p><strong>0.1.57 · Network egress is now checked per route for three services; text generators support Google</strong></p>\n<p>Type: Feature</p>\n<h3>What\'s new</h3>\n<ul>\n<li><strong>Network egress is now checked per route.</strong> In Settings → Network, OpenAI, Anthropic and Antigravity each get a route card that draws the path "this computer → proxy → egress → service" and marks where DNS is resolved. Opening the page runs a check automatically.</li>\n<li><strong>The egress IP and DNS are measured on that actual route.</strong> The earlier check could count requests that did not travel this route and wrongly report "DNS resolves through China". When something cannot be measured, the card now says so and explains why. There is no score anymore.</li>\n<li><strong>Text generators can use Google.</strong> "Add text generator" has a new Google card. Choose Gemini API, or Agent Platform with an express key or a project ID and region. The address is built in, so you do not enter a URL. "Custom" has moved to the right of the "Service" heading.</li>\n</ul>\n<h3>Download and upgrade</h3>\n<p>Check for updates in the VibeBoss sidebar, or download the Apple silicon Mac or Windows x64 installer from this release.</p>';

describe("parseVibeBossReleaseNotes", () => {
  it("splits a Markdown body into its Chinese and English what's-new items", () => {
    const notes = parseVibeBossReleaseNotes(V0_1_60_MARKDOWN);
    expect(notes?.zh?.title).toBe("新建项目按 Enter 直接创建，智能体列表加上 TRAE 和 WorkBuddy");
    expect(notes?.en?.title).toBe(
      "Press Enter to create a project, and add TRAE or WorkBuddy as agents",
    );
    expect(notes?.zh?.items).toHaveLength(3);
    expect(notes?.en?.items).toHaveLength(3);
    expect(notes?.zh?.items[0]).toMatch(/^\*\*新建项目按 Enter 就能创建。\*\*以前鼠标/);
    expect(notes?.en?.items[2]).toBe(
      '**Add TRAE CLI and WorkBuddy.** Search for "TRAE" or "WorkBuddy" in Settings → Agent providers → Add. Install the matching command-line tool first.',
    );
    const text = JSON.stringify(notes);
    expect(text).not.toMatch(/下载与升级|Download and upgrade|类型|Type: Feature/);
  });

  it("splits the feed's rendered HTML the same way", () => {
    const notes = parseVibeBossReleaseNotes(V0_1_57_FEED_HTML);
    expect(notes?.zh?.title).toBe("网络出口改成三家线路检测，文本生成器支持 Google");
    expect(notes?.en?.title).toBe(
      "Network egress is now checked per route for three services; text generators support Google",
    );
    expect(notes?.zh?.items).toHaveLength(3);
    expect(notes?.en?.items[1]).toMatch(
      /^\*\*The egress IP and DNS are measured on that actual route\.\*\* The earlier check could count requests that did not travel this route and wrongly report "DNS resolves through China"\./,
    );
    expect(JSON.stringify(notes)).not.toMatch(/<|下载与升级|Download and upgrade/);
  });

  it("drops the space after Chinese full-width punctuation but keeps English spacing", () => {
    const notes = parseVibeBossReleaseNotes(V0_1_57_FEED_HTML);
    expect(notes?.zh?.items[0]).toMatch(
      /^\*\*网络出口检测改成按线路看。\*\*设置 → 网络 里，OpenAI、Anthropic/,
    );
    expect(notes?.zh?.items[2]).toContain("Google，可选 Gemini API，或 Agent Platform");
    expect(notes?.en?.items[0]).toMatch(
      /^\*\*Network egress is now checked per route\.\*\* In Settings/,
    );
  });

  it("leaves Chinese punctuation in English items alone", () => {
    const notes = parseVibeBossReleaseNotes(
      "# 0.1.1 · 标题\n## 中文\n### 更新内容\n- 支持「程小帮」。 很好\n## English\n**0.1.1 · Title**\n### What's new\n- Added 「程小帮」 support.",
    );
    expect(notes?.zh?.items).toEqual(["支持「程小帮」。很好"]);
    expect(notes?.en?.items).toEqual(["Added 「程小帮」 support."]);
  });

  it("falls back to the other language and rejects bodies in another format", () => {
    const zhOnly = parseVibeBossReleaseNotes("# 0.1.1 · 标题\n\n## 中文\n\n### 更新内容\n\n- 一条");
    expect(zhOnly && pickVibeBossReleaseNoteSection(zhOnly, "en")?.items).toEqual(["一条"]);
    expect(parseVibeBossReleaseNotes("## What's Changed\n- fix (#1)")).toBeNull();
    expect(parseVibeBossReleaseNotes(undefined)).toBeNull();
  });
});
