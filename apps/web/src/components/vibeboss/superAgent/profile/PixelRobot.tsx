import type { SuperAgentRobot } from "@t3tools/contracts/vibebossSuperAgent";
import { useLayoutEffect, useRef } from "react";

import { cn } from "~/lib/utils";
import { ACT, Bot, paint, ROBOT_KINDS, type RobotAction } from "./robot";

export interface RobotPlay {
  readonly action: RobotAction;
  /** A new id plays the action once more. */
  readonly id: number | string;
  /** Goes on until `play` changes, for a robot that shows what is going on. */
  readonly loop?: boolean;
}

/** Paints every pose once and then only switches which one is opaque. Returns what ends it. */
function playFrames(
  host: HTMLElement,
  base: HTMLCanvasElement,
  draw: ReturnType<typeof Bot>,
  action: RobotAction,
  loop: boolean,
  onEnd: () => void,
) {
  const [fps, steps] = ACT[action];
  const duration = 1000 / fps;
  const frames = steps.map((step, index) => {
    const canvas = host.ownerDocument.createElement("canvas");
    canvas.width = canvas.height = 40;
    canvas.style.cssText =
      "position:absolute;inset:0;width:100%;height:100%;image-rendering:inherit;opacity:0";
    paint(canvas, draw(step));
    host.append(canvas);
    if (loop) {
      const share = 1 / steps.length;
      canvas.animate(
        [
          { opacity: 1, offset: 0 },
          { opacity: 1, offset: share },
          { opacity: 0, offset: share },
          { opacity: 0, offset: 1 },
        ],
        { duration: steps.length * duration, delay: index * duration, iterations: Infinity },
      );
      return canvas;
    }
    const animation = canvas.animate([{ opacity: 1 }, { opacity: 1 }], {
      duration,
      delay: index * duration,
    });
    if (index === steps.length - 1) animation.onfinish = onEnd;
    return canvas;
  });
  base.style.opacity = "0";
  return () => {
    for (const frame of frames) frame.remove();
    base.style.opacity = "";
  };
}

/**
 * The Super Agent's robot, on the profile, in the sidebar and as its avatar. It stands still until
 * `play` changes, plays that action once (or over and over with `loop`), and stands still again. Without `size` it fills its
 * parent. The drawing is 40 by 40, so 20, 40, 80, 120 and 160 stay sharp.
 */
export function PixelRobot({
  robot,
  size,
  play,
  className,
}: {
  readonly robot: SuperAgentRobot;
  readonly size?: number;
  readonly play?: RobotPlay | undefined;
  readonly className?: string;
}) {
  const hostRef = useRef<HTMLSpanElement>(null);
  const baseRef = useRef<HTMLCanvasElement>(null);
  const playedRef = useRef<RobotPlay["id"] | null>(null);
  const action = play?.action;
  const playId = play?.id;
  const loop = play?.loop === true;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- paints canvases, which React cannot render, before the first frame shows them empty
  useLayoutEffect(() => {
    const host = hostRef.current;
    const base = baseRef.current;
    if (host === null || base === null) return;
    const draw = Bot(ROBOT_KINDS[robot]);
    paint(base, draw({}));
    if (action === undefined || playId === undefined || playedRef.current === playId) return;
    playedRef.current = playId;
    const page = host.ownerDocument;
    const view = page.defaultView ?? window;
    if (page.hidden || view.matchMedia("(prefers-reduced-motion: reduce)").matches) return;

    let playing = true;
    const stop = () => {
      if (!playing) return;
      playing = false;
      clear();
      page.removeEventListener("visibilitychange", stopWhenHidden);
      observer.disconnect();
    };
    const stopWhenHidden = () => {
      if (page.hidden) stop();
    };
    const observer = new view.IntersectionObserver((entries) => {
      if (entries.at(-1)?.isIntersecting === false) stop();
    });
    const clear = playFrames(host, base, draw, action, loop, stop);
    // The browser holds a loop itself while nobody can see it, and then goes on.
    if (!loop) {
      page.addEventListener("visibilitychange", stopWhenHidden);
      observer.observe(host);
    }
    return () => {
      if (playing) playedRef.current = null;
      stop();
    };
  }, [robot, action, playId, loop]);

  return (
    <span
      ref={hostRef}
      aria-hidden
      className={cn("relative block shrink-0", size === undefined && "size-full", className)}
      style={{
        ...(size === undefined ? {} : { width: size, height: size }),
        // Smaller than the drawing, nearest-neighbour scaling would drop whole rows of it.
        imageRendering: size !== undefined && size < 40 ? "auto" : "pixelated",
      }}
    >
      <canvas
        ref={baseRef}
        width={40}
        height={40}
        className="absolute inset-0 size-full"
        style={{ imageRendering: "inherit" }}
      />
    </span>
  );
}
