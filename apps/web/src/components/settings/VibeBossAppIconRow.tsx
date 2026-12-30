import type { VibeBossAppIcon, VibeBossAppIconCrop } from "@t3tools/contracts/vibebossAppIcon";
import { useGT } from "gt-react";
import { CropIcon, UploadIcon } from "lucide-react";
import {
  type ChangeEvent,
  type CSSProperties,
  type PointerEvent,
  useEffect,
  useRef,
  useState,
} from "react";

import macIconUrl from "../../../../../assets/prod/black-macos-1024.png";
import windowsIconUrl from "../../../../../assets/prod/black-windows.ico";
import { readFileAsDataUrl } from "../../lib/imageCompression";
import {
  clampHudAvatarCrop,
  HUD_AVATAR_CROP_MIN_SIZE,
  SPLASH_IMAGE_MAX_BYTES,
  UPLOADED_HUD_AVATAR_CROP,
} from "../../vibebossAppearance";
import {
  APP_ICON_RADIUS,
  APP_ICON_SIZE,
  type AppIconPlatform,
  type AppIconSource,
  appIconPlatform,
  loadAppIconSource,
  renderAppIcon,
} from "../../vibebossAppIcon";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { SettingResetButton, SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

const PICKER_MAX_WIDTH = 260;
const PICKER_MAX_HEIGHT = 240;
const CHECKERBOARD =
  "repeating-conic-gradient(color-mix(in srgb, var(--muted-foreground) 14%, transparent) 0 25%, transparent 0 50%) 0 / 16px 16px";
const OUTSIDE_SHADE = "0 0 0 999px rgb(0 0 0 / 50%)";
const PREVIEW_SIZES = [96, 48, 24];
const PREVIEW_RENDER_SIZE = 256;

interface Draft {
  readonly source: AppIconSource;
  readonly crop: VibeBossAppIconCrop;
}

function scrollIntoViewOnMount(element: HTMLElement | null) {
  element?.scrollIntoView({ block: "nearest", behavior: "smooth" });
}

function CropPicker({
  draft: { source, crop },
  disabled,
  onChange,
}: {
  draft: Draft;
  disabled: boolean;
  onChange: (crop: VibeBossAppIconCrop) => void;
}) {
  const gt = useGT();
  const grab = useRef<{ x: number; y: number; crop: VibeBossAppIconCrop } | null>(null);
  const width = Math.min(PICKER_MAX_WIDTH, PICKER_MAX_HEIGHT / source.aspect);
  const heightShare = crop.size / source.aspect;
  const release = () => {
    grab.current = null;
  };
  const move = (event: PointerEvent<HTMLDivElement>) => {
    const start = grab.current;
    if (!start || disabled) return;
    onChange(
      clampHudAvatarCrop(
        {
          size: start.crop.size,
          centerX: start.crop.centerX + (event.clientX - start.x) / event.currentTarget.clientWidth,
          centerY:
            start.crop.centerY + (event.clientY - start.y) / event.currentTarget.clientHeight,
        },
        source.aspect,
      ),
    );
  };
  return (
    <div
      aria-label={gt`Drag to choose the part the icon shows`}
      className="relative max-w-full shrink-0 cursor-grab touch-none overflow-hidden rounded-lg border select-none active:cursor-grabbing @min-[32rem]/settings-row:self-start"
      role="img"
      style={{ width, aspectRatio: 1 / source.aspect, background: CHECKERBOARD }}
      onPointerDown={(event) => {
        if (disabled) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        grab.current = { x: event.clientX, y: event.clientY, crop };
      }}
      onPointerMove={move}
      onPointerUp={release}
      onPointerCancel={release}
    >
      <img
        alt=""
        className="pointer-events-none block size-full"
        draggable={false}
        src={source.still}
      />
      <span
        className="pointer-events-none absolute border-2 border-white outline outline-black/35"
        style={{
          boxShadow: OUTSIDE_SHADE,
          width: `${crop.size * 100}%`,
          height: `${heightShare * 100}%`,
          left: `${(crop.centerX - crop.size / 2) * 100}%`,
          top: `${(crop.centerY - heightShare / 2) * 100}%`,
          borderRadius: source.transparent ? 0 : `${APP_ICON_RADIUS * 100}%`,
        }}
      />
    </div>
  );
}

function CropEditor({
  draft,
  platform,
  applying,
  onChange,
  onCancel,
  onApply,
}: {
  draft: Draft;
  platform: AppIconPlatform;
  applying: boolean;
  onChange: (crop: VibeBossAppIconCrop) => void;
  onCancel: () => void;
  onApply: () => void;
}) {
  const gt = useGT();
  const { source, crop } = draft;
  const preview = renderAppIcon(source, crop, platform, PREVIEW_RENDER_SIZE);
  const minSize = HUD_AVATAR_CROP_MIN_SIZE * 100;
  const maxSize = Math.round(Math.min(1, source.aspect) * 100);
  const size = Math.round(crop.size * 100);
  const ratio = maxSize > minSize ? (size - minSize) / (maxSize - minSize) : 1;
  const sliderStyle = {
    "--settings-slider-progress": `${ratio * 100}%`,
    "--settings-slider-fill-offset": `${0.5 - ratio}rem`,
  } as CSSProperties;

  return (
    <div
      ref={scrollIntoViewOnMount}
      className="mt-3.5 flex scroll-mb-4 flex-col items-center gap-4.5 border-t pt-4 pb-2 @min-[32rem]/settings-row:flex-row @min-[32rem]/settings-row:items-stretch @min-[32rem]/settings-row:gap-7"
    >
      <CropPicker draft={draft} disabled={applying} onChange={onChange} />
      <div className="flex w-full min-w-0 flex-col gap-4.5 @min-[32rem]/settings-row:w-auto @min-[32rem]/settings-row:flex-1">
        <div className="flex items-end justify-center gap-5 @min-[32rem]/settings-row:justify-start">
          {PREVIEW_SIZES.map((edge, index) => (
            <img
              key={edge}
              alt={index === 0 ? gt`Icon preview` : ""}
              height={edge}
              src={preview}
              width={edge}
            />
          ))}
        </div>
        <label className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-3 text-sm @min-[32rem]/settings-row:grid-cols-[auto_minmax(0,220px)] @min-[32rem]/settings-row:justify-start">
          {gt`Selection size`}
          <input
            className="settings-slider min-w-0"
            disabled={applying}
            max={maxSize}
            min={minSize}
            onChange={(event) =>
              onChange(
                clampHudAvatarCrop(
                  { ...crop, size: Number(event.currentTarget.value) / 100 },
                  source.aspect,
                ),
              )
            }
            style={sliderStyle}
            type="range"
            value={size}
          />
        </label>
        <div className="mt-auto flex justify-end gap-2">
          <Button size="sm" variant="outline" disabled={applying} onClick={onCancel}>
            {gt`Cancel`}
          </Button>
          <Button size="sm" disabled={applying} onClick={onApply}>
            {applying ? <Spinner aria-hidden /> : null}
            {applying ? gt`Changing` : gt`Change icon`}
          </Button>
        </div>
      </div>
    </div>
  );
}

/** Only for the macOS and Windows apps; the caller checks `canChangeAppIcon`. */
export function VibeBossAppIconRow() {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [platform] = useState<AppIconPlatform>(() => appIconPlatform() ?? "darwin");
  // `undefined` until the desktop app answers, so the built-in icon never flashes over the user's.
  const [saved, setSaved] = useState<VibeBossAppIcon | null | undefined>(undefined);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the icon the desktop shell keeps on disk
  useEffect(() => {
    let cancelled = false;
    const show = (icon: VibeBossAppIcon | null) => {
      if (!cancelled) setSaved((current) => (current === undefined ? icon : current));
    };
    void (window.desktopBridge?.getVibeBossAppIcon?.() ?? Promise.resolve(null)).then(show, () =>
      show(null),
    );
    return () => {
      cancelled = true;
    };
  }, []);

  const rejectFile = () => {
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title: gt`Can't use this file`,
        description: gt`Choose an image under 2 MB.`,
      }),
    );
  };

  const edit = (url: Promise<string>, crop: VibeBossAppIconCrop) =>
    url
      .then(loadAppIconSource)
      .then(
        (source) => setDraft({ source, crop: clampHudAvatarCrop(crop, source.aspect) }),
        rejectFile,
      );

  const handleFile = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = "";
    if (!file) return;
    if (!file.type.startsWith("image/") || file.size > SPLASH_IMAGE_MAX_BYTES) {
      rejectFile();
      return;
    }
    void edit(readFileAsDataUrl(file), UPLOADED_HUD_AVATAR_CROP);
  };

  const save = async (icon: VibeBossAppIcon | null, failure: string) => {
    setSaving(true);
    const changed = await window.desktopBridge?.setVibeBossAppIcon?.(icon).then(
      () => true,
      () => false,
    );
    setSaving(false);
    if (!changed) {
      toastManager.add(stackedThreadToast({ type: "error", title: failure }));
      return;
    }
    setSaved(icon);
    setDraft(null);
  };

  const builtInIcon = platform === "darwin" ? macIconUrl : windowsIconUrl;
  const customized = saved && !draft ? saved : null;

  return (
    <SettingsRow
      {...searchableSetting("vibeboss-app-icon")}
      description={
        platform === "darwin"
          ? gt`Shown in Applications and the Dock.`
          : gt`Shown on windows, in the tray and on desktop shortcuts.`
      }
      resetAction={
        customized ? (
          <SettingResetButton
            ariaLabel={gt`Reset app icon to default`}
            disabled={saving}
            onClick={() => void save(null, gt`Could not restore the icon`)}
          />
        ) : null
      }
      control={
        <div className="flex items-center gap-3">
          <span className="size-12 shrink-0">
            {saved === undefined ? null : (
              <img
                alt={gt`Current app icon`}
                className="size-full object-contain"
                src={saved?.icon ?? builtInIcon}
              />
            )}
          </span>
          <input
            ref={fileInputRef}
            accept="image/*"
            className="sr-only"
            onChange={handleFile}
            type="file"
          />
          {customized ? (
            <Button
              size="sm"
              variant="outline"
              disabled={saving}
              onClick={() => void edit(Promise.resolve(customized.source), customized.crop)}
            >
              <CropIcon />
              {gt`Adjust`}
            </Button>
          ) : null}
          <Button
            size="sm"
            variant="outline"
            disabled={saving}
            onClick={() => fileInputRef.current?.click()}
          >
            <UploadIcon />
            {gt`Upload`}
          </Button>
        </div>
      }
    >
      {draft ? (
        <CropEditor
          draft={draft}
          platform={platform}
          applying={saving}
          onChange={(crop) => setDraft({ ...draft, crop })}
          onCancel={() => setDraft(null)}
          onApply={() =>
            void save(
              {
                icon: renderAppIcon(draft.source, draft.crop, platform, APP_ICON_SIZE),
                source: draft.source.url,
                crop: draft.crop,
              },
              gt`Could not change the icon`,
            )
          }
        />
      ) : null}
    </SettingsRow>
  );
}
