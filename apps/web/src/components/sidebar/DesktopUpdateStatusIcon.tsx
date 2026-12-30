import { RefreshIcon } from "~/components/ui/refresh-icon";
import { CheckIcon, CircleArrowUpIcon, DownloadIcon, RotateCwIcon } from "lucide-react";
import type { AnimationEventHandler } from "react";
import { DownloadIcon as RailDownloadIcon } from "../animate-ui/icons/download";
import { RefreshCwIcon } from "../animate-ui/icons/refresh-cw";
import { RotateCwIcon as RailRotateIcon } from "../animate-ui/icons/rotate-cw";

const DOWNLOAD_PROGRESS_RADIUS = 14;
const DOWNLOAD_PROGRESS_CIRCUMFERENCE = 2 * Math.PI * DOWNLOAD_PROGRESS_RADIUS;

export type DesktopUpdateStatusIconState =
  | "idle"
  | "checking"
  | "available"
  | "downloading"
  | "downloaded"
  | "everything";

function normalizeDesktopUpdateDownloadPercent(percent: number | null): number {
  if (percent === null || !Number.isFinite(percent)) return 0;
  return Math.min(100, Math.max(0, percent));
}

export function shouldShowDesktopUpdateCheckIcon({
  isAnimationLatched,
  isChecking,
  prefersReducedMotion,
}: {
  readonly isAnimationLatched: boolean;
  readonly isChecking: boolean;
  readonly prefersReducedMotion: boolean;
}): boolean {
  return isChecking || (isAnimationLatched && !prefersReducedMotion);
}

export function shouldContinueDesktopUpdateCheckAnimation({
  isChecking,
  prefersReducedMotion,
}: {
  readonly isChecking: boolean;
  readonly prefersReducedMotion: boolean;
}): boolean {
  return isChecking && !prefersReducedMotion;
}

function DesktopUpdateAvailableIcon({ rail }: { rail: boolean }) {
  if (rail) {
    return (
      <span className="relative grid size-8 place-items-center">
        <RailDownloadIcon size={18} />
        <span
          aria-hidden
          className="absolute top-1.5 right-1.5 size-1.5 rounded-full bg-current ring-2 ring-accent"
        />
      </span>
    );
  }
  return (
    <span className="relative grid size-4 place-items-center">
      <DownloadIcon className="size-4" />
      <span
        aria-hidden="true"
        className="absolute -top-0.5 -right-0.5 size-1.5 rounded-full bg-current ring-2 ring-sidebar-control-surface"
      />
    </span>
  );
}

function DesktopUpdateDownloadingIcon({
  percent,
  rail,
}: {
  readonly percent: number | null;
  rail: boolean;
}) {
  const normalizedPercent = normalizeDesktopUpdateDownloadPercent(percent);
  const progressOffset = DOWNLOAD_PROGRESS_CIRCUMFERENCE * (1 - normalizedPercent / 100);

  return (
    <span className="relative grid size-8 place-items-center">
      <svg
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 size-full -rotate-90"
        viewBox="0 0 32 32"
      >
        <circle
          cx="16"
          cy="16"
          r={DOWNLOAD_PROGRESS_RADIUS}
          fill="none"
          className="stroke-current/22"
          strokeWidth="1.5"
        />
        <circle
          cx="16"
          cy="16"
          r={DOWNLOAD_PROGRESS_RADIUS}
          fill="none"
          stroke="currentColor"
          strokeDasharray={DOWNLOAD_PROGRESS_CIRCUMFERENCE}
          strokeDashoffset={progressOffset}
          strokeLinecap="round"
          strokeWidth="1.5"
          className="transition-[stroke-dashoffset] duration-300 ease-out motion-reduce:transition-none"
        />
      </svg>
      {rail ? <RailDownloadIcon size={16} /> : <DownloadIcon className="size-4" />}
    </span>
  );
}

function DesktopUpdateDownloadedIcon({ rail }: { rail: boolean }) {
  if (rail) {
    return (
      <span className="relative grid size-8 place-items-center">
        <RailRotateIcon size={18} />
        <span className="absolute right-0.75 bottom-0.75 grid size-2.75 place-items-center rounded-full bg-foreground text-background">
          <CheckIcon className="size-2" strokeWidth={3} />
        </span>
      </span>
    );
  }
  return (
    <span className="relative grid size-4 place-items-center">
      {/* Start the arc (lucide's first path) 15 units in, past the stretch that runs under the
          badge, so it ends in its own round cap about 2px from the badge. Covering it with a
          ring instead left its tip peeking out and painted the ring over the button surface. */}
      <RotateCwIcon className="size-4 [&>path:first-child]:[stroke-dasharray:100] [&>path:first-child]:[stroke-dashoffset:-15]" />
      <span className="absolute -right-1 -bottom-1 grid size-2.5 place-items-center rounded-full bg-foreground text-background">
        <CheckIcon className="size-2" strokeWidth={3} />
      </span>
    </span>
  );
}

export function DesktopUpdateStatusIcon({
  rail = false,
  downloadPercent,
  isCheckAnimating,
  onCheckAnimationIteration,
  status,
}: {
  readonly rail?: boolean;
  readonly downloadPercent?: number | null;
  readonly isCheckAnimating?: boolean;
  readonly onCheckAnimationIteration?: AnimationEventHandler<SVGSVGElement>;
  readonly status: DesktopUpdateStatusIconState;
}) {
  if (status === "available") return <DesktopUpdateAvailableIcon rail={rail} />;
  if (status === "downloading") {
    return <DesktopUpdateDownloadingIcon percent={downloadPercent ?? null} rail={rail} />;
  }
  if (status === "downloaded") return <DesktopUpdateDownloadedIcon rail={rail} />;
  if (status === "everything") return <CircleArrowUpIcon className="size-4" />;
  if (rail) return <RefreshCwIcon size={18} />;

  return (
    <RefreshIcon
      className="size-4"
      refreshing={status === "checking" && isCheckAnimating === true}
      onAnimationIteration={onCheckAnimationIteration}
    />
  );
}
