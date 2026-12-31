import { useAtomValue } from "@effect/atom-react";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  SuperAgentError,
  type SuperAgentProfile as Profile,
  type SuperAgentRobot,
  type SuperAgentState,
} from "@t3tools/contracts/vibebossSuperAgent";
import type { TaskCardRef } from "@t3tools/contracts/vibebossTaskCards";
import * as Schema from "effect/Schema";
import { useGT, useMessages } from "gt-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { toastManager } from "~/components/ui/toast";
import { type EnvironmentQueryView, useEnvironmentQuery } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";
import type { ProfileChange, ProfileHistory } from "./ProfileHistoryDialog";
import type { PassageSave } from "./ProfileJournal";
import { SuperAgentProfilePage } from "./SuperAgentProfilePage";
import { superAgentProfileState as atoms } from "./superAgentProfileState";

const isSuperAgentError = Schema.is(SuperAgentError);
const QUIET = { reportFailure: false } as const;
const PASSAGE_LIMIT = 4000;

const errorCode = (failure: unknown) => (isSuperAgentError(failure) ? failure.code : null);
/** Another computer keeps the profile and did not answer. */
const isHostOffline = (failure: unknown) =>
  errorCode(failure) === "unavailable" || errorCode(failure) === "not_host";

type Answer<A> = Promise<AtomCommandResult<A, unknown>>;

/** The host's profile, however it is reached. */
export interface SuperAgentProfileSource {
  readonly profile: Pick<
    EnvironmentQueryView<Profile>,
    "data" | "error" | "failure" | "isPending" | "refresh"
  >;
  /** False where this connection may only read. */
  readonly allowed: boolean;
  readonly configure: (input: { readonly robot: SuperAgentRobot }) => Answer<unknown>;
  readonly savePassage: (
    input: PassageSave & { readonly expectedRevision: string },
  ) => Answer<Profile>;
  readonly undoPassage: (input: {
    readonly changeId: string;
    readonly expectedRevision: string;
  }) => Answer<Profile>;
  readonly readHistory: () => Answer<readonly ProfileChange[]>;
}

/** The Super Agent's profile as `environmentId` sees it. The server reads and writes the host's. */
export function SuperAgentProfile({
  environmentId,
  live,
  onOpenTask,
}: {
  readonly environmentId: EnvironmentId;
  /** The latest `superAgent.subscribe` value. Null until it arrives. */
  readonly live: SuperAgentState | null;
  readonly onOpenTask: (ref: TaskCardRef) => void;
}) {
  const profile = useEnvironmentQuery(atoms.profile({ environmentId, input: {} }));
  const allowed = useAtomValue(atoms.savePassage.permissionAtom(environmentId));
  const configure = useAtomCommand(atoms.configure, QUIET);
  const savePassage = useAtomCommand(atoms.savePassage, QUIET);
  const undoPassage = useAtomCommand(atoms.undoPassage, QUIET);
  const readHistory = useAtomCommand(atoms.history, QUIET);
  return (
    <SuperAgentProfileView
      live={live}
      onOpenTask={onOpenTask}
      source={{
        profile,
        allowed,
        configure: (input) => configure({ environmentId, input }),
        savePassage: (input) => savePassage({ environmentId, input }),
        undoPassage: (input) => undoPassage({ environmentId, input }),
        readHistory: () => readHistory({ environmentId, input: {} }),
      }}
    />
  );
}

/** Keeps what the user wrote through every failure, and says what went wrong. */
export function SuperAgentProfileView({
  source,
  live,
  onOpenTask,
}: {
  readonly source: SuperAgentProfileSource;
  readonly live: Pick<SuperAgentState, "robot" | "level"> | null;
  readonly onOpenTask: (ref: TaskCardRef) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const { profile: query, allowed } = source;

  // What a change returned shows until the next read replaces what it was made against.
  const [answer, setAnswer] = useState<{ basis: Profile | null; profile: Profile } | null>(null);
  const profile = answer !== null && answer.basis === query.data ? answer.profile : query.data;
  const refreshCounts = useEffectEvent(() => {
    const read = profile?.level;
    if (live === null || read === undefined) return;
    if (read.level !== live.level.level || read.points !== live.level.points) query.refresh();
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a finished card pushes only the level, so the counts and the story are read again
  useEffect(refreshCounts, [live?.level.level, live?.level.points]);
  // The new look shows at once, until the stream moves on from the one it replaced.
  const [choice, setChoice] = useState<{
    basis: SuperAgentRobot | undefined;
    robot: SuperAgentRobot;
  } | null>(null);
  const robot =
    choice !== null && choice.basis === live?.robot ? choice.robot : (live?.robot ?? "crown");
  const [history, setHistory] = useState<ProfileHistory>({ changes: null, error: null });
  const historyRead = useRef(0);

  const explain = (failure: unknown) =>
    isHostOffline(failure)
      ? gt`The main computer is offline.`
      : failure instanceof Error
        ? (errorDisplayMessage(failure, messages) ?? undefined)
        : undefined;

  const selectRobot = async (next: SuperAgentRobot) => {
    setChoice({ basis: live?.robot, robot: next });
    const result = await source.configure({ robot: next });
    if (result._tag === "Success") return;
    setChoice(null);
    if (isAtomCommandInterrupted(result)) return;
    toastManager.add({
      type: "error",
      title: gt({ context: "the robot's new look" })`Look not changed`,
      description: explain(squashAtomCommandFailure(result)),
    });
  };

  const save = async ({ chapter, passageId, text }: PassageSave) => {
    if (profile === null) return false;
    if (text.length > PASSAGE_LIMIT) {
      toastManager.add({
        type: "warning",
        title: gt({ context: "an edit to the Super Agent's profile" })`Not saved`,
        description: gt`One passage holds up to ${{ limit: PASSAGE_LIMIT }} characters.`,
      });
      return false;
    }
    const result = await source.savePassage({
      chapter,
      passageId,
      text,
      expectedRevision: profile.revision,
    });
    if (result._tag === "Success") {
      setAnswer({ basis: query.data, profile: result.value });
      return true;
    }
    if (isAtomCommandInterrupted(result)) return false;
    const failure = squashAtomCommandFailure(result);
    const changed = errorCode(failure) === "conflict" || errorCode(failure) === "not_found";
    if (changed) query.refresh();
    toastManager.add({
      type: changed ? "warning" : "error",
      title: gt({ context: "an edit to the Super Agent's profile" })`Not saved`,
      description: changed
        ? gt`The profile changed elsewhere. Your text is still here, save it again.`
        : explain(failure),
    });
    return false;
  };

  const openHistory = async () => {
    const read = ++historyRead.current;
    setHistory((before) => ({ changes: before.changes, error: null }));
    const result = await source.readHistory();
    if (read !== historyRead.current || isAtomCommandInterrupted(result)) return;
    if (result._tag === "Success") {
      const changes = result.value.toSorted((a, b) => Date.parse(b.at) - Date.parse(a.at));
      setHistory({ changes, error: null });
      return;
    }
    const error = explain(squashAtomCommandFailure(result)) ?? gt`Couldn't read the changes.`;
    setHistory((before) => ({ changes: before.changes, error }));
  };

  const undo = async (changeId: string) => {
    if (profile === null) return;
    const result = await source.undoPassage({
      changeId,
      expectedRevision: profile.revision,
    });
    if (result._tag === "Success") {
      setAnswer({ basis: query.data, profile: result.value });
      setHistory((before) => ({
        changes:
          before.changes?.map((change) =>
            change.id === changeId ? { ...change, undone: true } : change,
          ) ?? null,
        error: null,
      }));
      return;
    }
    if (isAtomCommandInterrupted(result)) return;
    const failure = squashAtomCommandFailure(result);
    const changed = errorCode(failure) === "conflict" || errorCode(failure) === "not_found";
    if (changed) {
      query.refresh();
      void openHistory();
    }
    toastManager.add({
      type: changed ? "warning" : "error",
      title: gt({ context: "a change to the Super Agent's profile" })`Not undone`,
      description: changed
        ? gt`This passage has changed since, so the latest version stays.`
        : explain(failure),
    });
  };

  const failed = profile === null && query.error !== null && !query.isPending;
  return (
    <SuperAgentProfilePage
      robot={robot}
      level={live?.level ?? profile?.level ?? null}
      profile={profile}
      problem={
        !failed
          ? null
          : isHostOffline(query.failure)
            ? { title: gt`The main computer is offline.` }
            : { title: gt`Couldn't read the profile.`, detail: query.error ?? undefined }
      }
      history={history}
      onRetry={query.refresh}
      onOpenHistory={() => void openHistory()}
      onOpenTask={onOpenTask}
      onSelectRobot={allowed ? (next) => void selectRobot(next) : null}
      onSavePassage={allowed ? save : null}
      onUndo={allowed ? undo : null}
    />
  );
}
