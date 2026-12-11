// @effect-diagnostics globalTimers:off globalDate:off - Render clocks for a React canvas, outside an Effect runtime.
import { useShouldReduceMotion } from "@animate-ui/react/utils/motion";
import { usePageVisible } from "@animate-ui/react/utils/use-page-visible";
import { toServerClock } from "@t3tools/client-runtime/clock";
import type { EnvironmentId } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { useInView } from "motion/react";
import { useEffect, useRef, useSyncExternalStore } from "react";

import { useRenderedAppearance } from "../../hooks/useTheme";
import { observeResize } from "../../lib/observeResize";
import { formatElapsed } from "../../vibebossImageGenerators";

type Rgb = readonly [number, number, number];
type Draw = (now: number) => void;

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
  for (const draw of drawers) draw(now);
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

/** The approved demo's dot field, scaled to the card and faded at the edges and under the label. */
function paint(
  context: CanvasRenderingContext2D,
  width: number,
  height: number,
  seconds: number,
  appearance: "light" | "dark",
  labelClear: boolean,
) {
  context.clearRect(0, 0, width, height);
  const { colors, alpha } = PALETTES[appearance];
  const spacing = Math.min(DEMO_SPACING, Math.max(4.5, width / 55));
  const scale = spacing / DEMO_SPACING;
  const rowStep = spacing * 0.866;
  const rows = Math.ceil(height / rowStep) + 1;
  const cols = Math.ceil(width / spacing) + 1;
  const labelX = width - 30;
  const labelY = height - 15;
  for (let r = 0; r < rows; r++) {
    const y = r * rowStep;
    for (let c = 0; c < cols; c++) {
      const x = c * spacing + (r % 2 ? spacing / 2 : 0);
      const u = x / width;
      const v = y / height;
      let f =
        0.5 +
        0.5 *
          Math.sin(u * 5.2 + v * 3.1 - seconds * 0.9) *
          Math.cos(v * 4.3 - u * 1.7 + seconds * 0.55);
      f = f * 0.75 + 0.25 * (0.5 + 0.5 * Math.sin((u * 1.3 + v) * 9 - seconds * 1.6));
      const edge = Math.min(1, Math.min(u, 1 - u, v, 1 - v) * 9);
      f = Math.pow(f, 1.7) * (0.35 + 0.65 * edge);
      f *= smoothstep(0, EDGE_FADE_PX, Math.min(x, width - x, y, height - y));
      if (labelClear) {
        const dx = (x - labelX) / 46;
        const dy = (y - labelY) / 24;
        f *= smoothstep(0.55, 1, Math.sqrt(dx * dx + dy * dy));
      }
      if (f < 0.04) continue;
      const [red, green, blue] = colors[(c + r * 2) % 3]!;
      context.fillStyle = `rgba(${red},${green},${blue},${alpha * f})`;
      context.beginPath();
      context.arc(x, y, (0.9 + 1.7 * f) * scale, 0, Math.PI * 2);
      context.fill();
    }
  }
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
  const inView = useInView(containerRef);
  const pageVisible = usePageVisible();
  const reduce = useShouldReduceMotion() ?? false;
  const appearance = useRenderedAppearance();
  const showLabel = startedAtMs !== undefined;
  const playing = inView && pageVisible && !reduce && !still;

  const now = useSyncExternalStore(
    showLabel && inView && pageVisible ? tickStore.subscribe : idleSubscribe,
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
    if (!canvas || !container || !context) return;
    let width = 0;
    let height = 0;
    const draw: Draw = (time) =>
      paint(context, width, height, reduce ? 0 : time / 1000, appearance, showLabel);
    const resize = () => {
      const rect = container.getBoundingClientRect();
      const dpr = Math.max(1, Math.min(window.devicePixelRatio || 1, 2));
      width = rect.width;
      height = rect.height;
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
  }, [playing, reduce, appearance, showLabel]);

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
