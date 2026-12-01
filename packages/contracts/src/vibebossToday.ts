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

export const VibeBossTodayTodo = Schema.Struct({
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
export type VibeBossTodayTodo = typeof VibeBossTodayTodo.Type;

/**
 * The local day a to-do belongs to in the week view: its deadline, or for one without a deadline,
 * the day it was done (or created, while open).
 */
export const todayTodoDate = (todo: VibeBossTodayTodo): string => {
  if (todo.due !== null) return todo.due.date;
  // @effect-diagnostics-next-line globalDate:off - a plain local-day label, shared by server and web.
  const at = new Date(todo.doneAt ?? todo.createdAt);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;
};

/** An extraction in progress: first the agent runs the fetch, then it judges the messages. */
export const VibeBossTodayRun = Schema.Struct({
  phase: Schema.Literals(["fetching", "judging"]),
  startedAt: Schema.String,
});
export type VibeBossTodayRun = typeof VibeBossTodayRun.Type;

export const VibeBossTodayLastRun = Schema.Struct({
  at: Schema.String,
  added: Schema.Number,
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

export const VibeBossTodayState = Schema.Struct({
  todos: Schema.Array(VibeBossTodayTodo),
  projects: Schema.Array(Schema.String),
  /** Goals and principles: plain prose the agent ranks by. */
  goals: Schema.String,
  goalsUpdatedAt: Schema.NullOr(Schema.String),
  /** Who changed the goals last: "user" or the agent's conversation title. */
  goalsUpdatedBy: Schema.NullOr(Schema.String),
  running: Schema.NullOr(VibeBossTodayRun),
  lastRun: Schema.NullOr(VibeBossTodayLastRun),
  /** Daily extraction time, "HH:MM". */
  dailyAt: Schema.String,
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
  done: Schema.optional(Schema.Boolean),
});
export type VibeBossTodayTodoPatch = typeof VibeBossTodayTodoPatch.Type;

export const VibeBossTodayUpdateInput = Schema.Struct({
  id: Schema.String,
  patch: VibeBossTodayTodoPatch,
});
export type VibeBossTodayUpdateInput = typeof VibeBossTodayUpdateInput.Type;

export const VibeBossTodaySaveGoalsInput = Schema.Struct({ goals: Schema.String });
export type VibeBossTodaySaveGoalsInput = typeof VibeBossTodaySaveGoalsInput.Type;

/** Sign-in by QR code: VibeBoss runs the agent's login and shows its code. */
export const VibeBossTodayLogin = Schema.Struct({
  phase: Schema.Literals(["idle", "waiting", "done", "failed"]),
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
  meetings: Schema.Array(VibeBossTodayMeeting),
});
export type VibeBossTodayMeetings = typeof VibeBossTodayMeetings.Type;

export const VibeBossTodayMeetingTierInput = Schema.Struct({
  title: Schema.String,
  tier: VibeBossTodayTier,
});
export type VibeBossTodayMeetingTierInput = typeof VibeBossTodayMeetingTierInput.Type;

/** A macOS privacy pane VibeBoss opens so the user can allow access. */
export const VibeBossTodayPrivacyInput = Schema.Struct({
  pane: Schema.Literals(["calendars", "reminders"]),
});
export type VibeBossTodayPrivacyInput = typeof VibeBossTodayPrivacyInput.Type;

/** One thing to keep an eye on today. A to-do's title and deadline are copied, not written by a model. */
export const VibeBossTodayInsightFocus = Schema.Struct({
  title: Schema.String,
  note: Schema.String,
  due: Schema.NullOr(VibeBossTodayDue),
});
export type VibeBossTodayInsightFocus = typeof VibeBossTodayInsightFocus.Type;

/** A short remark: a bold lead and the sentence after it, or a risk card's title and body. */
export const VibeBossTodayInsightNote = Schema.Struct({
  lead: Schema.String,
  text: Schema.String,
});
export type VibeBossTodayInsightNote = typeof VibeBossTodayInsightNote.Type;

/** The work insight for one day: what matters, who is waiting, what to watch out for. */
export const VibeBossTodayInsight = Schema.Struct({
  date: Schema.String,
  generatedAt: Schema.String,
  /** What the agent read to write it. */
  counts: Schema.Struct({
    messages: Schema.Number,
    todos: Schema.Number,
    meetings: Schema.Number,
  }),
  summary: Schema.String,
  focus: Schema.Array(VibeBossTodayInsightFocus),
  waitingLead: Schema.String,
  /** Messages still waiting for the user's reply, copied from the fetch. */
  waiting: Schema.Array(VibeBossTodayMessage),
  notes: Schema.Array(VibeBossTodayInsightNote),
  risks: Schema.Array(VibeBossTodayInsightNote),
});
export type VibeBossTodayInsight = typeof VibeBossTodayInsight.Type;

/** The day to show, "YYYY-MM-DD"; null for today. */
export const VibeBossTodayInsightsInput = Schema.Struct({ date: Schema.NullOr(Schema.String) });
export type VibeBossTodayInsightsInput = typeof VibeBossTodayInsightsInput.Type;

export const VibeBossTodayInsights = Schema.Struct({
  today: Schema.String,
  /** Days that have an insight, newest first. */
  dates: Schema.Array(Schema.String),
  insight: Schema.NullOr(VibeBossTodayInsight),
  /** Today's insight is being written. */
  running: Schema.Boolean,
  /** Why today's last attempt failed. */
  error: Schema.NullOr(Schema.String),
  /** Written on workdays at this time, "HH:MM". */
  dailyAt: Schema.String,
});
export type VibeBossTodayInsights = typeof VibeBossTodayInsights.Type;
