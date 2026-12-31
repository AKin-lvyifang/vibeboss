// oxlint-disable effecttsgo/node-builtin-import -- unique draft IDs.
import type { NodeId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import type { ServerProvider } from "@t3tools/contracts/server";
import {
  demoAgentKind,
  demoFolderPath,
  demoVersionPagePath,
  VIBEBOSS_DEMO_ALL_SLOTS,
} from "@t3tools/contracts/vibebossDemo";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import type * as Path from "effect/Path";
import type * as SqlClient from "effect/sql/SqlClient";
import * as NodeCrypto from "node:crypto";
import { draftPage, outputRoot, preparePanel, refuse } from "./DemoFiles.ts";
import * as Library from "./DemoLibrary.ts";

export function agentName(provider: ServerProvider | undefined, fallback: string) {
  return !provider
    ? fallback
    : ["claudeAgent", "codex", "antigravity"].includes(provider.driver)
      ? provider.driver
      : (provider.displayName ?? provider.driver);
}
export interface Panel {
  root: string;
  threadId: ThreadId;
  folder: string;
  agent: string;
  db: SqlClient.SqlClient;
  fs: FileSystem.FileSystem;
  path: Path.Path;
}
export const panelAt = (
  root: string,
  threadId: ThreadId,
  agent: string,
  fs: FileSystem.FileSystem,
  path: Path.Path,
  db: SqlClient.SqlClient,
): Panel => ({
  root,
  threadId,
  db,
  fs,
  path,
  agent,
  folder: path.resolve(root, demoFolderPath(threadId)),
});
export type Binding = {
  task_id: NodeId;
  child_id: ThreadId;
  parent_id: ThreadId;
  root: string;
  slot: number;
  round_id: string;
  agent: string;
  state: string;
};
export const binding = Effect.fn("DemoSlots.binding")(
  function* (db: SqlClient.SqlClient, id: ThreadId) {
    return (
      (yield* db<Binding>`SELECT * FROM vibeboss_demo_reservations WHERE child_id=${id}`)[0] ?? null
    );
  },
  Effect.mapError(() => refuse("Unable to read demo reservation.")),
);
function matchName(name: string) {
  const kind = demoAgentKind(name);
  return kind === "other" ? name.trim().toLowerCase() : kind;
}

const hint = (slot: number) => VIBEBOSS_DEMO_ALL_SLOTS.find((n) => n === slot) ?? null;
const memberDraft = (b: Binding): Library.Draft => ({
  id: b.task_id,
  taskId: b.task_id,
  agent: b.agent,
  authorId: b.child_id,
  hint: hint(b.slot),
});

const register = (state: Library.State, draft: Library.Draft, waiting: boolean): Library.State => ({
  ...state,
  drafts: [...state.drafts, draft],
  ...(draft.hint && draft.hint > 3 + state.extraSlots.length
    ? { extraSlots: [...state.extraSlots, null], layoutRevision: state.layoutRevision + 1 }
    : {}),
  progress: draft.hint
    ? [
        ...state.progress.filter((s) => s.slot !== draft.hint),
        { draftId: draft.id, slot: draft.hint, progress: 0, waiting },
      ]
    : state.progress,
});

export const reserve = Effect.fn("DemoSlots.reserve")(
  function* (p: Panel, taskId: NodeId, childId: ThreadId, aliases: ReadonlyArray<string> = []) {
    const { db } = p;
    const state = yield* Library.load(p);
    const existing = yield* binding(db, childId);
    if (existing) return existing;
    const names = new Set([p.agent, ...aliases].map(matchName));
    const candidate = state.progress.find((step) =>
      state.drafts.some(
        (d) =>
          d.id === step.draftId &&
          !d.taskId &&
          d.reservedFor &&
          names.has(matchName(d.reservedFor)),
      ),
    );
    const slot = candidate?.slot ?? Library.firstFree(state);
    const row: Binding = {
      task_id: taskId,
      child_id: childId,
      parent_id: p.threadId,
      root: p.root,
      slot: slot ?? 0,
      round_id: candidate?.draftId ?? "",
      agent: p.agent,
      state: "reserved",
    };
    yield* preparePanel(p);
    yield* outputRoot(p, p.root);
    yield* db`INSERT INTO vibeboss_demo_reservations ${db.insert(row)}`.pipe(
      Effect.mapError(() => refuse("Unable to register the demo draft.")),
    );
    yield* Library.save(p, register(state, memberDraft(row), candidate?.waiting ?? false)).pipe(
      Effect.onError(() =>
        db`DELETE FROM vibeboss_demo_reservations WHERE task_id=${taskId}`.pipe(Effect.ignore),
      ),
    );
    return row;
  },
  (effect, p) => Library.locked(p.folder, effect),
);

interface Caller {
  id: ThreadId;
  cwd: string;
  child: boolean;
  reservation: Binding | null;
}

export const open = Effect.fn("DemoSlots.open")(
  function* (
    p: Panel,
    caller: Caller,
    options: { newRound?: boolean; agent?: string; waiting?: boolean },
  ) {
    if (caller.child && options.newRound)
      return yield* refuse("Only the parent can clear the Demo panel.");
    let state = yield* Library.load(p);
    const b = caller.reservation;
    if (options.newRound)
      state = {
        ...state,
        slots: [null, null, null],
        extraSlots: [],
        externalSlots: [],
        progress: [],
        layoutRevision: state.layoutRevision + 1,
      };
    const agent = caller.child ? undefined : options.agent?.trim();
    const draft: Library.Draft = b
      ? memberDraft(b)
      : {
          id: NodeCrypto.randomUUID(),
          authorId: caller.id,
          agent: agent || p.agent,
          hint: Library.firstFree(state),
          ...(agent ? { reservedFor: agent } : {}),
          ...(options.waiting ? { waitingOnly: true } : {}),
        };
    yield* preparePanel(p);
    const page = yield* draftPage(p, caller.cwd, draft.id);
    if (!state.drafts.some((d) => d.id === draft.id)) {
      const next = b
        ? { ...state, drafts: [...state.drafts, draft] }
        : register(state, draft, options.waiting ?? false);
      yield* Library.save(p, next);
      state = next;
    }
    const slot = state.progress.find((s) => s.draftId === draft.id)?.slot ?? null;
    return {
      slot,
      page,
      draftId: draft.id,
      ...(slot === null
        ? { message: "No display slot available. Submit as usual to the version library." }
        : {}),
    };
  },
  (effect, p) => Library.locked(p.folder, effect),
);

interface DraftRef {
  slot?: number | null;
  draftId?: string;
}

const resolveDraft = Effect.fn("DemoSlots.resolveDraft")(function* (
  state: Library.State,
  caller: Caller,
  ref: DraftRef,
) {
  if (ref.slot != null && !hint(ref.slot))
    return yield* refuse("slot must be an integer from 1 to 10.");
  const draft =
    ref.draftId !== undefined
      ? state.drafts.find((d) => d.id === ref.draftId)
      : caller.reservation
        ? memberDraft(caller.reservation)
        : state.drafts.findLast((d) => d.authorId === caller.id && d.hint === ref.slot);
  if (!draft || (caller.child && draft.authorId !== caller.id))
    return yield* refuse("Use your draftId or open a draft with demo_open.");
  return draft;
});

export const progress = Effect.fn("DemoSlots.progress")(
  function* (p: Panel, caller: Caller, ref: DraftRef & { progress: number }) {
    const state = yield* Library.load(p);
    const draft = yield* resolveDraft(state, caller, ref);
    if (ref.slot != null && ref.slot !== draft.hint && !ref.draftId)
      return yield* refuse("Use your draft's progress slot.");
    const progress = Math.min(99, Math.max(0, Math.round(ref.progress)));
    const step = state.progress.find((s) => s.draftId === draft.id);
    // Resolve ownership under the same lock as the update. A parent can report
    // progress for a child or reserve a draft for someone else.
    const saved = state.drafts.find((d) => d.id === draft.id);
    const firstOwnProgress =
      !!saved &&
      saved.authorId === caller.id &&
      !saved.reservedFor &&
      !saved.waitingOnly &&
      !saved.reportedProgress &&
      (!!saved.taskId || !step?.waiting);
    const visible = step && !Library.positions(state)[step.slot - 1];
    if (visible || firstOwnProgress) {
      yield* Library.save(p, {
        ...state,
        drafts: firstOwnProgress
          ? state.drafts.map((d) => (d === saved ? { ...d, reportedProgress: true } : d))
          : state.drafts,
        progress: visible
          ? state.progress.map((s) => (s === step ? { ...s, progress, waiting: false } : s))
          : state.progress,
      });
    }
    return { slot: visible ? step.slot : null, progress, firstOwnProgress };
  },
  (effect, p) => Library.locked(p.folder, effect),
);

export const submit = Effect.fn("DemoSlots.submit")(
  function* (
    p: Panel,
    caller: Caller,
    ref: DraftRef & { mobile?: boolean },
    workspaceFor: (authorId: string) => Effect.Effect<string, OrchestratorMcpFailure>,
  ) {
    const state = yield* Library.load(p);
    const draft = yield* resolveDraft(state, caller, ref);
    const cwd = draft.authorId === caller.id ? caller.cwd : yield* workspaceFor(draft.authorId);
    yield* preparePanel(p);
    const editable = draft.legacySlot ? null : yield* draftPage(p, cwd, draft.id);
    const result = yield* Library.submit(p, state, draft, cwd, false, ref.mobile);
    if (!result) return yield* refuse("Missing demo submission.");
    if (draft.taskId)
      yield* p.db`UPDATE vibeboss_demo_reservations SET state='submitted'
    WHERE task_id=${draft.taskId} AND parent_id=${p.threadId}`.pipe(
        Effect.catch(() => Effect.logWarning("Could not record demo submission.")),
      );
    return {
      ...result,
      draftId: draft.id,
      page: p.path.join(p.root, demoVersionPagePath(p.threadId, result.versionId)),
      draftPage: editable,
      ...(result.slot === null
        ? { message: "All 10 slots are full. Saved to the version library." }
        : {}),
    };
  },
  (effect, p) => Library.locked(p.folder, effect),
);

export const settle = Effect.fn("DemoSlots.settle")(
  function* (p: Panel, b: Binding, status: string, cwd: string | null) {
    if (!["absent", "completed", "failed", "interrupted", "cancelled"].includes(status)) return;
    const state = yield* Library.load(p);
    const draft = memberDraft(b);
    const step = state.progress.find((s) => s.draftId === draft.id);
    const progress = state.progress.filter((s) => s !== step);
    if (status === "absent") {
      if (step && state.drafts.some((d) => d.id === b.round_id))
        progress.push({ ...step, draftId: b.round_id });
      yield* Library.save(p, {
        ...state,
        progress,
        drafts: state.drafts.filter((d) => d.id !== draft.id),
      });
      yield* p.db`DELETE FROM vibeboss_demo_reservations WHERE task_id=${b.task_id}`;
      return;
    }
    let outcome = "failed";
    if (status === "completed" && cwd) {
      yield* preparePanel(p);
      const saved = yield* Effect.result(Library.submit(p, state, draft, cwd, true));
      outcome = saved._tag === "Success" ? "submitted" : "submit_failed";
    } else if ((yield* Library.versions(p)).some((v) => v.taskId === b.task_id)) {
      outcome = "submitted";
    }
    if (step && outcome !== "submitted") yield* Library.save(p, { ...state, progress });
    yield* p.db`UPDATE vibeboss_demo_reservations SET state=${outcome} WHERE task_id=${b.task_id}`;
  },
  (effect, p) => Library.locked(p.folder, effect),
);
