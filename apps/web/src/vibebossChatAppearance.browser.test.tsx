import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { parseThemeImport } from "@t3tools/shared/vscodeThemeImport";
import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "./index.css";
import { installFakeEnvironment } from "../test/fakeEnvironment";
import { render } from "../test/render";
import { ComposerBanner } from "./components/chat/ComposerBanner";
import { ComposerSurface, composerMainSurfaceClassName } from "./components/chat/ComposerSurface";
import { SettingsScopeProvider } from "./components/settings/SettingsScopeContext";
import { VibeBossChatAppearanceSection } from "./components/settings/VibeBossChatAppearanceSection";
import { VibeBossHudSection } from "./components/settings/VibeBossHudSection";
import {
  __setClientSettingsForTests,
  getClientSettings,
  subscribeClientSettings,
} from "./hooks/useSettings";
import { ensureLocalApi } from "./localApi";
import { applyThemePalette, installCustomTheme, removeCustomTheme } from "./themePalette";
import { readHudAppearance } from "./vibebossAppearance";
import { applyChatAppearance } from "./vibebossChatAppearance";
import { exportChatTheme } from "./vibebossChatTheme";
import { changeChatWallpaper } from "./vibebossChatPreferences";
import { readChatWallpaper } from "./vibebossChatWallpaper";

function settings() {
  __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
  const root = document.documentElement;
  const apply = () => applyChatAppearance(root, getClientSettings().chatAppearance);
  const unsubscribe = subscribeClientSettings(apply);
  apply();
  return {
    root,
    [Symbol.dispose]() {
      unsubscribe();
      applyThemePalette("system");
      applyChatAppearance(root, DEFAULT_CLIENT_SETTINGS.chatAppearance);
      __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
    },
  };
}

async function pick(label: string, value: string) {
  const trigger = page.getByRole("combobox", { name: label, exact: true });
  await trigger.click();
  // The preceding list can still be fading out and have identically named entries.
  const list = document.getElementById(trigger.element().getAttribute("aria-controls")!);
  await page.elementLocator(list!).getByRole("option", { name: value, exact: true }).click();
}

function renderAppearance() {
  return render(
    <SettingsScopeProvider deviceOnly search={{}} onChange={() => {}}>
      <VibeBossChatAppearanceSection />
    </SettingsScopeProvider>,
    { router: "/settings/appearance" },
  );
}

it("keeps reading overrides across theme changes and restores the active theme on reset", async () => {
  using _env = installFakeEnvironment([]);
  using _prefs = settings();
  await using screen = await renderAppearance();
  applyThemePalette("vb-sketchbook", "light");
  const strong = screen.container.querySelector("strong")!;
  const code = screen.container.querySelector("code")!;
  const originalCodeFamily = getComputedStyle(code).fontFamily;
  await screen.getByText("Text", { exact: true }).click();
  await pick("Message font size", "19 px");
  await pick("Line spacing", "Relaxed");
  await pick("Bold", "Wavy");
  await pick("Italics", "Highlighter");
  await pick("Underlines and links", "Dashed");
  expect(getComputedStyle(strong).textDecorationStyle).toBe("wavy");
  expect(getComputedStyle(strong).fontSize).toBe("19px");
  expect(getComputedStyle(code).fontFamily).toBe(originalCodeFamily);
  expect(getComputedStyle(screen.container.querySelector("em")!).backgroundImage).toContain(
    "linear-gradient",
  );
  expect(getComputedStyle(screen.container.querySelector("u")!).textDecorationStyle).toBe("dashed");
  applyThemePalette("vb-mecha", "light");
  expect(getComputedStyle(strong).textDecorationStyle).toBe("wavy");
  await expect
    .poll(async () => (await ensureLocalApi().persistence.getClientSettings())?.chatAppearance)
    .toMatchObject({
      fontSize: 19,
      lineSpacing: "relaxed",
      bold: "wavy",
      italic: "marker",
      underline: "dashed",
    });
  const file = exportChatTheme(getClientSettings().chatAppearance, "My new theme");
  await screen.getByRole("button", { name: "Reset chat appearance" }).click();
  await expect
    .poll(() => getClientSettings().chatAppearance)
    .toEqual(DEFAULT_CLIENT_SETTINGS.chatAppearance);
  expect(getComputedStyle(strong).textDecorationLine).toBe("none");
  expect(document.documentElement.dataset.themeId).toBe("vb-mecha");
  const imported = installCustomTheme(parseThemeImport(file.contents));
  try {
    applyThemePalette(imported.id, "light");
    expect(readHudAppearance().style).toBe("mecha");
    const copy = exportChatTheme(getClientSettings().chatAppearance, "我的手绘主题");
    expect(copy.filename).toBe("VibeBoss-我的手绘主题.json");
    expect(parseThemeImport(copy.contents).css).toBe(imported.css);
    expect(getComputedStyle(strong).fontSize).toBe("19px");
    expect(getComputedStyle(strong).textDecorationStyle).toBe("wavy");
    expect(getComputedStyle(screen.container.querySelector("u")!).textDecorationStyle).toBe(
      "dashed",
    );
    applyChatAppearance(document.documentElement, {
      ...DEFAULT_CLIENT_SETTINGS.chatAppearance,
      bold: "plain",
    });
    expect(getComputedStyle(strong).textDecorationLine).toBe("none");
  } finally {
    removeCustomTheme(imported.id);
  }
});

it("saves bubble, wallpaper and feedback choices on the same client", async () => {
  using _env = installFakeEnvironment([]);
  using _prefs = settings();
  await using screen = await renderAppearance();
  applyThemePalette("vb-sketchbook", "light");
  await pick("Border style", "Dashed");
  await pick("Border width", "2 px");
  await pick("Corner radius", "8 px");
  await screen.getByText("Background", { exact: true }).click();
  await pick("Chat background", "Grid");
  await screen.getByText("Effects", { exact: true }).click();
  await pick("Motion", "Off");
  await pick("Notification bubbles", "Sticker");
  applyThemePalette("vb-mecha", "light");
  expect(
    getComputedStyle(screen.container.querySelector("[data-user-message-bubble]")!).borderRadius,
  ).toBe("8px");
  expect(
    getComputedStyle(screen.container.querySelector('[data-slot="composer-host"]')!, "::after")
      .borderTop,
  ).toContain("2px dashed");
  await expect
    .poll(async () => (await ensureLocalApi().persistence.getClientSettings())?.chatAppearance)
    .toMatchObject({
      border: "dashed",
      borderWidth: 2,
      radius: 8,
      motion: "none",
      notification: "sticker",
      background: "grid",
    });
});

it("stores only a reference, rejects invalid replacements and releases the previous photo", async () => {
  using _env = installFakeEnvironment([]);
  using prefs = settings();
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 3;
  const file = new File([await (await fetch(canvas.toDataURL())).blob()], "photo.png", {
    type: "image/png",
  });
  await changeChatWallpaper(file);
  const first = getClientSettings().chatAppearance.wallpaperId!;
  await expect.poll(() => prefs.root.dataset.vbWallpaper).toBe("ready");
  const firstUrl = prefs.root.style.getPropertyValue("--vb-chat-image");
  applyChatAppearance(prefs.root, DEFAULT_CLIENT_SETTINGS.chatAppearance);
  expect(prefs.root.style.getPropertyValue("--vb-chat-image")).toBe("");
  applyChatAppearance(prefs.root, getClientSettings().chatAppearance);
  await expect.poll(() => prefs.root.dataset.vbWallpaper).toBe("ready");
  expect(prefs.root.style.getPropertyValue("--vb-chat-image")).not.toBe(firstUrl);
  expect(prefs.root.style.getPropertyValue("--vb-chat-image")).toContain("blob:");
  const saved = await ensureLocalApi().persistence.getClientSettings();
  expect(saved?.chatAppearance.wallpaperId).toBe(first);
  expect(JSON.stringify(saved?.chatAppearance)).not.toContain("photo.png");
  const exported = exportChatTheme(
    getClientSettings().chatAppearance,
    "Private wallpaper",
  ).contents;
  expect(exported).not.toContain(first);
  expect(exported).not.toContain("blob:");
  expect(exported).not.toContain("data:image/");
  await expect(
    changeChatWallpaper(new File(["broken"], "broken.png", { type: "image/png" })),
  ).rejects.toThrow();
  expect(getClientSettings().chatAppearance.wallpaperId).toBe(first);
  await changeChatWallpaper(file);
  const second = getClientSettings().chatAppearance.wallpaperId!;
  expect(second).not.toBe(first);
  expect(await readChatWallpaper(first)).toBeNull();
  expect((await readChatWallpaper(second))?.type).toBe("image/webp");
  await changeChatWallpaper("remove");
  expect(await readChatWallpaper(second)).toBeNull();
  expect(prefs.root.style.getPropertyValue("--vb-chat-image")).toBe("");
  expect(getClientSettings().chatAppearance.background).toBe("theme");
});

it("keeps a single frame around an attached question and restores the art when a photo is missing", async () => {
  using _env = installFakeEnvironment([]);
  using prefs = settings();
  await using screen = await render(
    <div data-workspace-area="conversation">
      <ComposerSurface.Shell>
        <ComposerSurface.Host>
          <ComposerBanner.Dock>
            <ComposerBanner.Column>
              <ComposerBanner.Attachment>
                <ComposerBanner.Root variant="info">
                  <button type="button" data-pending-user-input-toggle="expanded">
                    Question
                  </button>
                </ComposerBanner.Root>
              </ComposerBanner.Attachment>
            </ComposerBanner.Column>
          </ComposerBanner.Dock>
          <div data-chat-composer-main-surface="true" className={composerMainSurfaceClassName()} />
        </ComposerSurface.Host>
      </ComposerSurface.Shell>
    </div>,
  );
  const conversation = screen.container.querySelector("[data-workspace-area]")!;
  const host = screen.container.querySelector('[data-slot="composer-host"]')!;
  const editor = screen.container.querySelector("[data-chat-composer-main-surface]")!;
  for (const id of ["vb-sketchbook", "vb-mecha", "vb-salvage"]) {
    applyThemePalette(id, "light");
    applyChatAppearance(prefs.root, {
      ...DEFAULT_CLIENT_SETTINGS.chatAppearance,
      background: "dots",
      border: "dotted",
      borderWidth: 2,
      radius: 8,
    });
    expect(getComputedStyle(host, "::after").display).not.toBe("none");
    expect(getComputedStyle(host, "::after").borderTop).toContain("2px dotted");
    expect(getComputedStyle(host, "::after").borderRadius).toBe("8px");
    expect(getComputedStyle(editor, "::after").borderBottomStyle).toBe("none");
    expect(getComputedStyle(editor, "::after").borderTopStyle).not.toBe("none");
    expect(getComputedStyle(conversation, "::before").content).toBe("none");
  }
  applyChatAppearance(prefs.root, {
    ...DEFAULT_CLIENT_SETTINGS.chatAppearance,
    background: "image",
    wallpaperId: "unavailable",
  });
  await expect.poll(() => prefs.root.dataset.vbWallpaper).toBe("missing");
  expect(getComputedStyle(conversation, "::before").content).not.toBe("none");
  expect(getComputedStyle(conversation, "::before").backgroundImage).toContain("salvage.svg");
});

it("follows the current theme until the user picks a strip style, then resets only that style", async () => {
  using _env = installFakeEnvironment([]);
  using _prefs = settings();
  await using screen = await render(
    <SettingsScopeProvider deviceOnly search={{}} onChange={() => {}}>
      <div className="h-dvh overflow-y-auto bg-background p-4 text-foreground">
        <VibeBossHudSection />
      </div>
    </SettingsScopeProvider>,
    { router: "/settings/appearance" },
  );
  const { innerWidth, innerHeight } = window;
  try {
    applyThemePalette("vb-sketchbook", "light");
    const original = readHudAppearance();
    expect(original.style).toBe("sketchbook");
    expect(original.palette?.canvas).toBe("#fffdf4");
    await page.viewport(390, 844);
    await pick("Strip style", "Mecha");
    await pick("Strip corners", "Rounded");
    await expect.poll(() => document.documentElement.scrollWidth).toBeLessThanOrEqual(390);
    await page.viewport(360, 780);
    await pick("Strip motion", "Off");
    const pinned = readHudAppearance();
    expect(pinned.palette?.canvas).toBe("#edf4f8");
    applyThemePalette("vb-salvage", "light");
    expect(readHudAppearance()).toEqual({
      ...original,
      palette: pinned.palette,
      style: "mecha",
      corners: "round",
      motion: "none",
    });
    // A closing popup can outlive a viewport change. Check the settings surface itself too.
    await expect.poll(() => document.documentElement.scrollWidth).toBeLessThanOrEqual(360);
    for (const width of [360, 390, 580]) {
      await page.viewport(width, 780);
      for (const label of ["Strip style", "Strip corners", "Strip motion"]) {
        const title = screen
          .getByRole("heading", { name: label })
          .element()
          .getBoundingClientRect();
        const choice = screen
          .getByRole("combobox", { name: label })
          .element()
          .getBoundingClientRect();
        expect(choice.right).toBeLessThanOrEqual(width);
        expect(title.bottom <= choice.top || title.right <= choice.left).toBe(true);
      }
    }
    await screen.getByRole("button", { name: "Reset strip style" }).click();
    const palette = readHudAppearance().palette;
    expect(palette?.canvas).toBe("#f4efe5");
    expect(readHudAppearance()).toEqual({
      ...original,
      palette,
      style: "salvage",
      corners: "round",
      motion: "none",
    });
    await screen.getByRole("button", { name: "Reset Strip corners" }).click();
    expect(readHudAppearance()).toEqual({ ...original, palette, style: "salvage", motion: "none" });
    await screen.getByRole("button", { name: "Reset Strip motion" }).click();
    await expect.poll(readHudAppearance).toEqual({ ...original, palette, style: "salvage" });
  } finally {
    await page.viewport(innerWidth, innerHeight);
  }
});
