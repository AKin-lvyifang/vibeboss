import { VibeBossTodaySnooze } from "./vibebossToday.ts";
import * as Schema from "effect/Schema";

/**
 * The macOS menu-bar HUD is a tiny window with no app state of its own. The main renderer owns
 * every thread and usage atom, so it sends this ready-to-draw, already translated snapshot and
 * the HUD sends back the few actions a row offers.
 */
const HudText = Schema.String.check(Schema.isMaxLength(400));
const HudDiffSegment = Schema.Struct({
  text: Schema.String.check(Schema.isMaxLength(600)),
  changed: Schema.Boolean,
});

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
  memoryItems: Schema.optional(
    Schema.Array(
      Schema.Struct({
        proposalId: HudText,
        proposalRevision: Schema.Int,
        itemId: HudText,
        itemRevision: Schema.Int,
        text: Schema.String.check(Schema.isMaxLength(600)),
        destination: HudText,
        /** Which icon the destination shows; "skill" is a registered file of a skill. */
        destinationKind: Schema.optional(
          Schema.Literals(["file", "skill", "project_memory", "personal", "pitfall", "lead_rules"]),
        ),
        scope: HudText,
        state: Schema.Literals(["pending", "saved", "declined", "undone"]),
        /** The accept button's words when they differ from labels.memorySave, e.g. "修改规则". */
        acceptLabel: Schema.optional(HudText),
        /** A change whose before and after could not be read yet; saving waits until it can. */
        unseenChange: Schema.optional(Schema.Boolean),
        /** A change to existing words, split into runs so the changed ones can be marked. */
        diff: Schema.optional(
          Schema.Struct({
            before: Schema.Array(HudDiffSegment),
            after: Schema.Array(HudDiffSegment),
          }),
        ),
      }),
    ),
  ),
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

export const VibeBossHudStyle = Schema.Literals(["classic", "sketchbook", "mecha", "salvage"]);
export const VibeBossHudCorners = Schema.Literals(["auto", "square", "round"]);
export const VibeBossHudMotion = Schema.Literals(["theme", "subtle", "spring", "none"]);

// Never forward a theme stylesheet, image or arbitrary CSS into the separate HUD window.
const HudColor = Schema.String.check(Schema.isPattern(/^#[0-9a-f]{6}$/i));
const HudPalette = Schema.Struct({
  dark: Schema.Boolean,
  canvas: HudColor,
  surface: HudColor,
  text: HudColor,
  accent: HudColor,
  accentForeground: HudColor,
});

export const VibeBossHudSnapshot = Schema.Struct({
  enabled: Schema.Boolean,
  doNotDisturb: Schema.Boolean,
  /** A small square PNG data URL already cropped by the renderer. */
  avatar: Schema.NullOr(Schema.String.check(Schema.isMaxLength(200_000))),
  avatarShape: Schema.Literals(["square", "circle"]),
  style: Schema.optional(VibeBossHudStyle),
  corners: Schema.optional(VibeBossHudCorners),
  motion: Schema.optional(VibeBossHudMotion),
  palette: Schema.optional(HudPalette),
  /** One request from Appearance settings. A display change may resend the same snapshot. */
  previewId: Schema.optional(Schema.Int),
  /** The closed bar's status line, or `null` when there is no active status. */
  collapsed: Schema.NullOr(
    Schema.Struct({
      tone: Schema.Literals(["attention", "error", "warning", "working"]),
      text: HudText,
    }),
  ),
  attentionCount: Schema.optional(Schema.Int),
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
    customize: Schema.optional(HudText),
    todos: Schema.optional(HudText),
    todoDone: Schema.optional(HudText),
    todoDoneAll: Schema.optional(HudText),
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
    memorySave: Schema.optional(HudText),
    memorySkip: Schema.optional(HudText),
    memorySaveAll: Schema.optional(HudText),
    memoryUndo: Schema.optional(HudText),
    memorySaved: Schema.optional(HudText),
    memoryNotSaved: Schema.optional(HudText),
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
  Schema.Struct({ type: Schema.Literal("customize") }),
  Schema.Struct({
    ...threadActionFields,
    type: Schema.Literals(["approve", "decline", "answer", "open", "clear-done", "refresh-usage"]),
  }),
  Schema.Struct({
    type: Schema.Literal("memory-open"),
    environmentId: HudText,
    threadId: HudText,
    proposalId: Schema.optional(HudText),
  }),
  Schema.Struct({
    ...threadActionFields,
    environmentId: HudText,
    threadId: HudText,
    proposalId: HudText,
    itemId: HudText,
    expectedItemRevision: Schema.Int,
    clientRequestId: HudText,
    type: Schema.Literals(["memory-accept", "memory-decline", "memory-undo"]),
  }),
  Schema.Struct({
    ...threadActionFields,
    environmentId: HudText,
    threadId: HudText,
    proposalId: HudText,
    expectedProposalRevision: Schema.Int,
    clientRequestId: HudText,
    type: Schema.Literal("memory-accept-all"),
  }),
  Schema.Struct({ ...todoActionFields, type: Schema.Literals(["todo-done", "todo-open"]) }),
  /** Every to-do the panel lists, done in one go. */
  Schema.Struct({
    ...threadActionFields,
    environmentId: HudText,
    type: Schema.Literal("todo-done-all"),
  }),
  Schema.Struct({
    ...todoActionFields,
    type: Schema.Literal("todo-snooze"),
    snooze: VibeBossTodaySnooze,
  }),
]);
export type VibeBossHudAction = typeof VibeBossHudAction.Type;
