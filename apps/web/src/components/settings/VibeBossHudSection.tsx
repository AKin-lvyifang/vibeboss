import { useGT } from "gt-react";
import { EyeIcon } from "lucide-react";
import { useState, type PointerEvent } from "react";

import { useRenderedAppearance } from "../../hooks/useTheme";
import { cn } from "../../lib/utils";
import {
  clampHudAvatarCrop,
  DEFAULT_HUD_AVATAR_CROP,
  DEFAULT_HUD_IMAGE_URL,
  HUD_PREVIEW_EVENT,
  avatarCropBounds,
  type HudAvatarCrop,
  type HudAvatarShape,
  UPLOADED_HUD_AVATAR_CROP,
  useHudAvatarCrop,
  useHudAvatarShape,
  useHudDoNotDisturb,
  useHudEnabled,
  DEFAULT_HUD_STYLE,
  useHudStyle,
  useHudCorners,
  useHudMotion,
  useSplashImage,
} from "../../vibebossAppearance";
import { stylePalettes } from "../../vibebossThemes/palettes";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { SettingResetButton, SettingsRow, SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import { VibeBossAppearanceSelect as Choice } from "./VibeBossAppearanceSelect";

const PICKER_MAX_WIDTH = 160;
const PICKER_MAX_HEIGHT = 220;

/** The chosen square at `size` pixels, drawn the way the HUD will show it. */
function AvatarPreview({
  image,
  crop,
  aspect,
  shape,
  size,
}: {
  image: string;
  crop: HudAvatarCrop;
  aspect: number;
  shape: HudAvatarShape;
  size: number;
}) {
  return (
    <span
      className={cn(
        "block shrink-0 bg-no-repeat",
        shape === "circle" ? "rounded-full" : "rounded-sm",
      )}
      style={{
        width: size,
        height: size,
        backgroundImage: `url("${image}")`,
        backgroundSize: `${size / crop.size}px auto`,
        backgroundPosition: `${(-(crop.centerX - crop.size / 2) / crop.size) * size}px ${(-(crop.centerY * aspect - crop.size / 2) / crop.size) * size}px`,
      }}
    />
  );
}

function AvatarPicker({
  image,
  crop,
  aspect,
  shape,
  label,
  onAspect,
  onChange,
}: {
  image: string;
  crop: HudAvatarCrop;
  aspect: number;
  shape: HudAvatarShape;
  label: string;
  onAspect: (aspect: number) => void;
  onChange: (crop: HudAvatarCrop) => void;
}) {
  const width = Math.min(PICKER_MAX_WIDTH, PICKER_MAX_HEIGHT / aspect);
  const height = width * aspect;
  const side = crop.size * width;
  const moveTo = (event: PointerEvent<HTMLDivElement>) => {
    const bounds = event.currentTarget.getBoundingClientRect();
    onChange(
      clampHudAvatarCrop(
        {
          ...crop,
          centerX: (event.clientX - bounds.left) / bounds.width,
          centerY: (event.clientY - bounds.top) / bounds.height,
        },
        aspect,
      ),
    );
  };
  return (
    <div
      aria-label={label}
      className="relative shrink-0 cursor-grab touch-none overflow-hidden rounded-md border bg-muted"
      role="img"
      style={{ width, height }}
      onPointerDown={(event) => {
        event.currentTarget.setPointerCapture(event.pointerId);
        moveTo(event);
      }}
      onPointerMove={(event) => {
        if (event.buttons === 1) moveTo(event);
      }}
    >
      <img
        alt=""
        className="pointer-events-none size-full"
        draggable={false}
        src={image}
        onLoad={(event) =>
          onAspect(event.currentTarget.naturalHeight / event.currentTarget.naturalWidth)
        }
      />
      <span
        className={cn(
          "pointer-events-none absolute border-2 border-primary",
          shape === "circle" ? "rounded-full" : "rounded-md",
        )}
        style={{
          width: side,
          height: side,
          left: crop.centerX * width - side / 2,
          top: crop.centerY * height - side / 2,
        }}
      />
    </div>
  );
}

/** macOS only: the strip under the notch that says which threads need the user. */
export function VibeBossHudSection() {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const styleSetting = searchableSetting("vibeboss-hud-style");
  const cornersSetting = searchableSetting("vibeboss-hud-corners");
  const motionSetting = searchableSetting("vibeboss-hud-motion");
  const [enabled, setEnabled] = useHudEnabled();
  const [style, setStyle] = useHudStyle();
  const [corners, setCorners] = useHudCorners();
  const [motion, setMotion] = useHudMotion();
  const mode = useRenderedAppearance();
  const stripBackground =
    style === "theme"
      ? "var(--app-theme-canvas, #000)"
      : style === "classic"
        ? "#000"
        : stylePalettes[style][mode].canvas;
  const [doNotDisturb, setDoNotDisturb] = useHudDoNotDisturb();
  const [shape, setShape] = useHudAvatarShape();
  const [storedCrop, setStoredCrop] = useHudAvatarCrop();
  const [splashImage] = useSplashImage();
  // Until the image has loaded its size is unknown; the default figure is 2:3.
  const [loaded, setLoaded] = useState<{ image: string; aspect: number } | null>(null);
  const image = splashImage ?? DEFAULT_HUD_IMAGE_URL;
  const aspect = loaded?.image === image ? loaded.aspect : 1.5;
  const crop = clampHudAvatarCrop(
    storedCrop ?? (splashImage === null ? DEFAULT_HUD_AVATAR_CROP : UPLOADED_HUD_AVATAR_CROP),
    aspect,
  );
  const bounds = avatarCropBounds(aspect);
  const shapeLabels: Record<HudAvatarShape, string> = {
    square: gt`Square`,
    circle: gt`Circle`,
  };

  return (
    <SettingsSection
      id="appearance-vibeboss-hud"
      data-settings-scroll-align="start"
      className="scroll-mt-5"
      title={gt`Menu bar strip`}
      description={gt`Classic black by default. Choose a style or follow your theme on this Mac.`}
      headerAction={
        <Button
          variant="outline"
          size="sm"
          disabled={!enabled}
          onClick={() => window.dispatchEvent(new Event(HUD_PREVIEW_EVENT))}
        >
          <EyeIcon />
          {gt`Preview strip`}
        </Button>
      }
    >
      <SettingsRow
        {...searchableSetting("vibeboss-hud")}
        title={gt`Show the menu bar strip`}
        description={gt`Shows which threads need you, on top of the menu bar.`}
        control={
          <Switch
            aria-label={gt`Show the menu bar strip`}
            checked={enabled}
            onCheckedChange={setEnabled}
          />
        }
      />
      <SettingsRow
        {...searchableSetting("vibeboss-hud-do-not-disturb")}
        description={gt`Shows only the avatar and moon icon while collapsed.`}
        control={
          <Switch
            aria-label={gt`Do not disturb`}
            checked={doNotDisturb}
            disabled={!enabled}
            onCheckedChange={setDoNotDisturb}
          />
        }
      />
      <SettingsRow
        {...styleSetting}
        resetAction={
          style !== DEFAULT_HUD_STYLE ? (
            <SettingResetButton
              ariaLabel={gt`Reset strip style`}
              onClick={() => setStyle(DEFAULT_HUD_STYLE)}
            />
          ) : null
        }
        control={
          <Choice
            label={styleSetting.title}
            value={style}
            onChange={(v) => setStyle(v)}
            options={[
              ["theme", gt`Follow theme`],
              ["classic", gt`Classic black`],
              ["sketchbook", gt`Sketchbook`],
              ["mecha", gt`Mecha`],
              ["salvage", gt`Salvage`],
            ]}
          />
        }
      />
      <SettingsRow
        {...cornersSetting}
        resetAction={
          corners !== "auto" ? (
            <SettingResetButton
              ariaLabel={gt`Reset ${{ label: cornersSetting.title }}`}
              onClick={() => setCorners("auto")}
            />
          ) : null
        }
        control={
          <Choice
            label={cornersSetting.title}
            value={corners}
            onChange={(v) => setCorners(v)}
            options={[
              ["auto", gt`Auto`],
              ["square", gt`Square`],
              ["round", gt`Rounded`],
            ]}
          />
        }
      />
      <SettingsRow
        {...motionSetting}
        resetAction={
          motion !== "theme" ? (
            <SettingResetButton
              ariaLabel={gt`Reset ${{ label: motionSetting.title }}`}
              onClick={() => setMotion("theme")}
            />
          ) : null
        }
        control={
          <Choice
            label={motionSetting.title}
            value={motion}
            onChange={(v) => setMotion(v)}
            options={[
              ["theme", gt`Follow theme`],
              ["subtle", gt`Subtle`],
              ["spring", gt`Spring`],
              ["none", gt`Off`],
            ]}
          />
        }
      />
      <SettingsRow
        {...searchableSetting("vibeboss-hud-avatar")}
        description={gt`Drag on the image to choose the part the strip shows.`}
        resetAction={
          storedCrop !== null || shape !== "square" ? (
            <SettingResetButton
              ariaLabel={gt`Reset strip avatar to default`}
              onClick={() => {
                setStoredCrop(null);
                setShape("square");
              }}
            />
          ) : null
        }
        control={
          <div className="flex min-w-0 flex-wrap items-start gap-4">
            <AvatarPicker
              image={image}
              crop={crop}
              aspect={aspect}
              shape={shape}
              label={gt`Mascot image`}
              onAspect={(next) => setLoaded({ image, aspect: next })}
              onChange={setStoredCrop}
            />
            <div className="flex w-36 flex-col gap-3 @min-[32rem]/settings-row:w-40">
              <div
                className="flex items-center gap-3 rounded-md border border-border p-2"
                style={{ backgroundColor: stripBackground }}
              >
                <AvatarPreview image={image} crop={crop} aspect={aspect} shape={shape} size={22} />
                <AvatarPreview image={image} crop={crop} aspect={aspect} shape={shape} size={44} />
              </div>
              <Select
                value={shape}
                onValueChange={(value) => {
                  if (value === "square" || value === "circle") setShape(value);
                }}
              >
                <SelectTrigger size="sm" aria-label={gt`Avatar shape`}>
                  <SelectValue>{(value: HudAvatarShape) => shapeLabels[value]}</SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  <SelectItem value="square">{shapeLabels.square}</SelectItem>
                  <SelectItem value="circle">{shapeLabels.circle}</SelectItem>
                </SelectPopup>
              </Select>
              <input
                aria-label={gt`Avatar size`}
                className="settings-slider min-w-0"
                disabled={bounds.min === bounds.max}
                max={bounds.max}
                min={bounds.min}
                step="any"
                onChange={(event) =>
                  setStoredCrop(
                    clampHudAvatarCrop(
                      { ...crop, size: Number(event.currentTarget.value) },
                      aspect,
                    ),
                  )
                }
                type="range"
                value={crop.size}
              />
            </div>
          </div>
        }
      />
    </SettingsSection>
  );
}
