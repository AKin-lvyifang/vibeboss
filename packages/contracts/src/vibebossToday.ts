import * as Schema from "effect/Schema";

/** How much of the user's attention a to-do needs: important, normal, or nothing to do. */
export const VibeBossTodayTier = Schema.Literals(["hi", "mid", "lo"]);
export type VibeBossTodayTier = typeof VibeBossTodayTier.Type;

/** A deadline: a calendar day plus a time of day, "HH:MM" (18:00 when none was given). */
export const VibeBossTodayDue = Schema.Struct({
  date: Schema.String,
  time: Schema.String,
});
export type VibeBossTodayDue = typeof VibeBossTodayDue.Type;

/** One original chat message behind a to-do. Facts copied by the fetch, never written by a model. */
export const VibeBossTodayMessage = Schema.Struct({
  id: Schema.String,
  chat: Schema.String,
  sender: Schema.String,
  at: Schema.String,
  text: Schema.String,
  link: Schema.String,
});
export type VibeBossTodayMessage = typeof VibeBossTodayMessage.Type;

export const VibeBossTodayDoneProof = Schema.Struct({
  kind: Schema.Literals(["lark", "calendar", "pr"]),
  label: Schema.Literals(["selfReply", "confirmed", "meetingEnded", "prMerged"]),
  source: Schema.String,
  who: Schema.String,
  quote: Schema.String,
  at: Schema.String,
  link: Schema.optional(Schema.String),
  start: Schema.optional(Schema.String),
});
export type VibeBossTodayDoneProof = typeof VibeBossTodayDoneProof.Type;

export const VibeBossTodaySnooze = Schema.Literals(["later", "tomorrow"]);
export type VibeBossTodaySnooze = typeof VibeBossTodaySnooze.Type;
export const VibeBossTodayAttentionReason = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("overdue"), days: Schema.Number }),
  Schema.Struct({ kind: Schema.Literal("dueToday"), time: Schema.String }),
  Schema.Struct({
    kind: Schema.Literal("awaitingReply"),
    who: Schema.String,
    count: Schema.Number,
    since: Schema.String,
  }),
  Schema.Struct({
    kind: Schema.Literal("dueThisWeek"),
    date: Schema.String,
    quietDays: Schema.Number,
  }),
]);
export type VibeBossTodayAttentionReason = typeof VibeBossTodayAttentionReason.Type;
export const VibeBossTodayAttentionTodo = Schema.Struct({
  todoId: Schema.String,
  title: Schema.String,
  project: Schema.String,
  reasons: Schema.Array(VibeBossTodayAttentionReason),
  snooze: VibeBossTodaySnooze,
});
export type VibeBossTodayAttentionTodo = typeof VibeBossTodayAttentionTodo.Type;
export const VibeBossTodayAttention = Schema.Struct({
  storeVersion: Schema.optional(Schema.Int),
  nextSnoozeAt: Schema.NullOr(Schema.String),
  attentionTodos: Schema.Array(VibeBossTodayAttentionTodo),
});
export const VibeBossTodayNotificationChannel = Schema.Literals(["system", "hud"]);
export type VibeBossTodayNotificationChannel = typeof VibeBossTodayNotificationChannel.Type;
export const VibeBossTodayClaimNotificationInput = Schema.Struct({
  channel: Schema.optional(VibeBossTodayNotificationChannel),
});
export const VibeBossTodayNotification = Schema.Struct({
  todo: Schema.NullOr(VibeBossTodayAttentionTodo),
});
export const VibeBossTodayTodoId = Schema.Struct({ id: Schema.String });
export const VibeBossTodaySnoozeInput = Schema.Struct({
  id: Schema.String,
  snooze: VibeBossTodaySnooze,
});

/** Persisted task content and lifecycle that local edits and extraction can change. */
export const VibeBossTodayTodoContent = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  project: Schema.String,
  tier: VibeBossTodayTier,
  due: Schema.NullOr(VibeBossTodayDue),
  /** People this to-do involves, by name. */
  people: Schema.Array(Schema.String),
  done: Schema.Boolean,
  createdAt: Schema.String,
  doneAt: Schema.optional(Schema.String),
  statusEditedAt: Schema.optional(Schema.String),
  doneBy: Schema.optional(Schema.Literal("auto")),
  doneProof: Schema.optional(VibeBossTodayDoneProof),
  autoDoneOff: Schema.optional(Schema.Boolean),
  shelvedAt: Schema.optional(Schema.String),
  shelfOff: Schema.optional(Schema.Boolean),
  chatId: Schema.optional(Schema.String),
  directChat: Schema.optional(Schema.Boolean),
  replyRequests: Schema.optional(Schema.Array(VibeBossTodayMessage)),
  lastReplyAt: Schema.optional(Schema.String),
  source: Schema.Literals(["lark", "reminders", "manual"]),
  /** The Mac reminder behind a "reminders" to-do; completing one completes the other. */
  reminderId: Schema.optional(Schema.String),
  /** Why the agent gave it this tier. */
  why: Schema.String,
  background: Schema.String,
  asks: Schema.Array(Schema.String),
  waiting: Schema.String,
  /** The chat the to-do came from, for grouping and "open in Lark". */
  chat: Schema.String,
  messages: Schema.Array(VibeBossTodayMessage),
});

const todoAttentionFields = {
  newsAt: Schema.optional(Schema.String),
  snoozedUntil: Schema.optional(Schema.String),
  snoozeMode: Schema.optional(VibeBossTodaySnooze),
  remindedOn: Schema.optional(Schema.String),
  hudRemindedOn: Schema.optional(Schema.String),
};

export const VibeBossTodayTodo = Schema.Struct({
  ...VibeBossTodayTodoContent.fields,
  ...todoAttentionFields,
});
export type VibeBossTodayTodo = typeof VibeBossTodayTodo.Type;

/**
 * The local day a to-do belongs to in the week view: its deadline, or for one without a deadline,
 * the day it was done (or created, while open). Unread progress brings open work forward.
 */
export const todayTodoDate = (todo: VibeBossTodayTodo): string => {
  const localDay = (timestamp: string) => {
    // oxlint-disable-next-line effecttsgo/global-date -- group by the user's local calendar day.
    const at = new Date(timestamp);
    const pad = (value: number) => String(value).padStart(2, "0");
    return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;
  };
  const original = todo.due?.date ?? localDay(todo.doneAt ?? todo.createdAt);
  const news = !todo.done && todo.newsAt ? localDay(todo.newsAt) : "";
  return news > original ? news : original;
};

/** An extraction in progress: first the agent runs the fetch, then it judges the messages. */
export const VibeBossTodayRun = Schema.Struct({
  phase: Schema.Literals(["fetching", "judging"]),
  step: Schema.optional(Schema.Number),
  startedAt: Schema.String,
});
export type VibeBossTodayRun = typeof VibeBossTodayRun.Type;

export const VibeBossTodayLastRun = Schema.Struct({
  at: Schema.String,
  added: Schema.Number,
  updated: Schema.optional(Schema.Number),
  autoDone: Schema.optional(Schema.Number),
  shelved: Schema.optional(Schema.Number),
  messages: Schema.Number,
  /** Chats or searches the fetch could not read, e.g. a group that blocks copying. */
  gaps: Schema.Array(Schema.String),
  error: Schema.NullOr(Schema.String),
});
export type VibeBossTodayLastRun = typeof VibeBossTodayLastRun.Type;

/** The Lark agent's sign-in, checked by VibeBoss itself. */
export const VibeBossTodayAgent = Schema.Struct({
  /** Doubao Work is added under providers and on; Today extracts only then. */
  added: Schema.Boolean,
  installed: Schema.Boolean,
  signedIn: Schema.Boolean,
});
export type VibeBossTodayAgent = typeof VibeBossTodayAgent.Type;

/** When to-dos are pulled from Lark: one or more times of day, on workdays or every day. */
export const VibeBossTodayExtractSchedule = Schema.Struct({
  enabled: Schema.Boolean,
  times: Schema.Array(Schema.String),
  autoDone: Schema.optional(Schema.Boolean),
  shelf: Schema.optional(Schema.Boolean),
  remind: Schema.optional(Schema.Boolean),
  days: Schema.Literals(["workdays", "daily"]),
});
export type VibeBossTodayExtractSchedule = typeof VibeBossTodayExtractSchedule.Type;

export const VibeBossTodayModel = Schema.Struct({
  id: Schema.NonEmptyString,
  name: Schema.NonEmptyString,
});
export type VibeBossTodayModel = typeof VibeBossTodayModel.Type;
export const VibeBossTodayModels = Schema.Struct({ models: Schema.Array(VibeBossTodayModel) });
export type VibeBossTodayModels = typeof VibeBossTodayModels.Type;
export const VibeBossTodaySetModelInput = Schema.Struct({
  model: Schema.NullOr(VibeBossTodayModel),
});
export type VibeBossTodaySetModelInput = typeof VibeBossTodaySetModelInput.Type;
export const VibeBossTodayModelFallback = Schema.Struct({
  at: Schema.String,
  previousName: Schema.String,
});
export type VibeBossTodayModelFallback = typeof VibeBossTodayModelFallback.Type;
export const VibeBossTodayGroupRow = Schema.Struct({
  chatId: Schema.String,
  name: Schema.String,
  messageCount: Schema.NullOr(Schema.Number),
  kind: Schema.Literals(["read", "uncertain", "skipWork", "skipOther", "pending"]),
  reason: Schema.NullOr(Schema.String),
});
export type VibeBossTodayGroupRow = typeof VibeBossTodayGroupRow.Type;
export const VibeBossTodayGroupReading = Schema.Struct({
  window: Schema.NullOr(Schema.Struct({ start: Schema.String, end: Schema.String })),
  judgedAt: Schema.NullOr(Schema.String),
  alwaysReadMessages: Schema.Number,
  quietGroups: Schema.NullOr(Schema.Number),
  groups: Schema.Array(VibeBossTodayGroupRow),
});
export type VibeBossTodayGroupReading = typeof VibeBossTodayGroupReading.Type;
export const VibeBossTodayGroupSummary = Schema.Struct({
  read: Schema.Number,
  skipped: Schema.Number,
  updatedAt: Schema.String,
});

export type VibeBossTodayGroupSummary = typeof VibeBossTodayGroupSummary.Type;

export const VibeBossTodayState = Schema.Struct({
  storeVersion: Schema.optional(Schema.Int),
  /** False in a passive snapshot until an active read has checked the agent and Reminders. */
  runtimeStatusKnown: Schema.optional(Schema.Boolean),
  model: Schema.NullOr(VibeBossTodayModel),
  modelFallback: Schema.NullOr(VibeBossTodayModelFallback),
  hasCustomGoals: Schema.Boolean,
  attentionTodos: Schema.optional(Schema.Array(VibeBossTodayAttentionTodo)),
  groupSummary: Schema.NullOr(VibeBossTodayGroupSummary),
  todos: Schema.Array(VibeBossTodayTodo),
  projects: Schema.Array(Schema.String),
  /** Goals and principles: plain prose the agent ranks by. */
  goals: Schema.String,
  goalsUpdatedAt: Schema.NullOr(Schema.String),
  /** Who changed the goals last: "user" or the agent's conversation title. */
  goalsUpdatedBy: Schema.NullOr(Schema.String),
  running: Schema.NullOr(VibeBossTodayRun),
  lastRun: Schema.NullOr(VibeBossTodayLastRun),
  schedule: VibeBossTodayExtractSchedule,
  agent: VibeBossTodayAgent,
  /** Whether the Mac's reminders could be read; "denied" until the user allows access. */
  reminders: Schema.Literals(["ok", "denied", "unavailable"]),
});
export type VibeBossTodayState = typeof VibeBossTodayState.Type;

export const VibeBossTodayTodoPatch = Schema.Struct({
  title: Schema.optional(Schema.String),
  project: Schema.optional(Schema.String),
  tier: Schema.optional(VibeBossTodayTier),
  due: Schema.optional(Schema.NullOr(VibeBossTodayDue)),
  people: Schema.optional(Schema.Array(Schema.String)),
  seenNewsAt: Schema.optional(Schema.String),
  done: Schema.optional(Schema.Boolean),
});
export type VibeBossTodayTodoPatch = typeof VibeBossTodayTodoPatch.Type;

export const VibeBossTodayUpdateInput = Schema.Struct({
  id: Schema.String,
  patch: VibeBossTodayTodoPatch,
});
export type VibeBossTodayUpdateInput = typeof VibeBossTodayUpdateInput.Type;

/** Many to-dos marked done, or not done again, in one save. */
export const VibeBossTodaySetDoneInput = Schema.Struct({
  ids: Schema.Array(Schema.String),
  done: Schema.Boolean,
});
export type VibeBossTodaySetDoneInput = typeof VibeBossTodaySetDoneInput.Type;

/** The store version that holds the change, so a client knows when its own view has caught up. */
export const VibeBossTodaySetDoneResult = Schema.Struct({ storeVersion: Schema.Int });
export type VibeBossTodaySetDoneResult = typeof VibeBossTodaySetDoneResult.Type;

export const VibeBossTodaySaveGoalsInput = Schema.Struct({ goals: Schema.String });
export type VibeBossTodaySaveGoalsInput = typeof VibeBossTodaySaveGoalsInput.Type;

/** `install`: Doubao Work is not on this computer; download and install it, then show the code. */
export const VibeBossTodayLoginStartInput = Schema.Struct({
  install: Schema.optional(Schema.Boolean),
  /** Quick start installs in the background before the user requests a QR code. */
  installOnly: Schema.optional(Schema.Boolean),
});
export type VibeBossTodayLoginStartInput = typeof VibeBossTodayLoginStartInput.Type;

/**
 * Sign-in by QR code: VibeBoss runs the agent's login and shows its code. "missing" means Doubao
 * Work is not installed; "installing" means VibeBoss is downloading it, and the code follows.
 */
export const VibeBossTodayLogin = Schema.Struct({
  phase: Schema.Literals(["idle", "missing", "installing", "waiting", "done", "failed"]),
  /** The QR code as a data URL while waiting. */
  qr: Schema.NullOr(Schema.String),
  message: Schema.NullOr(Schema.String),
  /** Whether Doubao Work is signed in right now, so callers need no separate status read. */
  signedIn: Schema.Boolean,
});
export type VibeBossTodayLogin = typeof VibeBossTodayLogin.Type;

/** One calendar event from the Mac's calendars (Exchange, iCloud, Lark-synced). */
export const VibeBossTodayMeeting = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  start: Schema.String,
  end: Schema.String,
  allDay: Schema.Boolean,
  location: Schema.String,
  calendar: Schema.String,
  notes: Schema.String,
  /** A video meeting link found in the event. */
  joinUrl: Schema.String,
  attendees: Schema.Number,
  /** Attendee names, when the event lists them (Lark-synced events do, in their notes). */
  people: Schema.Array(Schema.String),
  organizer: Schema.String,
  canceled: Schema.Boolean,
  myStatus: Schema.NullOr(Schema.Literals(["accepted", "tentative", "declined", "pending"])),
  /** Important, normal, or no need to go; remembered per meeting title. */
  tier: VibeBossTodayTier,
});
export type VibeBossTodayMeeting = typeof VibeBossTodayMeeting.Type;

/** Local days, "YYYY-MM-DD": `from` inclusive, `to` exclusive. */
export const VibeBossTodayArchiveInput = Schema.Struct({ from: Schema.String, to: Schema.String });
export type VibeBossTodayArchiveInput = typeof VibeBossTodayArchiveInput.Type;

/** Done to-dos moved out of the live list after a while; kept for looking back, never edited. */
export const VibeBossTodayArchive = Schema.Struct({ todos: Schema.Array(VibeBossTodayTodo) });
export type VibeBossTodayArchive = typeof VibeBossTodayArchive.Type;

export const VibeBossTodayMeetingsInput = Schema.Struct({ from: Schema.String, to: Schema.String });
export type VibeBossTodayMeetingsInput = typeof VibeBossTodayMeetingsInput.Type;

export const VibeBossTodayMeetings = Schema.Struct({
  /** "denied": the user has not allowed calendar access; "unavailable": not a Mac. */
  status: Schema.Literals(["ok", "denied", "unavailable"]),
  /** False when the Mac's Calendar has no account (Outlook, iCloud, Lark…), only local calendars. */
  connected: Schema.Boolean,
  meetings: Schema.Array(VibeBossTodayMeeting),
});
export type VibeBossTodayMeetings = typeof VibeBossTodayMeetings.Type;

export const VibeBossTodayMeetingTierInput = Schema.Struct({
  title: Schema.String,
  tier: VibeBossTodayTier,
});
export type VibeBossTodayMeetingTierInput = typeof VibeBossTodayMeetingTierInput.Type;

/** A System Settings pane VibeBoss opens: a privacy switch to allow, or Internet Accounts. */
export const VibeBossTodayPrivacyInput = Schema.Struct({
  pane: Schema.Literals(["calendars", "reminders", "accounts"]),
});
export type VibeBossTodayPrivacyInput = typeof VibeBossTodayPrivacyInput.Type;

/** When the daily work insight is written: a time of day, on workdays or every day. */
export const VibeBossTodayInsightSchedule = Schema.Struct({
  enabled: Schema.Boolean,
  time: Schema.String,
  days: Schema.Literals(["workdays", "daily"]),
});
export type VibeBossTodayInsightSchedule = typeof VibeBossTodayInsightSchedule.Type;

/** One sentence of the insight. The agent writes `text`; the to-do and messages are copied facts. */
export const VibeBossTodayInsightLine = Schema.Struct({
  text: Schema.String,
  todoId: Schema.NullOr(Schema.String),
  /** The to-do's title when the report was written, shown if the to-do is gone since. */
  title: Schema.String,
  messages: Schema.Array(VibeBossTodayMessage),
});
export type VibeBossTodayInsightLine = typeof VibeBossTodayInsightLine.Type;

export const VibeBossTodayInsightTodoRef = Schema.Struct({
  todoId: Schema.String,
  title: Schema.String,
  /** Overdue: the original deadline; stalled: when it was created. */
  since: Schema.String,
});
export type VibeBossTodayInsightTodoRef = typeof VibeBossTodayInsightTodoRef.Type;

/** A daily written report. Overdue, stalled, clashes and counts are computed, not judged. */
export const VibeBossTodayInsight = Schema.Struct({
  date: Schema.String,
  generatedAt: Schema.String,
  durationMs: Schema.Number,
  read: Schema.Struct({ messages: Schema.Number, todos: Schema.Number, meetings: Schema.Number }),
  lead: Schema.String,
  focus: Schema.Array(VibeBossTodayInsightLine),
  replies: Schema.Array(VibeBossTodayInsightLine),
  clashes: Schema.Array(
    Schema.Struct({ start: Schema.String, titles: Schema.Array(Schema.String) }),
  ),
  overdue: Schema.Array(VibeBossTodayInsightTodoRef),
  stalled: Schema.Array(VibeBossTodayInsightTodoRef),
  risks: Schema.Array(VibeBossTodayInsightLine),
  updates: Schema.Array(VibeBossTodayInsightLine),
  done: Schema.Array(
    Schema.Struct({ title: Schema.String, at: Schema.String, people: Schema.Array(Schema.String) }),
  ),
  week: Schema.Struct({ done: Schema.Number, open: Schema.Number }),
  advice: Schema.Array(Schema.String),
  gaps: Schema.Array(Schema.String),
});
export type VibeBossTodayInsight = typeof VibeBossTodayInsight.Type;

export const VibeBossTodayInsightsInput = Schema.Struct({ date: Schema.NullOr(Schema.String) });
export type VibeBossTodayInsightsInput = typeof VibeBossTodayInsightsInput.Type;

/** Which day to write; today when left out. A past day is written as of its scheduled time. */
export const VibeBossTodayInsightGenerateInput = Schema.Struct({
  date: Schema.optional(Schema.NullOr(Schema.String)),
});

export const VibeBossTodayInsights = Schema.Struct({
  /** Days with a report, newest first. */
  days: Schema.Array(Schema.String),
  /** Days with an interrupted run, including days without a published report. */
  pendingDays: Schema.optional(Schema.Array(Schema.String)),
  /** The asked day's report, or the newest one when no day is asked. */
  report: Schema.NullOr(VibeBossTodayInsight),
  schedule: VibeBossTodayInsightSchedule,
  running: Schema.NullOr(
    Schema.Struct({
      phase: Schema.Literals(["fetching", "writing"]),
      step: Schema.optional(Schema.Number),
      startedAt: Schema.String,
      /** The day being written; older servers left it out and only wrote today. */
      date: Schema.optional(Schema.String),
    }),
  ),
  lastError: Schema.NullOr(Schema.String),
});
export type VibeBossTodayInsights = typeof VibeBossTodayInsights.Type;
