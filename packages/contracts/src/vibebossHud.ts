import { VibeBossTodaySnooze } from "./vibebossToday.ts";
import * as Schema from "effect/Schema";

/**
 * The macOS menu-bar HUD is a tiny window with no app state of its own. The main renderer owns
 * every thread and usage atom, so it sends this ready-to-draw, already translated snapshot and
 * the HUD sends back the few actions a row offers.
 */
const HudText = Schema.String.check(Schema.isMaxLength(400));

export const VibeBossHudRow = Schema.Struct({
  key: HudText,
  environmentId: HudText,
  threadId: HudText,
  title: HudText,
  /** Provider display name, e.g. Claude. */
  agent: HudText,
  detail: Schema.optional(HudText),
  /** The command or file an approval is about, shown verbatim. */
  code: Schema.optional(HudText),
  progress: Schema.optional(Schema.Struct({ done: Schema.Number, total: Schema.Number })),
  children: Schema.optional(Schema.Array(Schema.Struct({ title: HudText, detail: HudText }))),
  approvalRequestId: Schema.optional(HudText),
  question: Schema.optional(
    Schema.Struct({
      requestId: HudText,
      questionId: HudText,
      options: Schema.Array(Schema.Struct({ label: HudText, value: HudText })),
    }),
  ),
});
export type VibeBossHudRow = typeof VibeBossHudRow.Type;

export const VibeBossHudGroupKind = Schema.Literals(["attention", "error", "working", "done"]);
export type VibeBossHudGroupKind = typeof VibeBossHudGroupKind.Type;

export const VibeBossHudSnapshot = Schema.Struct({
  enabled: Schema.Boolean,
  doNotDisturb: Schema.Boolean,
  /** A small square PNG data URL already cropped by the renderer. */
  avatar: Schema.NullOr(Schema.String.check(Schema.isMaxLength(200_000))),
  avatarShape: Schema.Literals(["square", "circle"]),
  /** The closed bar's status line, or `null` when there is no active status. */
  collapsed: Schema.NullOr(
    Schema.Struct({
      tone: Schema.Literals(["attention", "error", "warning", "working"]),
      text: HudText,
    }),
  ),
  groups: Schema.Array(
    Schema.Struct({
      kind: VibeBossHudGroupKind,
      label: HudText,
      rows: Schema.Array(VibeBossHudRow),
    }),
  ),
  usage: Schema.Array(
    Schema.Struct({
      key: HudText,
      driver: HudText,
      name: HudText,
      plan: HudText,
      windows: Schema.Array(
        Schema.Struct({
          label: HudText,
          remainingPercent: Schema.Number,
          /** Already worded, e.g. "38% left". */
          remaining: HudText,
          resets: HudText,
        }),
      ),
    }),
  ),
  todos: Schema.optional(
    Schema.Array(
      Schema.Struct({
        todoId: HudText,
        environmentId: HudText,
        title: HudText,
        reason: HudText,
        snooze: VibeBossTodaySnooze,
        snoozeLabel: HudText,
      }),
    ),
  ),
  todoNotice: Schema.optional(
    Schema.Struct({ environmentId: HudText, todoId: HudText, at: HudText }),
  ),
  labels: Schema.Struct({
    todos: Schema.optional(HudText),
    todoDone: Schema.optional(HudText),
    noTodos: Schema.optional(HudText),
    /** The right ear while a reminder peeks: "现在该做". */
    todoNow: Schema.optional(HudText),
    threads: HudText,
    usage: HudText,
    approve: HudText,
    decline: HudText,
    clear: HudText,
    idle: HudText,
    finished: HudText,
    asks: HudText,
    noUsage: HudText,
  }),
});
export type VibeBossHudSnapshot = typeof VibeBossHudSnapshot.Type;

const threadActionFields = {
  environmentId: Schema.optional(HudText),
  threadId: Schema.optional(HudText),
  requestId: Schema.optional(HudText),
  questionId: Schema.optional(HudText),
  value: Schema.optional(HudText),
};
const todoActionFields = { ...threadActionFields, environmentId: HudText, todoId: HudText };
export const VibeBossHudAction = Schema.Union([
  Schema.Struct({
    ...threadActionFields,
    type: Schema.Literals(["approve", "decline", "answer", "open", "clear-done", "refresh-usage"]),
  }),
  Schema.Struct({ ...todoActionFields, type: Schema.Literals(["todo-done", "todo-open"]) }),
  Schema.Struct({
    ...todoActionFields,
    type: Schema.Literal("todo-snooze"),
    snooze: VibeBossTodaySnooze,
  }),
]);
export type VibeBossHudAction = typeof VibeBossHudAction.Type;
