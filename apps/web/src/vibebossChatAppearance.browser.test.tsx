import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { parseThemeImport } from "@t3tools/shared/vscodeThemeImport";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "./index.css";
import { installFakeEnvironment } from "../test/fakeEnvironment";
import { render } from "../test/render";
import { ComposerBanner } from "./components/chat/ComposerBanner";
import { ComposerSurface, composerMainSurfaceClassName } from "./components/chat/ComposerSurface";
import { SettingsScopeProvider } from "./components/settings/SettingsScopeContext";
import { ThemeEditorPanel } from "./components/settings/ThemeEditorPanel";
import { TypographySection } from "./components/settings/TypographySettings";
import { VibeBossHudSection } from "./components/settings/VibeBossHudSection";
import {
  __setClientSettingsForTests,
  getClientSettings,
  subscribeClientSettings,
} from "./hooks/useSettings";
import { ensureLocalApi } from "./localApi";
import {
  applyThemePalette,
  getThemeDefinition,
  installCustomTheme,
  removeCustomTheme,
  serializeThemeFile,
  T3_CHAT_THEME,
} from "./themePalette";
import { readHudAppearance } from "./vibebossAppearance";
import {
  DEFAULT_THEME_CHAT_STYLE,
  getThemeChatMotion,
  setChatPreferences,
  setThemeChatStyle,
} from "./vibebossChatAppearance";
import {
  changeChatWallpaper,
  setChatWallpaperIntensity,
  updateChatTypography,
} from "./vibebossChatPreferences";
import { readChatWallpaper } from "./vibebossChatWallpaper";

function settings() {
  __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
  const root = document.documentElement;
  const apply = () => setChatPreferences(getClientSettings());
  const unsubscribe = subscribeClientSettings(apply);
  apply();
  return {
    root,
    [Symbol.dispose]() {
      unsubscribe();
      applyThemePalette("system");
      setChatPreferences(DEFAULT_CLIENT_SETTINGS);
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

function renderEditor(seedName: string) {
  return render(
    <ThemeEditorPanel
      open
      initialAppearance="light"
      editingTheme={null}
      seedTheme={getThemeDefinition("vb-sketchbook")}
      seedName={seedName}
      onSaved={() => true}
      onOpenChange={() => {}}
      restoreTheme={() => applyThemePalette(T3_CHAT_THEME.id, "light")}
    />,
    { router: "/settings/appearance" },
  );
}

it("saves a duplicate through the editor, clears its styling on Rose and restores it on import", async () => {
  using _env = installFakeEnvironment([]);
  using prefs = settings();
  await using screen = await renderEditor("Pocket book");
  const strong = screen.container.querySelector("strong")!;
  const bubble = screen.container.querySelector("[data-user-message-bubble]")!;
  const code = screen.container.querySelector("code")!;
  const originalCodeFamily = getComputedStyle(code).fontFamily;
  await pick("Border style", "Dashed");
  await pick("Border width", "2 px");
  await pick("Corner radius", "8 px");
  await screen.getByRole("button", { name: "Background", exact: true }).click();
  await pick("Chat background", "Grid");
  await screen.getByRole("button", { name: "Effects", exact: true }).click();
  await pick("Button and notification motion", "Off");
  await pick("Notification bubbles", "Sticker");
  await screen.getByRole("button", { name: "Text", exact: true }).click();
  await pick("Message font size", "18 px");
  await pick("Line spacing", "Relaxed");
  const family = screen.getByRole("textbox", { name: "Message font family", exact: true });
  await family.fill('"Arial"');
  await userEvent.keyboard("{Enter}");
  await expect.element(family).toHaveValue("Arial");
  await pick("Bold", "Wavy");
  await pick("Italics", "Highlighter");
  await pick("Underlines and links", "Dashed");
  expect(getComputedStyle(strong).textDecorationStyle).toBe("wavy");
  expect(getComputedStyle(strong).fontSize).toBe("18px");
  expect(getComputedStyle(code).fontFamily).toBe(originalCodeFamily);
  expect(getComputedStyle(screen.container.querySelector("em")!).backgroundImage).toContain(
    "linear-gradient",
  );
  expect(getComputedStyle(screen.container.querySelector("u")!).textDecorationStyle).toBe("dashed");
  expect(getComputedStyle(bubble).borderRadius).toBe("8px");
  expect(getThemeChatMotion()).toBe("none");
  await screen.getByRole("button", { name: "Create theme", exact: true }).click();
  const saved = getThemeDefinition("pocket-book")!;
  try {
    expect(saved.chat).toMatchObject({
      border: "dashed",
      borderWidth: 2,
      radius: 8,
      motion: "none",
      notification: "sticker",
      background: "grid",
      fontFamily: "Arial",
      fontSize: 18,
      lineSpacing: "relaxed",
    });
    const file = serializeThemeFile(saved);
    removeCustomTheme(saved.id);
    const imported = installCustomTheme(parseThemeImport(file));
    expect(imported.chat).toEqual(saved.chat);
    applyThemePalette(imported.id, "light");
    expect(getComputedStyle(bubble).outlineStyle).toBe("dashed");
    applyThemePalette(T3_CHAT_THEME.id, "light");
    expect(getComputedStyle(bubble).outlineStyle).not.toBe("dashed");
    expect(getThemeChatMotion()).toBe("theme");
    expect(prefs.root.dataset.vbNotification).toBeUndefined();
    applyThemePalette(saved.id, "light");
    expect(getComputedStyle(bubble).outlineStyle).toBe("dashed");
    expect(getComputedStyle(strong).fontSize).toBe("18px");
    expect(getClientSettings().chatTypography).toEqual(DEFAULT_CLIENT_SETTINGS.chatTypography);
  } finally {
    removeCustomTheme(saved.id);
  }
});

it("only overrides the chosen font fields and returns to the current theme on reset", async () => {
  using _env = installFakeEnvironment([]);
  using prefs = settings();
  await using screen = await render(
    <SettingsScopeProvider deviceOnly search={{}} onChange={() => {}}>
      <TypographySection />
      <div data-message-role="assistant">
        <div className="chat-markdown">
          Reading <code>git diff</code>
        </div>
      </div>
    </SettingsScopeProvider>,
    { router: "/settings/appearance" },
  );
  const first = {
    ...DEFAULT_THEME_CHAT_STYLE,
    fontSize: 18,
    fontFamily: "Georgia",
    lineSpacing: "relaxed",
  } as const;
  const second = {
    ...DEFAULT_THEME_CHAT_STYLE,
    fontSize: 15,
    fontFamily: "Arial",
    lineSpacing: "compact",
  } as const;
  const prose = screen.container.querySelector(".chat-markdown")!;
  setThemeChatStyle(first);
  expect(getComputedStyle(prose).fontSize).toBe("18px");
  setThemeChatStyle(second);
  expect(getComputedStyle(prose).fontSize).toBe("15px");
  await pick("Message font size", "20 px");
  await expect.poll(() => getComputedStyle(prose).fontSize).toBe("20px");
  setThemeChatStyle(first);
  expect(getComputedStyle(prose).fontSize).toBe("20px");
  expect(getComputedStyle(prose).fontFamily).toContain("Georgia");
  expect(prefs.root.dataset.vbSpacing).toBe("relaxed");
  await pick("Line spacing", "Default");
  await expect.poll(() => prefs.root.dataset.vbSpacing).toBeUndefined();
  setThemeChatStyle(second);
  expect(getComputedStyle(prose).fontFamily).toContain("Arial");
  expect(prefs.root.dataset.vbSpacing).toBeUndefined();
  await pick("Line spacing", "Follow theme");
  await screen.getByRole("button", { name: "Reset message font" }).click();
  await expect.poll(() => getComputedStyle(prose).fontSize).toBe("15px");
  expect(prefs.root.dataset.vbSpacing).toBe("compact");
  expect(getClientSettings().chatTypography).toEqual(DEFAULT_CLIENT_SETTINGS.chatTypography);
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
  const first = getClientSettings().chatWallpaper.id!;
  await expect.poll(() => prefs.root.dataset.vbWallpaper).toBe("ready");
  const firstUrl = prefs.root.style.getPropertyValue("--vb-chat-image");
  applyThemePalette("vb-mecha", "light");
  applyThemePalette("vb-sketchbook", "light");
  expect(prefs.root.style.getPropertyValue("--vb-chat-image")).toBe(firstUrl);
  expect(firstUrl).toContain("blob:");
  const saved = await ensureLocalApi().persistence.getClientSettings();
  expect(saved?.chatWallpaper.id).toBe(first);
  expect(JSON.stringify(saved?.chatWallpaper)).not.toContain("photo.png");
  const exported = serializeThemeFile(getThemeDefinition("vb-sketchbook")!);
  expect(exported).not.toContain(first);
  expect(exported).not.toContain("blob:");
  expect(exported).not.toContain("data:image/");
  await expect(
    changeChatWallpaper(new File(["broken"], "broken.png", { type: "image/png" })),
  ).rejects.toThrow();
  expect(getClientSettings().chatWallpaper.id).toBe(first);
  const persistence = ensureLocalApi().persistence;
  const persist = persistence.setClientSettings.bind(persistence);
  const started = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  using write = vi.spyOn(persistence, "setClientSettings").mockImplementationOnce(async (next) => {
    started.resolve();
    await resume.promise;
    await persist(next);
  });
  const replacement = changeChatWallpaper(file);
  await started.promise;
  const intensity = setChatWallpaperIntensity(31);
  const size = updateChatTypography({ fontSize: 20 });
  const spacing = updateChatTypography({ lineSpacing: "compact" });
  resume.resolve();
  await Promise.all([replacement, intensity, size, spacing]);
  expect(write).toHaveBeenCalled();
  const second = getClientSettings().chatWallpaper.id!;
  expect(second).not.toBe(first);
  expect(await persistence.getClientSettings()).toMatchObject({
    chatWallpaper: { id: second, intensity: 31 },
    chatTypography: { fontSize: 20, lineSpacing: "compact" },
  });
  expect(await readChatWallpaper(first)).toBeNull();
  expect((await readChatWallpaper(second))?.type).toBe("image/webp");
  await changeChatWallpaper("remove");
  expect(await readChatWallpaper(second)).toBeNull();
  expect(prefs.root.style.getPropertyValue("--vb-chat-image")).toBe("");
  expect(getClientSettings().chatWallpaper.id).toBeNull();
  await changeChatWallpaper(file);
  const third = getClientSettings().chatWallpaper.id!;
  await changeChatWallpaper("reset");
  expect(await readChatWallpaper(third)).toBeNull();
  expect(getClientSettings().chatWallpaper).toEqual(DEFAULT_CLIENT_SETTINGS.chatWallpaper);
  expect(getClientSettings().chatTypography).toEqual(DEFAULT_CLIENT_SETTINGS.chatTypography);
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
    setThemeChatStyle({
      ...DEFAULT_THEME_CHAT_STYLE,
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
  applyThemePalette("vb-salvage", "light");
  setChatPreferences({
    chatTypography: DEFAULT_CLIENT_SETTINGS.chatTypography,
    chatWallpaper: { id: "unavailable", intensity: 15 },
  });
  await expect.poll(() => prefs.root.dataset.vbWallpaper).toBe("missing");
  expect(getComputedStyle(conversation, "::before").content).not.toBe("none");
  expect(getComputedStyle(conversation, "::before").backgroundImage).toContain("salvage.svg");
});

it("keeps the preset illustration in a copy and hides it behind a chosen background", async () => {
  using _env = installFakeEnvironment([]);
  using _prefs = settings();
  await using screen = await render(<div data-workspace-area="conversation" />);
  const conversation = screen.container.querySelector("[data-workspace-area]")!;
  for (const art of ["mecha", "salvage"]) {
    const preset = getThemeDefinition(`vb-${art}`)!;
    const copy = installCustomTheme(
      parseThemeImport(serializeThemeFile({ ...preset, id: `${art}-copy`, label: `${art} copy` })),
    );
    try {
      applyThemePalette(copy.id, "light");
      expect(getComputedStyle(conversation, "::before").backgroundImage).toContain(`${art}.svg`);
      setThemeChatStyle({ ...DEFAULT_THEME_CHAT_STYLE, background: "dots" });
      expect(getComputedStyle(conversation, "::before").content).toBe("none");
    } finally {
      removeCustomTheme(copy.id);
    }
  }
});

it("keeps classic black by default, opts into the theme and resets only the strip style", async () => {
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
    applyThemePalette(T3_CHAT_THEME.id, "light");
    const original = readHudAppearance();
    expect(original.style).toBe("classic");
    expect(original.palette).toBeUndefined();
    applyThemePalette("vb-sketchbook", "light");
    expect(readHudAppearance().style).toBe("classic");
    await pick("Strip style", "Follow theme");
    expect(readHudAppearance().style).toBe("sketchbook");
    expect(readHudAppearance().palette?.canvas).toBe("#fffdf4");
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
    expect(readHudAppearance()).toEqual({ ...original, corners: "round", motion: "none" });
    await screen.getByRole("button", { name: "Reset Strip corners" }).click();
    expect(readHudAppearance()).toEqual({ ...original, motion: "none" });
    await screen.getByRole("button", { name: "Reset Strip motion" }).click();
    await expect.poll(readHudAppearance).toEqual(original);
  } finally {
    await page.viewport(innerWidth, innerHeight);
  }
});
