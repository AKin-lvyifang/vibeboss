import { MAX_INTERFACE_FONT_SIZE, MIN_INTERFACE_FONT_SIZE } from "@t3tools/contracts/settings";
import type { ThemeChatStyle } from "@t3tools/contracts/vibebossChatAppearance";
import { T, useGT } from "gt-react";
import { ArrowUpIcon, ChevronDownIcon, ChevronRightIcon, PlusIcon } from "lucide-react";
import { useState } from "react";
import { DEFAULT_THEME_CHAT_STYLE } from "../../vibebossChatAppearance";
import { ComposerSurface } from "../chat/ComposerSurface";
import { Button } from "../ui/button";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { SettingsRow, SettingResetButton } from "./settingsLayout";
import { FontFamilySettingsRow } from "./TypographySettings";
import { VibeBossAppearanceSelect as Choice } from "./VibeBossAppearanceSelect";
import { VibeBossChatIntensity } from "./VibeBossChatIntensity";

type Tab = "bubbles" | "text" | "background" | "effects";
type Controls = { prefs: ThemeChatStyle; patch: (change: Partial<ThemeChatStyle>) => void };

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
  const drawStroke = prefs.border !== "none" && prefs.border !== "theme";
  return (
    <>
      <SettingsRow
        title={gt`Bubble and composer borders`}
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
  const parts = [
    ["bold", gt`Bold`],
    ["italic", gt`Italics`],
    ["underline", gt`Underlines and links`],
  ] as const;
  return (
    <>
      <FontFamilySettingsRow
        title={gt`Message font`}
        defaultFamily={gt`System default`}
        resetLabel={gt`Reset message font`}
        value={prefs.fontFamily}
        defaultValue=""
        description={gt`Applies to messages. Code and the composer keep their own fonts.`}
        // CSS habit: "Kaiti SC". Theme files reject quotes, and the font stack adds its own.
        onValueChange={(fontFamily) => patch({ fontFamily: fontFamily.replace(/["']/g, "") })}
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
        title={gt`Line spacing`}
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
      <SettingsRow title={gt`Text emphasis`}>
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

function BackgroundControls({ prefs, patch }: Controls) {
  const gt = useGT();
  return (
    <SettingsRow
      title={gt`Chat background`}
      control={
        <Choice
          label={gt`Chat background`}
          value={prefs.background}
          options={[
            ["theme", gt`Theme`],
            ["glow", gt`Glow`],
            ["dots", gt`Dots`],
            ["grid", gt`Grid`],
          ]}
          onChange={(background) => patch({ background })}
        />
      }
    >
      {prefs.background !== "theme" ? (
        <VibeBossChatIntensity
          value={prefs.intensity}
          onChange={(intensity) => patch({ intensity })}
        />
      ) : null}
    </SettingsRow>
  );
}

function EffectControls({ prefs, patch }: Controls) {
  const gt = useGT();
  return (
    <>
      <SettingsRow
        title={gt`Button and notification motion`}
        description={gt`Respects your system's reduced motion setting.`}
        control={
          <Choice
            label={gt`Button and notification motion`}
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
        title={gt`Notification bubbles`}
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

export function VibeBossThemeChatFields({
  style,
  onChange,
}: {
  style: ThemeChatStyle | undefined;
  onChange: (style: ThemeChatStyle | undefined) => void;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(true);
  const [tab, setTab] = useState<Tab>("bubbles");
  const prefs = style ?? DEFAULT_THEME_CHAT_STYLE;
  const patch = (change: Partial<ThemeChatStyle>) => onChange({ ...prefs, ...change });
  const tabs = [
    ["bubbles", gt`Bubbles`],
    ["text", gt`Text`],
    ["background", gt`Background`],
    ["effects", gt`Effects`],
  ] as const;
  return (
    <div className="min-w-0 space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-1">
        <Button size="xs" variant="ghost" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? <ChevronDownIcon /> : <ChevronRightIcon />}
          <T>Chat appearance</T>
        </Button>
        {style ? (
          <SettingResetButton
            ariaLabel={gt`Reset chat appearance`}
            onClick={() => onChange(undefined)}
          />
        ) : null}
      </div>
      {open ? (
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
              <Toggle key={key} className="min-w-fit flex-1" value={key}>
                {title}
              </Toggle>
            ))}
          </ToggleGroup>
          <div className="divide-y divide-border/60 rounded-xl border border-border/70 bg-card/60">
            {tab === "bubbles" ? <BubbleControls prefs={prefs} patch={patch} /> : null}
            {tab === "text" ? <TextControls prefs={prefs} patch={patch} /> : null}
            {tab === "background" ? <BackgroundControls prefs={prefs} patch={patch} /> : null}
            {tab === "effects" ? <EffectControls prefs={prefs} patch={patch} /> : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}
