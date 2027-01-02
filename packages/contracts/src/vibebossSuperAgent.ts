// The Super Agent: one conversation that routes work to projects. Only the host machine runs it.
import * as Schema from "effect/Schema";
import * as Rpc from "effect/rpc/Rpc";

import { EnvironmentAuthorizationError } from "./auth.ts";
import {
  EnvironmentId,
  IsoDateTime,
  NonNegativeInt,
  PositiveInt,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import { ModelSelection } from "./modelSelection.ts";
import type { OrchestrationV2ThreadShell } from "./orchestrationV2.ts";
import { ProviderInstanceId } from "./providerInstance.ts";
import { TaskCardRef, type TaskCardSize } from "./vibebossTaskCards.ts";

const short = (limit: number) => TrimmedNonEmptyString.check(Schema.isMaxLength(limit));
const Id = short(128);

export const SUPER_AGENT_ROBOTS = ["crown", "antenna", "headphones", "nightcap"] as const;
export const SuperAgentRobot = Schema.Literals(SUPER_AGENT_ROBOTS);
export type SuperAgentRobot = typeof SuperAgentRobot.Type;

export const SuperAgentDriver = Schema.Struct({
  providerInstanceId: ProviderInstanceId,
  driver: Schema.String,
  label: Schema.String,
  /** Unavailable agents stay in the picker, greyed out, with the reason in `note`. */
  available: Schema.Boolean,
  note: Schema.optionalKey(Schema.String),
});
export type SuperAgentDriver = typeof SuperAgentDriver.Type;

/** Starts confirmed waiting tasks by itself, overnight for example. */
export const SuperAgentAutoStart = Schema.Struct({
  enabled: Schema.Boolean,
  /** Local hours, 0 to 23. `from` may be later than `to`. */
  fromHour: NonNegativeInt.check(Schema.isLessThanOrEqualTo(23)),
  toHour: NonNegativeInt.check(Schema.isLessThanOrEqualTo(23)),
  keepQuotaPercent: Schema.Literals([10, 20, 30, 40]),
  maxAtOnce: Schema.Literals([1, 2, 3]),
  pauseWhenWaitingForUser: Schema.Literals([3, 5, 8]),
});
export type SuperAgentAutoStart = typeof SuperAgentAutoStart.Type;
export const DEFAULT_SUPER_AGENT_AUTO_START: SuperAgentAutoStart = {
  enabled: false,
  fromHour: 23,
  toHour: 7,
  keepQuotaPercent: 20,
  maxAtOnce: 2,
  pauseWhenWaitingForUser: 5,
};

export const SuperAgentHost = Schema.Struct({
  environmentId: EnvironmentId,
  label: Schema.String,
  /** The higher claim wins when two machines disagree, then the lower environment id. */
  epoch: NonNegativeInt,
  claimedAt: IsoDateTime,
});
export type SuperAgentHost = typeof SuperAgentHost.Type;

export const SuperAgentLevel = Schema.Struct({
  level: PositiveInt,
  points: NonNegativeInt,
  target: PositiveInt,
});
export type SuperAgentLevel = typeof SuperAgentLevel.Type;
const SUPER_AGENT_POINTS = { small: 10, medium: 30, large: 100 } as const;
/**
 * Level 1 to 2 takes 100 points and each later level 12% more. The first finished card is topped up
 * to 100 once, so it always reaches level 2. Every later card adds its own points.
 */
export function superAgentLevel(finished: ReadonlyArray<TaskCardSize>): SuperAgentLevel {
  const target = (level: number) => Math.round(100 * 1.12 ** (level - 1));
  let left = finished.reduce(
    (sum, size, index) => sum + (index === 0 ? target(1) : SUPER_AGENT_POINTS[size]),
    0,
  );
  let level = 1;
  while (left >= target(level)) {
    left -= target(level);
    level += 1;
  }
  return { level, points: left, target: target(level) };
}

export const SUPER_AGENT_CHAPTERS = ["manner", "about", "story"] as const;
/** manner is how it works, about is the user's personal memory, story is what they did together. */
export const SuperAgentChapter = Schema.Literals(SUPER_AGENT_CHAPTERS);
export type SuperAgentChapter = typeof SuperAgentChapter.Type;

/** The memories its first memory is made from, in reading order, then saving the result. */
export const SUPER_AGENT_SETUP_STEPS = [
  "personal",
  "rules",
  "lessons",
  "projects",
  "saving",
] as const;
export const SuperAgentSetupStep = Schema.Literals(SUPER_AGENT_SETUP_STEPS);
export type SuperAgentSetupStep = typeof SuperAgentSetupStep.Type;
export const SuperAgentSetup = Schema.Struct({
  phase: Schema.Literals(["new", "running", "failed", "done"]),
  /** The introduction stays up until the user goes in, also over a refresh and on other screens. */
  entered: Schema.Boolean,
  /** Finished steps with how many memories each one held. A retry goes on from here. */
  finished: Schema.Array(
    Schema.Struct({ step: SuperAgentSetupStep, count: Schema.optionalKey(NonNegativeInt) }),
  ),
  /** What it wrote so far, in Markdown: one note on how it works and one for each shared story. */
  notes: Schema.Array(Schema.Struct({ chapter: SuperAgentChapter, text: Schema.String })),
  failure: Schema.optionalKey(
    Schema.Struct({
      reason: Schema.Literals(["quota", "unavailable", "interrupted", "failed"]),
      provider: Schema.optionalKey(Schema.String),
      resetsAt: Schema.optionalKey(IsoDateTime),
    }),
  ),
});
export type SuperAgentSetup = typeof SuperAgentSetup.Type;
export const NEW_SUPER_AGENT_SETUP: SuperAgentSetup = {
  phase: "new",
  entered: false,
  finished: [],
  notes: [],
};

export const SuperAgentState = Schema.Struct({
  revision: NonNegativeInt,
  /** Null until someone opens the Super Agent for the first time. */
  host: Schema.NullOr(SuperAgentHost),
  firstOpenedAt: Schema.optionalKey(IsoDateTime),
  /** The first visit: introduction, first memory, then the normal page. Always sent by the server. */
  setup: Schema.optionalKey(SuperAgentSetup),
  /** Both null on machines that are not the host. */
  projectId: Schema.NullOr(ProjectId),
  threadId: Schema.NullOr(ThreadId),
  modelSelection: Schema.NullOr(ModelSelection),
  drivers: Schema.Array(SuperAgentDriver),
  robot: SuperAgentRobot,
  robotChosen: Schema.Boolean,
  autoStart: SuperAgentAutoStart,
  /** Changes the moment a card finishes, so an open profile page can play the level up. */
  level: SuperAgentLevel,
  /** Counts a card once, even when it finishes again after rework. */
  finishedCards: Schema.optionalKey(NonNegativeInt),
  /** A switch that is under way or went wrong. The old host stays in charge until it is done. */
  handover: Schema.optionalKey(
    Schema.Struct({
      to: Schema.String,
      phase: Schema.Literals(["preparing", "failed"]),
      detail: Schema.optionalKey(Schema.String),
    }),
  ),
  /** Neither machine can tell who is host right now, so nothing starts by itself. */
  hostUncertain: Schema.optionalKey(Schema.Boolean),
  /** Set when the running agent came up without the task card tools and cannot send work out. */
  toolsMissing: Schema.optionalKey(Schema.Boolean),
});
export type SuperAgentState = typeof SuperAgentState.Type;

export const SuperAgentPassage = Schema.Struct({
  id: Id,
  /** `==word==` marks what to highlight and `**word**` what to stress. The rest is plain. */
  text: Schema.String,
  /** The heading it stands under. Passages in a row with the same one belong together. */
  group: Schema.optionalKey(Schema.String),
  updatedAt: Schema.optionalKey(IsoDateTime),
  /** Story passages open the card they came from. */
  card: Schema.optionalKey(
    Schema.Struct({
      ref: Schema.optionalKey(TaskCardRef),
      title: Schema.String,
      date: Schema.String,
    }),
  ),
});
export type SuperAgentPassage = typeof SuperAgentPassage.Type;
export const SuperAgentProfile = Schema.Struct({
  revision: Schema.String,
  level: SuperAgentLevel,
  finishedCards: NonNegativeInt,
  knownDays: PositiveInt,
  /** The user's own words it understands, as kept in personal memory. */
  words: Schema.Array(Schema.String),
  chapters: Schema.Struct({
    manner: Schema.Array(SuperAgentPassage),
    about: Schema.Array(SuperAgentPassage),
    story: Schema.Array(SuperAgentPassage),
  }),
});
export type SuperAgentProfile = typeof SuperAgentProfile.Type;
/**
 * What a `[words](memory:<id>)` link in a reply points to: the user's own sentence and where it was
 * said. Ids come with the memory the agent was given; an unknown one is `not_found`.
 */
export const SuperAgentCitation = Schema.Struct({
  id: Id,
  text: Schema.String,
  /** Project or conversation it was said in. */
  source: Schema.NullOr(Schema.String),
  at: Schema.NullOr(IsoDateTime),
  card: Schema.optionalKey(TaskCardRef),
});
export type SuperAgentCitation = typeof SuperAgentCitation.Type;
export const SuperAgentProfileChange = Schema.Struct({
  id: Id,
  chapter: SuperAgentChapter,
  heading: Schema.String,
  before: Schema.String,
  after: Schema.String,
  at: IsoDateTime,
  undone: Schema.Boolean,
  undoable: Schema.Boolean,
});

export class SuperAgentError extends Schema.TaggedError<SuperAgentError>()("SuperAgentError", {
  code: Schema.Literals(["not_host", "conflict", "not_found", "unavailable", "failed"]),
  detail: Schema.String,
}) {
  override get message() {
    return this.detail;
  }
}

export const SUPER_AGENT_METHODS = {
  vibebossSuperAgentSubscribe: "vibeboss.superAgent.subscribe",
  vibebossSuperAgentOpen: "vibeboss.superAgent.open",
  vibebossSuperAgentSetup: "vibeboss.superAgent.setup",
  vibebossSuperAgentConfigure: "vibeboss.superAgent.configure",
  vibebossSuperAgentClaimHost: "vibeboss.superAgent.claimHost",
  vibebossSuperAgentReleaseHost: "vibeboss.superAgent.releaseHost",
  vibebossSuperAgentProfile: "vibeboss.superAgent.profile",
  vibebossSuperAgentSavePassage: "vibeboss.superAgent.savePassage",
  vibebossSuperAgentProfileHistory: "vibeboss.superAgent.profileHistory",
  vibebossSuperAgentUndoPassage: "vibeboss.superAgent.undoPassage",
  vibebossSuperAgentCitation: "vibeboss.superAgent.citation",
  vibebossSuperAgentEarlierThreads: "vibeboss.superAgent.earlierThreads",
} as const;

export const SuperAgentEarlierThreads = Schema.Struct({
  /** Filled when no project was asked for. */
  projects: Schema.Array(
    Schema.Struct({ projectId: ProjectId, title: Schema.String, count: PositiveInt }),
  ),
  /** One page of the project that was asked for. */
  threads: Schema.Array(
    Schema.Struct({ threadId: ThreadId, title: Schema.String, createdAt: IsoDateTime }),
  ),
  nextCursor: Schema.NullOr(Schema.String),
});
export type SuperAgentEarlierThreads = typeof SuperAgentEarlierThreads.Type;

const Failure = Schema.Union([SuperAgentError, EnvironmentAuthorizationError]);
const Empty = Schema.Struct({});
const state = { success: SuperAgentState, error: Failure };
const profile = { success: SuperAgentProfile, error: Failure };
export const superAgentRpcs = [
  Rpc.make(SUPER_AGENT_METHODS.vibebossSuperAgentSubscribe, {
    payload: Empty,
    stream: true,
    ...state,
  }),
  /** Creates the project folder and thread on first use. Fails with not_host elsewhere. */
  Rpc.make(SUPER_AGENT_METHODS.vibebossSuperAgentOpen, { payload: Empty, ...state }),
  /**
   * `start` makes the first memory in the background, or goes on after a failure. Progress arrives
   * with the state. `enter` goes to the normal page, also when the memory is not finished.
   */
  Rpc.make(SUPER_AGENT_METHODS.vibebossSuperAgentSetup, {
    payload: Schema.Struct({ action: Schema.Literals(["start", "enter"]) }),
    ...state,
  }),
  Rpc.make(SUPER_AGENT_METHODS.vibebossSuperAgentConfigure, {
    payload: Schema.Struct({
      robot: Schema.optionalKey(SuperAgentRobot),
      modelSelection: Schema.optionalKey(ModelSelection),
      autoStart: Schema.optionalKey(SuperAgentAutoStart),
    }),
    ...state,
  }),
  /** Makes this machine the host. `expectedEpoch` stops two clients from claiming at once. */
  Rpc.make(SUPER_AGENT_METHODS.vibebossSuperAgentClaimHost, {
    payload: Schema.Struct({
      expectedEpoch: NonNegativeInt,
      /** The old host did not answer: start from this machine's copy of the recent conversation. */
      takeover: Schema.Boolean,
    }),
    ...state,
  }),
  Rpc.make(SUPER_AGENT_METHODS.vibebossSuperAgentReleaseHost, {
    payload: Schema.Struct({ host: SuperAgentHost }),
    ...state,
  }),
  Rpc.make(SUPER_AGENT_METHODS.vibebossSuperAgentProfile, { payload: Empty, ...profile }),
  Rpc.make(SUPER_AGENT_METHODS.vibebossSuperAgentSavePassage, {
    payload: Schema.Struct({
      chapter: SuperAgentChapter,
      passageId: Id,
      text: short(4000),
      expectedRevision: Schema.String,
    }),
    ...profile,
  }),
  Rpc.make(SUPER_AGENT_METHODS.vibebossSuperAgentProfileHistory, {
    payload: Empty,
    success: Schema.Array(SuperAgentProfileChange),
    error: Failure,
  }),
  Rpc.make(SUPER_AGENT_METHODS.vibebossSuperAgentUndoPassage, {
    payload: Schema.Struct({
      changeId: Id,
      expectedRevision: Schema.String,
      /** Puts an undone change back. */
      restore: Schema.optionalKey(Schema.Boolean),
    }),
    ...profile,
  }),
  Rpc.make(SUPER_AGENT_METHODS.vibebossSuperAgentCitation, {
    payload: Schema.Struct({ id: Id }),
    success: SuperAgentCitation,
    error: Failure,
  }),
  /**
   * This machine's conversations from before the Super Agent was first opened, newest first. Without
   * a project it counts them per project. Every machine answers, not only the host.
   */
  Rpc.make(SUPER_AGENT_METHODS.vibebossSuperAgentEarlierThreads, {
    payload: Schema.Struct({
      before: IsoDateTime,
      projectId: Schema.optionalKey(ProjectId),
      cursor: Schema.optionalKey(Schema.String),
    }),
    success: SuperAgentEarlierThreads,
    error: Failure,
  }),
] as const;

// These are local to an environment. Keep the conversation addressable by id, never by title.
export const superAgentProjectId = ProjectId.make("vibeboss-super-agent");
export const superAgentThreadId = ThreadId.make("thread:vibeboss-super-agent");
export function isSuperAgent(id: { threadId?: string | null; projectId?: string | null }) {
  return id.threadId === superAgentThreadId || id.projectId === superAgentProjectId;
}

/** The Super Agent's latest turn answers a task card notice, and the user has said nothing since. */
export function isSuperAgentFollowUp(
  thread: Pick<
    OrchestrationV2ThreadShell,
    "id" | "latestRunRequestedAt" | "latestUserAuthoredMessageAt"
  >,
) {
  const { latestRunRequestedAt: startedAt, latestUserAuthoredMessageAt: askedAt } = thread;
  return (
    isSuperAgent({ threadId: thread.id }) &&
    startedAt != null &&
    askedAt !== undefined &&
    (askedAt === null || askedAt.epochMilliseconds < startedAt.epochMilliseconds)
  );
}
