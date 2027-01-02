import { useAtomValue } from "@effect/atom-react";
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
import { useGT } from "gt-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { toastManager } from "~/components/ui/toast";
import { type EnvironmentQueryView, useEnvironmentQuery } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";
import type { ProfileChange, ProfileHistory } from "./ProfileHistoryDialog";
import type { PassageSave } from "./ProfileJournal";
import type { TaskArchive } from "./StoryChapter";
import { SuperAgentProfilePage } from "./SuperAgentProfilePage";
import { superAgentProfileState as atoms } from "./superAgentProfileState";

const isSuperAgentError = Schema.is(SuperAgentError);
const QUIET = { reportFailure: false } as const;
const PASSAGE_LIMIT = 4000;

const errorCode = (failure: unknown) => (isSuperAgentError(failure) ? failure.code : null);

/** The page's own words for a failure. The server's are for its log. */
function useFailureReason() {
  const gt = useGT();
  return (failure: unknown) => {
    switch (errorCode(failure)) {
      case "not_host":
      case "unavailable":
        return gt`The main computer is offline.`;
      case "conflict":
        return gt`Changed elsewhere, so the latest version stays.`;
      case "not_found":
        return gt`This passage no longer exists.`;
      default:
        return undefined;
    }
  };
}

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
  archive,
}: {
  readonly environmentId: EnvironmentId;
  /** The latest `superAgent.subscribe` value. Null until it arrives. */
  readonly live: SuperAgentState | null;
  readonly onOpenTask: (ref: TaskCardRef) => void;
  readonly archive: TaskArchive;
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
      archive={archive}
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
  archive,
}: {
  readonly source: SuperAgentProfileSource;
  readonly live: Pick<SuperAgentState, "robot" | "robotChosen" | "level"> | null;
  readonly onOpenTask: (ref: TaskCardRef) => void;
  readonly archive: TaskArchive;
}) {
  const gt = useGT();
  const reason = useFailureReason();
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

  const selectRobot = async (next: SuperAgentRobot) => {
    setChoice({ basis: live?.robot, robot: next });
    const result = await source.configure({ robot: next });
    if (result._tag === "Success") return;
    setChoice(null);
    if (isAtomCommandInterrupted(result)) return;
    toastManager.add({
      type: "error",
      title: gt({ context: "the robot's new look" })`Look not changed`,
      description: reason(squashAtomCommandFailure(result)),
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
      // Unlike an undo, the draft stays open and saving it again replaces the newer text.
      description:
        errorCode(failure) === "conflict"
          ? gt`The profile changed elsewhere. Your text is still here, save it again.`
          : reason(failure),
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
    const error = reason(squashAtomCommandFailure(result)) ?? gt`Couldn't read this.`;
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
      description: reason(failure),
    });
  };

  const failed = profile === null && query.error !== null && !query.isPending;
  return (
    <SuperAgentProfilePage
      robot={robot}
      firstChoice={live?.robotChosen === false}
      level={live?.level ?? profile?.level ?? null}
      profile={profile}
      problem={failed ? (reason(query.failure) ?? gt`Couldn't read this.`) : null}
      history={history}
      onRetry={query.refresh}
      onOpenHistory={() => void openHistory()}
      onOpenTask={onOpenTask}
      archive={archive}
      onSelectRobot={allowed ? (next) => void selectRobot(next) : null}
      onSavePassage={allowed ? save : null}
      onUndo={allowed ? undo : null}
    />
  );
}
