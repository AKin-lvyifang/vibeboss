/* oxlint-disable shadcn/no-unknown-classes -- Classes are scoped in VibeBossOnboardingActions.css, which mirrors the approved demo's action pages. */
import { useAtomValue } from "@effect/atom-react";
import type { VibeBossTodayLogin } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { CalendarDaysIcon, FileTextIcon, ListChecksIcon } from "lucide-react";
import { useEffect, useEffectEvent, useState } from "react";

import { environmentServerConfigsAtom } from "../../state/server";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { vibeBossEnvironment } from "../../state/vibeboss";
import { Success, TaskSheet, type ActionPageProps } from "./VibeBossOnboardingActions";
import { ONBOARDING_AGENTS } from "./VibeBossOnboardingAgents";
import { useEnsureAcpPresetInstance } from "./useVibeBossAcpPresetInstance";
import { TodayLoginDialog } from "./TodayLoginDialog";

const POLL_MS = 3000;
const POLL_FOR_MS = 120_000;
const doubao = ONBOARDING_AGENTS.find((agent) => agent.key === "doubao")!;
const DoubaoIcon = doubao.Icon;

// The calendar answer only says whether access is on, so a one-day window is enough to ask.
const todayWindow = () => {
  const from = new Date();
  from.setHours(0, 0, 0, 0);
  return { from: from.toISOString(), to: new Date(from.getTime() + 86_400_000).toISOString() };
};

/**
 * Chapter 6: Doubao Work reads Lark as the user (installed, then signed in by QR code, as on the
 * Today page), and the Mac's calendar shows meetings once VibeBoss may read it.
 */
export function TodayPage(props: ActionPageProps) {
  const gt = useGT();
  const { environmentId } = props;
  const canLogin = useAtomValue(vibeBossEnvironment.startTodayLogin.permissionAtom(environmentId));
  const canOpenPrivacy = useAtomValue(
    vibeBossEnvironment.openTodayPrivacy.permissionAtom(environmentId),
  );
  const loginQuery = useEnvironmentQuery(
    canLogin ? vibeBossEnvironment.todayLoginStatus({ environmentId, input: {} }) : null,
  );
  // Today's state says whether Doubao Work is on this computer; the sign-in status cannot.
  const today = useEnvironmentQuery(
    canLogin ? vibeBossEnvironment.today({ environmentId, input: {} }) : null,
  );
  const ensurePreset = useEnsureAcpPresetInstance(environmentId);
  const isMac =
    useAtomValue(environmentServerConfigsAtom).get(environmentId)?.environment.platform.os ===
    "darwin";
  const [starting, setStarting] = useState(false);
  const [range] = useState(todayWindow);
  const meetingsQuery = useEnvironmentQuery(
    isMac && canOpenPrivacy
      ? vibeBossEnvironment.todayMeetings({ environmentId, input: range })
      : null,
  );
  const startLogin = useAtomCommand(vibeBossEnvironment.startTodayLogin);
  const openPrivacy = useAtomCommand(vibeBossEnvironment.openTodayPrivacy);
  const [login, setLogin] = useState<VibeBossTodayLogin | null>(null);
  const [openedAt, setOpenedAt] = useState<number | null>(null);
  const recheck = useEffectEvent(() => meetingsQuery.refresh());

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the switch flips in System Settings, outside the app; check again for a while after opening it
  useEffect(() => {
    if (openedAt === null) return;
    const timer = setInterval(() => {
      if (Date.now() - openedAt > POLL_FOR_MS) clearInterval(timer);
      recheck();
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [openedAt]);

  const status = loginQuery.data;
  const installed = today.data?.agent.installed === true && status?.phase !== "missing";
  const signedIn = status?.signedIn === true;
  const calendar = isMac ? (meetingsQuery.data?.status ?? null) : "unavailable";

  const startDoubaoLogin = async () => {
    if (!doubao.preset || !(await ensurePreset(doubao.preset))) return;
    const result = await startLogin({ environmentId, input: installed ? {} : { install: true } });
    if (result._tag === "Success") setLogin(result.value);
  };

  const openLogin = () => {
    setStarting(true);
    void startDoubaoLogin().then(
      () => setStarting(false),
      () => setStarting(false),
    );
  };

  const authorizeCalendar = async () => {
    await openPrivacy({ environmentId, input: { pane: "calendars" } });
    setOpenedAt(Date.now());
  };

  return (
    <TaskSheet
      chapter={6}
      heading={gt`Set up the Today page`}
      sub={gt`If you use Lark, adding Doubao Work lets it read messages as you. Schedules need access to your computer's calendar.`}
      onBack={props.onBack}
      cta={{ label: gt`Continue to the new project`, onClick: props.onDone }}
    >
      <div className="summary">
        <div className="row">
          <span className="brand" aria-hidden="true">
            <DoubaoIcon />
          </span>
          <div className="grow">
            <strong>
              <T>Doubao Work</T>
            </strong>
            <div className="benefits">
              <div>
                <ListChecksIcon aria-hidden="true" />
                <T>Daily work list: gathers Lark messages and to-dos.</T>
              </div>
              <div>
                <FileTextIcon aria-hidden="true" />
                <T>Daily insight report: needs access to read Lark.</T>
              </div>
            </div>
          </div>
          {signedIn ? (
            <Success>
              <T>Added</T>
            </Success>
          ) : canLogin && status != null && today.data !== null ? (
            <button type="button" className="btn pri" disabled={starting} onClick={openLogin}>
              {installed ? <T>Allow reading Lark</T> : <T>Add Doubao Work</T>}
            </button>
          ) : null}
        </div>
        <div className="row">
          <span className="mark">
            <CalendarDaysIcon aria-hidden="true" />
          </span>
          <div className="grow">
            <strong>{gt({ context: "calendar meetings" })`Schedule`}</strong>
            <p className="mut">
              {!isMac ? (
                <T>Schedules only support the Mac calendar for now.</T>
              ) : (
                <T>After you allow the Mac calendar, see your schedule on the Today page.</T>
              )}
            </p>
          </div>
          {calendar === "ok" ? (
            <Success>
              <T>Allowed</T>
            </Success>
          ) : isMac && (calendar === "denied" || calendar === "unavailable") && canOpenPrivacy ? (
            <button type="button" className="btn" onClick={() => void authorizeCalendar()}>
              <T>Allow Mac calendar</T>
            </button>
          ) : null}
        </div>
      </div>
      <p className="stepnote">
        <T>If you don't use Lark, skip this. VibeBoss works normally without it.</T>
      </p>
      {canLogin ? null : (
        <p className="stepnote">
          <T>This connection cannot change Today page settings on the computer.</T>
        </p>
      )}
      {login !== null ? (
        <TodayLoginDialog
          environmentId={environmentId}
          initial={login}
          onClose={() => {
            setLogin(null);
            today.refresh();
            loginQuery.refresh();
          }}
          onSignedIn={() => loginQuery.refresh()}
        />
      ) : null}
    </TaskSheet>
  );
}
