/* oxlint-disable shadcn/no-unknown-classes -- Classes are scoped in VibeBossOnboardingActions.css, which mirrors the approved demo's action pages. */
import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { T, useGT } from "gt-react";
import {
  ArrowRightIcon,
  BlocksIcon,
  BrainIcon,
  CalendarDaysIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CircleCheckIcon,
  CloudIcon,
  DownloadIcon,
  FolderOpenIcon,
  LoaderCircleIcon,
  UserRoundIcon,
} from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";

import { primaryServerConfigAtom } from "../../state/server";
import { GitHubPage } from "./VibeBossOnboardingGitHubPage";
import { InstallAgentsPage } from "./VibeBossOnboardingInstallPage";
import { MemoryPage } from "./VibeBossOnboardingMemoryPage";
import { ProjectPage } from "./VibeBossOnboardingProjectPage";
import { SkillsPage } from "./VibeBossOnboardingSkillsPage";
import { bindOnboardingEnvironment, useOnboardingStore } from "./VibeBossOnboardingStore";
import { TeamPage } from "./VibeBossOnboardingTeamPage";
import { TodayPage } from "./VibeBossOnboardingTodayPage";

export interface ActionPageProps {
  readonly environmentId: EnvironmentId;
  readonly onBack: () => void;
  readonly onDone: () => void;
  readonly onSkipInstall: () => void;
  readonly onLeaveForSettings: () => void;
}

/** The page a chapter's last panel opens: the real step the chapter just explained. */
export function OnboardingActionPage(
  props: Omit<ActionPageProps, "environmentId"> & { readonly chapter: number },
) {
  const storedEnvironmentId = useOnboardingStore((state) => state.environmentId);
  const primaryEnvironmentId =
    useAtomValue(primaryServerConfigAtom)?.environment.environmentId ?? null;
  const environmentId = storedEnvironmentId ?? primaryEnvironmentId;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- if the guide opened before server config arrived, pin the run once it connects
  useEffect(() => {
    if (storedEnvironmentId === null && primaryEnvironmentId !== null) {
      bindOnboardingEnvironment(primaryEnvironmentId);
    }
  }, [storedEnvironmentId, primaryEnvironmentId]);
  if (environmentId === null) {
    return (
      <TaskSheet chapter={props.chapter} heading="" onBack={props.onBack}>
        <p className="mut">
          <T>Connect to a computer first, then come back to this step.</T>
        </p>
      </TaskSheet>
    );
  }
  const page = { ...props, environmentId };
  switch (props.chapter) {
    case 1:
      return <InstallAgentsPage {...page} />;
    case 2:
      return <TeamPage {...page} />;
    case 3:
      return <GitHubPage {...page} />;
    case 4:
      return <SkillsPage {...page} />;
    case 5:
      return <MemoryPage {...page} />;
    case 6:
      return <TodayPage {...page} />;
    default:
      return <ProjectPage {...page} />;
  }
}

const CHAPTER_ICONS = [
  null,
  DownloadIcon,
  UserRoundIcon,
  CloudIcon,
  BlocksIcon,
  BrainIcon,
  CalendarDaysIcon,
  FolderOpenIcon,
];

export interface Busy {
  readonly working: string;
  readonly done: string | null;
}

/** The demo's action page: breadcrumb, heading, body, then Back and the actions on one line. */
export function TaskSheet(props: {
  readonly chapter: number;
  readonly heading: ReactNode;
  readonly sub?: ReactNode;
  readonly children?: ReactNode;
  readonly onBack: () => void;
  readonly backLabel?: ReactNode;
  readonly extra?: ReactNode;
  readonly cta?: {
    readonly label: ReactNode;
    readonly disabled?: boolean;
    readonly onClick: () => void;
  } | null;
  readonly busy?: Busy | null;
}) {
  const gt = useGT();
  const crumbs = [
    "",
    gt`Install agents`,
    gt`Team and rules`,
    gt`Connect GitHub`,
    gt`Skills`,
    gt`Memory and knowledge`,
    gt`Today and to-dos`,
    gt`New project`,
  ];
  const Icon = CHAPTER_ICONS[props.chapter] ?? null;
  const busy = props.busy ?? null;
  return (
    <div className={props.chapter < 7 ? "sheet actions" : "sheet"}>
      <div className={`task a${props.chapter}`} aria-busy={busy !== null}>
        <div className="taskhead">
          {Icon ? <Icon aria-hidden="true" /> : null}
          <T>Quick start</T>
          <ChevronRightIcon aria-hidden="true" />
          {crumbs[props.chapter]}
        </div>
        <div>
          <h2>{props.heading}</h2>
          {props.sub ? <p className="mut">{props.sub}</p> : null}
        </div>
        <div className="contents" inert={busy !== null}>
          {props.children}
        </div>
        {busy === null ? (
          <div className="taskfoot">
            <button type="button" className="textbtn" onClick={props.onBack}>
              <ChevronLeftIcon aria-hidden="true" />
              {props.backLabel ?? <T>Back to the comic</T>}
            </button>
            <div className="grow" />
            {props.extra}
            {props.cta ? (
              <button
                type="button"
                className="btn pri"
                disabled={props.cta.disabled === true}
                onClick={props.cta.onClick}
              >
                {props.cta.label}
                <ArrowRightIcon aria-hidden="true" />
              </button>
            ) : null}
          </div>
        ) : busy.done === null ? (
          <div className="busy" role="status">
            <span className="spin">
              <LoaderCircleIcon aria-hidden="true" />
            </span>
            {busy.working}
            <div className="bar">
              <i />
            </div>
          </div>
        ) : (
          <div className="busy" role="status">
            <CircleCheckIcon aria-hidden="true" />
            {busy.done}
          </div>
        )}
      </div>
    </div>
  );
}

const BUSY_MIN_MS = 790;
const DONE_SHOW_MS = 540;
const wait = (ms: number) => new Promise((resolve) => window.setTimeout(resolve, ms));

/**
 * The demo's working line: what is running, then its result for a moment, then the next page.
 * `work` returns the result line, or null when it failed and the page shows why instead.
 */
export function useBusy() {
  const [busy, setBusy] = useState<Busy | null>(null);
  const mounted = useRef(true);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a step can finish after the reader left the page; it must not move the comic then
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const run = async (
    working: string,
    work: () => Promise<string | null>,
    then: () => void,
    minimumMs = BUSY_MIN_MS,
  ): Promise<void> => {
    if (busy !== null) return;
    setBusy({ working, done: null });
    const [done] = await Promise.all([work().catch(() => null), wait(minimumMs)]);
    if (!mounted.current) return;
    if (done === null) {
      setBusy(null);
      return;
    }
    setBusy({ working, done });
    await wait(DONE_SHOW_MS);
    if (mounted.current) then();
  };
  return { busy, run };
}

/** The demo's green "done" mark at the end of a row. */
export function Success({ children }: { readonly children: ReactNode }) {
  return (
    <span className="success">
      <CircleCheckIcon aria-hidden="true" />
      {children}
    </span>
  );
}
