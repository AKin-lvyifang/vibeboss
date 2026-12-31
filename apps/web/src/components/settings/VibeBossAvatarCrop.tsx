import { useGT } from "gt-react";
import { MinusIcon, PlusIcon } from "lucide-react";
import { useRef, useState } from "react";
import {
  avatarCropBounds,
  clampHudAvatarCrop,
  type HudAvatarCrop,
  UPLOADED_HUD_AVATAR_CROP,
} from "../../vibebossAppearance";
import type { AppIconSource } from "../../vibebossAppIcon";
import { Button } from "../ui/button";
import { Dialog, DialogPopup, DialogTitle } from "../ui/dialog";
import css from "./VibeBossAccountProfile.module.css";

const arrows: Record<string, [number, number]> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};

export function VibeBossAvatarCrop({
  source,
  disabled,
  error,
  choose,
  close,
  save,
}: {
  source: AppIconSource;
  disabled: boolean;
  error: string;
  choose: () => void;
  close: () => void;
  save: (canvas: HTMLCanvasElement) => void;
}) {
  const gt = useGT();
  const canvas = useRef<HTMLCanvasElement>(null);
  const grab = useRef<{ x: number; y: number; crop: HudAvatarCrop } | null>(null);
  const { aspect, image } = source;
  const { max } = avatarCropBounds(aspect);
  const [crop, setCrop] = useState(() => clampHudAvatarCrop(UPLOADED_HUD_AVATAR_CROP, aspect));
  const zoom = Math.round((100 * max) / crop.size);
  const magnify = (percent: number) => {
    if (disabled) return;
    setCrop(
      clampHudAvatarCrop({ ...crop, size: (max * 100) / Math.max(100, percent) }, aspect, max / 3),
    );
  };
  const move = (start: HudAvatarCrop, dx: number, dy: number) => {
    setCrop(
      clampHudAvatarCrop(
        {
          size: start.size,
          centerX: start.centerX - dx * start.size,
          centerY: start.centerY - (dy * start.size) / aspect,
        },
        aspect,
        max / 3,
      ),
    );
  };
  // The dialog mounts its portal after the parent. Draw when the canvas attaches, including at 100%.
  const draw = (target: HTMLCanvasElement | null) => {
    canvas.current = target;
    const ctx = target?.getContext("2d");
    if (!ctx || !target) return;
    const side = crop.size * image.naturalWidth;
    ctx.clearRect(0, 0, target.width, target.height);
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(
      image,
      crop.centerX * image.naturalWidth - side / 2,
      crop.centerY * image.naturalHeight - side / 2,
      side,
      side,
      0,
      0,
      target.width,
      target.height,
    );
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !disabled) close();
      }}
    >
      <DialogPopup
        bottomStickOnMobile={false}
        className="max-w-107"
        initialFocus={canvas}
        showCloseButton={!disabled}
      >
        <header className="border-b px-5 py-3">
          <DialogTitle>{gt`Crop avatar`}</DialogTitle>
        </header>
        <div className="flex min-h-0 flex-col items-center gap-3 scrollbar-gutter-both overflow-y-auto overscroll-contain px-4 py-5">
          <div className={css.cropArea}>
            <canvas
              ref={draw}
              width={256}
              height={256}
              tabIndex={0}
              aria-label={gt`Drag the image or use the arrow keys to reposition it`}
              className="block size-full cursor-grab touch-none active:cursor-grabbing"
              onPointerDown={(e) => {
                if (disabled) return;
                e.currentTarget.setPointerCapture(e.pointerId);
                grab.current = { x: e.clientX, y: e.clientY, crop };
              }}
              onPointerMove={(e) => {
                const start = grab.current;
                if (!start || disabled || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
                const width = e.currentTarget.getBoundingClientRect().width;
                move(start.crop, (e.clientX - start.x) / width, (e.clientY - start.y) / width);
              }}
              onLostPointerCapture={() => {
                grab.current = null;
              }}
              onKeyDown={(e) => {
                if (disabled) return;
                const delta = arrows[e.key];
                if (delta) {
                  e.preventDefault();
                  move(crop, delta[0] * 0.02, delta[1] * 0.02);
                }
              }}
              onWheel={(e) => magnify(zoom - Math.sign(e.deltaY) * 5)}
            />
          </div>
          <div className={css.zoom}>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={gt`Zoom out`}
              disabled={disabled || zoom <= 100}
              onClick={() => magnify(zoom - 10)}
            >
              <MinusIcon />
            </Button>
            <input
              type="range"
              min={100}
              max={300}
              value={zoom}
              disabled={disabled}
              aria-label={gt`Zoom image`}
              className="min-w-0 flex-1 cursor-pointer accent-primary"
              onChange={(e) => magnify(Number(e.currentTarget.value))}
            />
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={gt`Zoom in`}
              disabled={disabled || zoom >= 300}
              onClick={() => magnify(zoom + 10)}
            >
              <PlusIcon />
            </Button>
            <output className="w-10 text-end text-xs text-muted-foreground tabular-nums">
              {zoom}%
            </output>
          </div>
          {error ? (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          ) : null}
        </div>
        <footer className="flex flex-wrap items-center justify-end gap-2 border-t px-4 py-3">
          <Button
            variant="link"
            className="me-auto"
            disabled={disabled}
            onClick={choose}
          >{gt`Choose again`}</Button>
          <Button variant="outline" disabled={disabled} onClick={close}>{gt`Cancel`}</Button>
          <Button
            disabled={disabled}
            onClick={() => {
              if (canvas.current) save(canvas.current);
            }}
          >{gt`Save`}</Button>
        </footer>
      </DialogPopup>
    </Dialog>
  );
}
