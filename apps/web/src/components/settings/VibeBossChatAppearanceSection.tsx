import {
  DEFAULT_CLIENT_SETTINGS,
  MAX_INTERFACE_FONT_SIZE,
  MIN_INTERFACE_FONT_SIZE,
} from "@t3tools/contracts/settings";
import * as Equal from "effect/Equal";
import { T, useGT } from "gt-react";
import { ArrowUpIcon, PlusIcon, UploadIcon } from "lucide-react";
import { useRef, useState, type CSSProperties } from "react";

import { getClientSettings } from "../../hooks/useSettings";
import type { ChatAppearance } from "../../vibebossChatAppearance";
import { changeChatWallpaper } from "../../vibebossChatPreferences";
import { WALLPAPER_FILE_TYPES } from "../../vibebossChatWallpaper";
import { ComposerSurface } from "../chat/ComposerSurface";
import { Button } from "../ui/button";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import {
  SettingsRow,
  SettingsSection,
  SettingResetButton,
  useSettingsSearchTargetId,
} from "./settingsLayout";
import { useSearchableSetting, useSettingsSubsection } from "./settingsSearch";
import { FontFamilySettingsRow, useFontDefaultFamilies } from "./TypographySettings";
import { useScopedSettings, useUpdateScopedSettings } from "./useScopedSettings";
import { VibeBossAppearanceSelect as Choice } from "./VibeBossAppearanceSelect";
import { VibeBossChatThemeExport } from "./VibeBossChatThemeExport";

type Tab = "bubbles" | "text" | "background" | "effects";
const targets: Record<string, Tab> = {
  "vibeboss-chat-background": "background",
  "vibeboss-chat-border": "bubbles",
  "vibeboss-chat-font": "text",
  "vibeboss-chat-spacing": "text",
  "vibeboss-chat-emphasis": "text",
  "vibeboss-chat-effects": "effects",
  "vibeboss-chat-notification": "effects",
};
type Controls = { prefs: ChatAppearance; patch: (change: Partial<ChatAppearance>) => void };

function ChatExample() {
  const gt = useGT();
  return (
    <div
      data-vb-chat-preview=""
      aria-label={gt`Message preview`}
      role="img"
      className="space-y-3 overflow-hidden rounded-lg border border-border bg-background px-5 py-4"
    >
      <div data-message-role="user" className="flex justify-end">
        <div
          data-user-message-bubble=""
          className="max-w-[92%] rounded-2xl bg-message px-4 py-2 text-message-foreground"
        >
          <div className="chat-markdown text-sm leading-relaxed">
            <T>What changed today?</T>
          </div>
        </div>
      </div>
      <div data-message-role="assistant">
        <div className="chat-markdown wrap-anywhere text-sm leading-relaxed">
          <T>
            Try <strong>bold</strong>, <em>italics</em> and <u>underlining</u> together.
          </T>{" "}
          <code className="whitespace-nowrap">git diff</code>
        </div>
      </div>
      <ComposerSurface.Shell>
        <ComposerSurface.Host className="flex items-center justify-between gap-2 px-3 py-2 text-muted-foreground">
          <PlusIcon className="size-4 shrink-0" />
          <span className="min-w-0 flex-1 truncate text-sm">
            <T>Write a message</T>
          </span>
          <span className="rounded-full bg-primary p-1 text-primary-foreground">
            <ArrowUpIcon className="size-4" />
          </span>
        </ComposerSurface.Host>
      </ComposerSurface.Shell>
    </div>
  );
}

function ColorControl({
  label,
  value,
  fallback,
  onChange,
}: {
  label: string;
  value: string | null;
  fallback: string;
  onChange: (value: string | null) => void;
}) {
  const gt = useGT();
  return (
    <div className="flex items-center gap-1">
      <input
        type="color"
        aria-label={label}
        value={value ?? fallback}
        className="size-8 cursor-pointer rounded-lg border border-input bg-background p-0.5"
        onChange={(event) => onChange(event.currentTarget.value)}
      />
      {value ? (
        <SettingResetButton ariaLabel={gt`Reset ${{ label }}`} onClick={() => onChange(null)} />
      ) : null}
    </div>
  );
}

function BubbleControls({ prefs, patch }: Controls) {
  const gt = useGT();
  const setting = useSearchableSetting();
  const drawStroke = prefs.border !== "none" && prefs.border !== "theme";
  return (
    <>
      <SettingsRow
        {...setting("vibeboss-chat-border")}
        control={
          <div className="flex flex-wrap gap-2">
            <Choice
              label={gt`Border style`}
              value={prefs.border}
              onChange={(border) => patch({ border })}
              options={[
                ["theme", gt`Theme`],
                ["none", gt`None`],
                ["solid", gt`Solid`],
                ["dashed", gt`Dashed`],
                ["dotted", gt`Dotted`],
              ]}
            />
            {drawStroke ? (
              <Choice
                label={gt`Border width`}
                value={prefs.borderWidth}
                onChange={(borderWidth) => patch({ borderWidth })}
                options={[
                  [1, "1 px"],
                  [2, "2 px"],
                ]}
              />
            ) : null}
          </div>
        }
      />
      <SettingsRow
        title={gt`Corner radius`}
        control={
          <Choice
            label={gt`Corner radius`}
            value={prefs.radius}
            onChange={(radius) => patch({ radius })}
            options={[
              [null, gt`Theme`],
              [0, "0 px"],
              [8, "8 px"],
              [16, "16 px"],
              [24, "24 px"],
            ]}
          />
        }
      />
      <SettingsRow
        title={gt`Message bubble tint`}
        control={
          <ColorControl
            label={gt`Message bubble tint`}
            value={prefs.bubbleColor}
            fallback="#75a5ff"
            onChange={(bubbleColor) => patch({ bubbleColor })}
          />
        }
      />
    </>
  );
}

function TextControls({ prefs, patch }: Controls) {
  const gt = useGT();
  const setting = useSearchableSetting();
  const families = useFontDefaultFamilies();
  const parts = [
    ["bold", gt`Bold`],
    ["italic", gt`Italics`],
    ["underline", gt`Underlines and links`],
  ] as const;
  return (
    <>
      <FontFamilySettingsRow
        {...setting("vibeboss-chat-font")}
        defaultFamily={families.interfaceFamily}
        resetLabel={gt`Reset message font`}
        value={prefs.fontFamily}
        defaultValue=""
        description={gt`Applies to messages. Code and the composer keep their own fonts.`}
        onValueChange={(fontFamily) => patch({ fontFamily })}
        onReset={() => patch({ fontFamily: "", fontSize: null })}
        size={{
          label: gt`Message font size`,
          min: MIN_INTERFACE_FONT_SIZE,
          max: MAX_INTERFACE_FONT_SIZE,
          value: prefs.fontSize,
          defaultValue: null,
          onAuto: () => patch({ fontSize: null }),
          onChange: (fontSize) => patch({ fontSize }),
        }}
      />
      <SettingsRow
        {...setting("vibeboss-chat-spacing")}
        control={
          <Choice
            label={gt`Line spacing`}
            value={prefs.lineSpacing}
            onChange={(lineSpacing) => patch({ lineSpacing })}
            options={[
              ["compact", gt`Compact`],
              ["default", gt`Default`],
              ["relaxed", gt`Relaxed`],
            ]}
          />
        }
      />
      <SettingsRow {...setting("vibeboss-chat-emphasis")}>
        <div className="grid gap-3 pt-2 pb-2">
          {parts.map(([part, label]) => {
            const colorKey = `${part}Color` as const;
            const style = prefs[part];
            return (
              <div key={part} className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-sm">{label}</span>
                <div className="flex flex-wrap items-center gap-2">
                  {part === "bold" ? (
                    <Choice
                      label={gt`Font weight`}
                      value={prefs.boldWeight}
                      onChange={(boldWeight) => patch({ boldWeight })}
                      options={[
                        [null, gt`Auto`],
                        [600, "600"],
                        [700, "700"],
                        [800, "800"],
                        [900, "900"],
                      ]}
                    />
                  ) : null}
                  <Choice
                    label={label}
                    value={style}
                    onChange={(mode) => patch({ [part]: mode })}
                    options={[
                      ["theme", gt`Theme`],
                      ["plain", gt`Plain`],
                      ["marker", gt`Highlighter`],
                      ["solid", gt`Underline`],
                      ["dashed", gt`Dashed`],
                      ["wavy", gt`Wavy`],
                    ]}
                  />
                  {style !== "theme" && style !== "plain" ? (
                    <ColorControl
                      label={gt`${{ label }} color`}
                      value={prefs[colorKey]}
                      fallback={style === "marker" ? "#f8c243" : "#3574cf"}
                      onChange={(color) => patch({ [colorKey]: color })}
                    />
                  ) : null}
                </div>
              </div>
            );
          })}
        </div>
      </SettingsRow>
    </>
  );
}

function BackgroundControls({
  prefs,
  patch,
  busy,
  changeImage,
}: Controls & {
  busy: boolean;
  changeImage: (file: File | "remove") => void;
}) {
  const gt = useGT();
  const setting = useSearchableSetting();
  const input = useRef<HTMLInputElement>(null);
  const ratio = (prefs.intensity - 5) / 30;
  return (
    <SettingsRow
      {...setting("vibeboss-chat-background")}
      control={
        <Choice
          label={gt`Chat background`}
          value={prefs.background}
          options={[
            ["theme", gt`Theme`],
            ["glow", gt`Glow`],
            ["dots", gt`Dots`],
            ["grid", gt`Grid`],
            ["image", gt`Photo`],
          ]}
          onChange={(background) => {
            if (background === "image" && !prefs.wallpaperId) input.current?.click();
            else patch({ background });
          }}
        />
      }
    >
      <div className="grid gap-3 pt-3">
        {prefs.background !== "theme" ? (
          <label className="flex items-center gap-3 text-sm">
            <T>Intensity</T>
            <input
              type="range"
              min={5}
              max={35}
              step={1}
              aria-label={gt`Background intensity`}
              className="settings-slider min-w-0 flex-1"
              value={prefs.intensity}
              style={
                {
                  "--settings-slider-progress": ratio * 100 + "%",
                  "--settings-slider-fill-offset": 0.5 - ratio + "rem",
                } as CSSProperties
              }
              onChange={(event) => patch({ intensity: event.currentTarget.valueAsNumber })}
            />
            <span className="w-10 text-right tabular-nums">{prefs.intensity}%</span>
          </label>
        ) : null}
        <div className="flex flex-wrap items-center gap-2">
          <input
            hidden
            ref={input}
            type="file"
            accept={WALLPAPER_FILE_TYPES.join(",")}
            onChange={(event) => {
              const file = event.currentTarget.files?.[0];
              event.currentTarget.value = "";
              if (file) changeImage(file);
            }}
          />
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => input.current?.click()}
          >
            <UploadIcon />
            {prefs.wallpaperId ? gt`Replace photo` : gt`Choose photo`}
          </Button>
          {prefs.wallpaperId ? (
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => changeImage("remove")}>
              <T>Remove photo</T>
            </Button>
          ) : null}
        </div>
        <p className="text-xs text-muted-foreground">
          <T>JPEG, PNG or WebP up to 10 MB. Photos stay on this device.</T>
        </p>
        <p data-vb-wallpaper-warning="" className="text-xs text-warning-foreground">
          <T>Photo unavailable here. Choose another photo or use the theme background.</T>
        </p>
      </div>
    </SettingsRow>
  );
}

function EffectControls({ prefs, patch }: Controls) {
  const gt = useGT();
  const setting = useSearchableSetting();
  return (
    <>
      <SettingsRow
        {...setting("vibeboss-chat-effects")}
        description={gt`Respects your system's reduced motion setting.`}
        control={
          <Choice
            label={gt`Motion`}
            value={prefs.motion}
            onChange={(motion) => patch({ motion })}
            options={[
              ["theme", gt`Theme`],
              ["subtle", gt`Subtle`],
              ["spring", gt`Spring`],
              ["none", gt`Off`],
            ]}
          />
        }
      />
      <SettingsRow
        {...setting("vibeboss-chat-notification")}
        control={
          <div className="flex flex-wrap gap-2">
            <Choice
              label={gt`Notification bubbles`}
              value={prefs.notification}
              onChange={(notification) => patch({ notification })}
              options={[
                ["theme", gt`Theme`],
                ["soft", gt`Soft`],
                ["outline", gt`Outline`],
                ["sticker", gt`Sticker`],
              ]}
            />
            <Button
              variant="outline"
              size="sm"
              onClick={() =>
                toastManager.add(
                  stackedThreadToast({
                    type: "success",
                    title: gt`Notification preview`,
                  }),
                )
              }
            >
              <T>Try it</T>
            </Button>
          </div>
        }
      />
    </>
  );
}

export function VibeBossChatAppearanceSection() {
  const gt = useGT();
  const subsection = useSettingsSubsection();
  const prefs = useScopedSettings().chatAppearance;
  const update = useUpdateScopedSettings();
  const [busy, setBusy] = useState(false);
  const target = useSettingsSearchTargetId();
  const [tab, setTab] = useState<Tab>(() => (target ? (targets[target] ?? "bubbles") : "bubbles"));
  const [lastTarget, setLastTarget] = useState(target);
  if (target !== lastTarget) {
    setLastTarget(target);
    if (target && targets[target]) setTab(targets[target]);
  }
  const tabs = [
    ["bubbles", gt`Bubbles`],
    ["text", gt`Text`],
    ["background", gt`Background`],
    ["effects", gt`Effects`],
  ] as const;
  const patch = (change: Partial<ChatAppearance>) => {
    update({ chatAppearance: { ...getClientSettings().chatAppearance, ...change } });
  };
  const changeImage = async (change: File | "remove" | "reset") => {
    setBusy(true);
    try {
      await changeChatWallpaper(change);
    } catch {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Could not update chat appearance`,
          description:
            typeof change === "string"
              ? gt`Try again.`
              : gt`Choose a JPEG, PNG or WebP up to 10 MB.`,
        }),
      );
    }
    setBusy(false);
  };
  return (
    <SettingsSection
      {...subsection("vibeboss-chat-appearance")}
      variant="plain"
      data-settings-scroll-align="start"
      className="scroll-mt-5"
      description={gt`Changes are saved on this device and stay in effect when you switch themes.`}
      headerAction={
        <div className="flex flex-wrap items-center gap-2">
          {!Equal.equals(prefs, DEFAULT_CLIENT_SETTINGS.chatAppearance) ? (
            <Button
              size="xs"
              variant="ghost"
              disabled={busy}
              onClick={() => void changeImage("reset")}
            >
              <T>Reset chat appearance</T>
            </Button>
          ) : null}
          <VibeBossChatThemeExport prefs={prefs} disabled={busy} />
        </div>
      }
    >
      <div className="grid min-w-0 gap-3">
        <ChatExample />
        <ToggleGroup
          variant="segmented"
          aria-label={gt`Chat appearance`}
          className="w-full flex-wrap"
          value={[tab]}
          onValueChange={(next) => {
            const selected = tabs.find(([key]) => key === next[0]);
            if (selected) setTab(selected[0]);
          }}
        >
          {tabs.map(([key, title]) => (
            <Toggle key={key} className="flex-1" value={key}>
              {title}
            </Toggle>
          ))}
        </ToggleGroup>
        <div className="divide-y divide-border/60 rounded-xl border border-border/70 bg-card/60">
          {tab === "bubbles" ? <BubbleControls prefs={prefs} patch={patch} /> : null}
          {tab === "text" ? <TextControls prefs={prefs} patch={patch} /> : null}
          {tab === "background" ? (
            <BackgroundControls
              prefs={prefs}
              patch={patch}
              busy={busy}
              changeImage={(change) => void changeImage(change)}
            />
          ) : null}
          {tab === "effects" ? <EffectControls prefs={prefs} patch={patch} /> : null}
        </div>
      </div>
    </SettingsSection>
  );
}
