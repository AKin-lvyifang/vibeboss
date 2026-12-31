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
import { ProviderInstanceId } from "./providerInstance.ts";
import { TaskCardId } from "./vibebossTaskCards.ts";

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
  /** The higher claim wins when two machines disagree. */
  epoch: NonNegativeInt,
  claimedAt: IsoDateTime,
});
export type SuperAgentHost = typeof SuperAgentHost.Type;

export const SuperAgentState = Schema.Struct({
  revision: NonNegativeInt,
  /** Null until someone opens the Super Agent for the first time. */
  host: Schema.NullOr(SuperAgentHost),
  /** Both null on machines that are not the host. */
  projectId: Schema.NullOr(ProjectId),
  threadId: Schema.NullOr(ThreadId),
  modelSelection: Schema.NullOr(ModelSelection),
  drivers: Schema.Array(SuperAgentDriver),
  robot: SuperAgentRobot,
  robotChosen: Schema.Boolean,
  autoStart: SuperAgentAutoStart,
  /** Set when the running agent came up without the task card tools and cannot send work out. */
  toolsMissing: Schema.optionalKey(Schema.Boolean),
});
export type SuperAgentState = typeof SuperAgentState.Type;

export const SuperAgentLevel = Schema.Struct({
  level: PositiveInt,
  points: NonNegativeInt,
  target: PositiveInt,
});
export type SuperAgentLevel = typeof SuperAgentLevel.Type;
export const SUPER_AGENT_POINTS = { small: 10, medium: 30, large: 100 } as const;
/** Level 1 to 2 takes 100 points and each later level 12% more. The first finished card always reaches level 2. */
export function superAgentLevel(points: number, finished: number): SuperAgentLevel {
  const target = (level: number) => Math.round(100 * 1.12 ** (level - 1));
  let level = 1;
  let left = finished > 0 ? Math.max(points, target(1)) : 0;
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
export const SuperAgentPassage = Schema.Struct({
  id: Id,
  text: Schema.String,
  updatedAt: Schema.optionalKey(IsoDateTime),
  /** Story passages open the card they came from. */
  card: Schema.optionalKey(
    Schema.Struct({
      id: Schema.optionalKey(TaskCardId),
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
  chapters: Schema.Struct({
    manner: Schema.Array(SuperAgentPassage),
    about: Schema.Array(SuperAgentPassage),
    story: Schema.Array(SuperAgentPassage),
  }),
});
export type SuperAgentProfile = typeof SuperAgentProfile.Type;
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
  vibebossSuperAgentConfigure: "vibeboss.superAgent.configure",
  vibebossSuperAgentClaimHost: "vibeboss.superAgent.claimHost",
  vibebossSuperAgentReleaseHost: "vibeboss.superAgent.releaseHost",
  vibebossSuperAgentProfile: "vibeboss.superAgent.profile",
  vibebossSuperAgentSavePassage: "vibeboss.superAgent.savePassage",
  vibebossSuperAgentProfileHistory: "vibeboss.superAgent.profileHistory",
  vibebossSuperAgentUndoPassage: "vibeboss.superAgent.undoPassage",
} as const;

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
    payload: Schema.Struct({ changeId: Id }),
    ...profile,
  }),
] as const;
