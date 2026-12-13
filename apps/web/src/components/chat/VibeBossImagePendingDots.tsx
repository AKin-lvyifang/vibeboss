import { useShouldReduceMotion } from "@animate-ui/react/utils/motion";
import { toServerClock } from "@t3tools/client-runtime/clock";
import type { EnvironmentId } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { useEffect, useRef, useSyncExternalStore } from "react";

import { useRenderedAppearance } from "../../hooks/useTheme";
import { observeResize } from "../../lib/observeResize";
import { useSurfaceVisible } from "../../lib/vibebossSurfaceVisibility";
import { formatElapsed } from "../../vibebossImageGenerators";

type Rgb = readonly [number, number, number];
type Draw = (now: number, frames?: Map<string, HTMLCanvasElement>) => void;

const FRAME_MS = 1000 / 24;
const DEMO_SPACING = 7.5;
const EDGE_FADE_PX = 10;
const PALETTES: Record<
  "light" | "dark",
  { readonly colors: readonly Rgb[]; readonly alpha: number }
> = {
  light: {
    colors: [
      [226, 64, 84],
      [24, 160, 92],
      [66, 92, 240],
    ],
    alpha: 0.8,
  },
  dark: {
    colors: [
      [255, 92, 108],
      [84, 224, 128],
      [104, 128, 255],
    ],
    alpha: 0.95,
  },
};

// Every pending card draws from one capped frame loop, so several cards cost one rAF chain.
const drawers = new Set<Draw>();
let frameHandle: number | null = null;
let lastFrameAt = 0;

function runFrame(now: number) {
  frameHandle = requestAnimationFrame(runFrame);
  if (now - lastFrameAt < FRAME_MS) return;
  lastFrameAt = now;
  const frames = drawers.size > 1 ? new Map<string, HTMLCanvasElement>() : undefined;
  for (const draw of drawers) draw(now, frames);
}

function startDrawing(draw: Draw): () => void {
  drawers.add(draw);
  frameHandle ??= requestAnimationFrame(runFrame);
  return () => {
    drawers.delete(draw);
    if (drawers.size === 0 && frameHandle !== null) {
      cancelAnimationFrame(frameHandle);
      frameHandle = null;
    }
  };
}

// One shared 100 ms clock for the elapsed labels; it stops when no label listens.
const tickListeners = new Set<() => void>();
let tickTimer: ReturnType<typeof setInterval> | undefined;
let tickNow = Date.now();
let idleReadPending = false;

const tickStore = {
  subscribe(listener: () => void) {
    if (tickListeners.size === 0) {
      tickNow = Date.now();
      tickTimer = setInterval(() => {
        tickNow = Date.now();
        for (const notify of tickListeners) notify();
      }, 100);
    }
    tickListeners.add(listener);
    return () => {
      tickListeners.delete(listener);
      if (tickListeners.size === 0) clearInterval(tickTimer);
    };
  },
  // Unsubscribed reads stay stable within one render pass, as useSyncExternalStore requires.
  getSnapshot: () => {
    if (tickListeners.size === 0 && !idleReadPending) {
      tickNow = Date.now();
      idleReadPending = true;
      queueMicrotask(() => {
        idleReadPending = false;
      });
    }
    return tickNow;
  },
};
const idleSubscribe = () => () => {};

function smoothstep(edge0: number, edge1: number, x: number) {
  const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/** Size, palette and label clearance are fixed until a card is resized. */
function createDotField(
  width: number,
  height: number,
  appearance: "light" | "dark",
  labelClear: boolean,
) {
  const { colors, alpha } = PALETTES[appearance];
  const groups = colors.map((color) => ({
    fill: `rgb(${color.join(",")})`,
    dots: [] as Array<{ x: number; y: number; a: number; b: number; c: number; gain: number }>,
  }));
  const spacing = Math.min(DEMO_SPACING, Math.max(4.5, width / 55));
  const scale = spacing / DEMO_SPACING;
  const rowStep = spacing * 0.866;
  for (let r = 0; r * rowStep < height; r++) {
    const y = r * rowStep;
    for (let col = 0; col * spacing < width; col++) {
      const x = col * spacing + (r % 2 ? spacing / 2 : 0);
      const u = x / width;
      const v = y / height;
      const edge = Math.min(1, Math.min(u, 1 - u, v, 1 - v) * 9);
      let gain =
        (0.35 + 0.65 * edge) * smoothstep(0, EDGE_FADE_PX, Math.min(x, width - x, y, height - y));
      if (labelClear)
        gain *= smoothstep(0.55, 1, Math.hypot((x - width + 30) / 46, (y - height + 15) / 24));
      if (gain < 0.04) continue;
      groups[(col + 2 * r) % groups.length]!.dots.push({
        x,
        y,
        a: u * 5.2 + v * 3.1,
        b: v * 4.3 - u * 1.7,
        c: (u * 1.3 + v) * 9,
        gain,
      });
    }
  }
  return (context: CanvasRenderingContext2D, seconds: number) => {
    context.clearRect(0, 0, width, height);
    for (const { fill, dots } of groups) {
      context.fillStyle = fill;
      for (const dot of dots) {
        const field =
          0.5 +
          0.375 * Math.sin(dot.a - seconds * 0.9) * Math.cos(dot.b + seconds * 0.55) +
          0.125 * Math.sin(dot.c - seconds * 1.6);
        const f = Math.pow(field, 1.7) * dot.gain;
        if (f < 0.04) continue;
        context.globalAlpha = alpha * f;
        context.beginPath();
        context.arc(dot.x, dot.y, (0.9 + 1.7 * f) * scale, 0, Math.PI * 2);
        context.fill();
      }
    }
    context.globalAlpha = 1;
  };
}

/** The pending `generate_image` preview: a drifting RGB dot field and the time since the call began. */
export function ImagePendingDots({
  environmentId,
  startedAtMs,
  still = false,
}: {
  readonly environmentId: EnvironmentId;
  readonly startedAtMs: number | undefined;
  /** Hold the current frame, e.g. once the result is in and only the image is loading. */
  readonly still?: boolean;
}) {
  const gt = useGT();
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const visible = useSurfaceVisible(containerRef);
  const reduce = useShouldReduceMotion() ?? false;
  const appearance = useRenderedAppearance();
  const showLabel = startedAtMs !== undefined;
  const playing = visible && !reduce && !still;

  const now = useSyncExternalStore(
    showLabel && visible ? tickStore.subscribe : idleSubscribe,
    tickStore.getSnapshot,
  );
  const elapsedMs =
    startedAtMs === undefined
      ? undefined
      : Math.max(0, toServerClock(environmentId, now) - startedAtMs);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- owns the canvas: sizes it to the card and runs the shared frame loop only while it is visible.
  useEffect(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    const context = canvas?.getContext("2d");
    if (!visible || !canvas || !container || !context) return;
    let key = "";
    let paint: ReturnType<typeof createDotField> | undefined;
    const draw: Draw = (time, frames) => {
      if (!paint) return;
      // Same-size cards have the same phase, so sibling canvases can reuse this frame's pixels.
      const source = frames?.get(key);
      if (source) {
        context.save();
        context.resetTransform();
        context.globalCompositeOperation = "copy";
        context.drawImage(source, 0, 0);
        context.restore();
      } else {
        paint(context, reduce ? 0 : time / 1000);
        frames?.set(key, canvas);
      }
    };
    const resize = () => {
      const rect = container.getBoundingClientRect();
      const dpr = Math.max(
        1,
        Math.min(container.ownerDocument.defaultView?.devicePixelRatio || 1, 2),
      );
      const { width, height } = rect;
      const next = `${width}:${height}:${dpr}:${appearance}:${showLabel}`;
      if (next === key) return;
      key = next;
      paint =
        width > 0 && height > 0 ? createDotField(width, height, appearance, showLabel) : undefined;
      canvas.width = Math.max(1, Math.round(width * dpr));
      canvas.height = Math.max(1, Math.round(height * dpr));
      context.setTransform(dpr, 0, 0, dpr, 0, 0);
      draw(performance.now());
    };
    resize();
    const stopObserving = observeResize(container, resize);
    const stopDrawing = playing ? startDrawing(draw) : undefined;
    return () => {
      stopObserving();
      stopDrawing?.();
    };
  }, [visible, playing, reduce, appearance, showLabel]);

  return (
    <div
      ref={containerRef}
      className="relative aspect-video w-full overflow-hidden rounded-lg bg-accent"
    >
      <canvas ref={canvasRef} aria-hidden className="absolute inset-0 size-full" />
      {elapsedMs !== undefined ? (
        <span
          aria-hidden
          className="absolute right-2.5 bottom-2 text-xs font-medium tabular-nums text-muted-foreground"
        >
          {gt`${{ seconds: formatElapsed(elapsedMs) }} s`}
        </span>
      ) : null}
    </div>
  );
}
