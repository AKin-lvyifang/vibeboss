// oxlint-disable effecttsgo/node-builtin-import -- unique IDs and same-directory atomic file replacement.
import {
  DemoLayout,
  DemoAdoption,
  DemoAnnotation,
  DemoExtraLayout,
  DemoExternalSlots,
  DemoSlot,
  VIBEBOSS_DEMO_ALL_SLOTS,
  DemoVersionId,
  VIBEBOSS_DEMO_SLOTS,
  VibeBossDemoFileStatus,
  VibeBossDemoVersion,
  demoAgentKind,
  demoVersionThumbnailPath,
  isDemoReady,
  parseDemoStatus,
  type SlotStatus,
  type VibeBossDemoArrangeInput,
  type VibeBossDemoSnapshot,
} from "@t3tools/contracts/vibebossDemo";
import { isSuperAgent } from "@t3tools/contracts/vibebossSuperAgent";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as NodeCrypto from "node:crypto";
import {
  directoryExists,
  fileError,
  pageTitle,
  preparePanel,
  refuse,
  stageSubmission,
} from "./DemoFiles.ts";
import type { Panel } from "./DemoSlots.ts";

export const locked = KeyedLock.makeUnsafe<string>().withLock;

// Only running server workers accept jobs. A database belongs to one server lifetime.
export const thumbnailWorkers = new WeakMap<
  Panel["db"],
  (panel: Panel, id: string, mobile: boolean) => void
>();
export const requestThumbnail = (panel: Panel, version: VibeBossDemoVersion) => {
  if (!version.thumbnail || version.thumbnail === "pending")
    thumbnailWorkers.get(panel.db)?.(panel, version.id, version.mobile ?? false);
};

const statusSubscribers = new Map<string, Set<Queue.Queue<void>>>();
const publishStatus = (folder: string) =>
  Effect.sync(() => {
    for (const queue of statusSubscribers.get(folder) ?? []) Queue.offerUnsafe(queue, undefined);
  });

export const statusChanges = (folder: string) =>
  Stream.unwrap(
    Effect.gen(function* () {
      const queue = yield* Queue.sliding<void>(1);
      yield* Effect.acquireRelease(
        Effect.sync(() => {
          const subscribers = statusSubscribers.get(folder) ?? new Set<Queue.Queue<void>>();
          subscribers.add(queue);
          statusSubscribers.set(folder, subscribers);
          return subscribers;
        }),
        (subscribers) =>
          Effect.sync(() => {
            subscribers.delete(queue);
            if (subscribers.size === 0) statusSubscribers.delete(folder);
          }),
      );
      // The tick emits immediately and also picks up direct filesystem edits from outside the server.
      return Stream.merge(Stream.tick("15 seconds"), Stream.fromQueue(queue));
    }),
  );

const Slot = DemoSlot;
const Draft = Schema.Struct({
  id: Schema.String,
  authorId: Schema.String,
  agent: Schema.String,
  hint: Schema.NullOr(Slot),
  taskId: Schema.optionalKey(Schema.String),
  reservedFor: Schema.optionalKey(Schema.String),
  waitingOnly: Schema.optionalKey(Schema.Boolean),
  reportedProgress: Schema.optionalKey(Schema.Boolean),
  legacySlot: Schema.optionalKey(Slot),
});
export type Draft = typeof Draft.Type;
const Progress = Schema.Struct({
  draftId: Schema.String,
  slot: Slot,
  progress: Schema.Number,
  waiting: Schema.Boolean,
});
const PanelState = Schema.Struct({
  migrated: Schema.Literal(true),
  layoutRevision: Schema.Int,
  libraryRevision: Schema.Int,
  slots: DemoLayout,
  extraSlots: DemoExtraLayout.pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
  externalSlots: DemoExternalSlots.pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
  metadataRevision: Schema.optionalKey(Schema.Int),
  adoptions: Schema.Array(DemoAdoption).pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
  annotations: Schema.Array(DemoAnnotation).pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
  drafts: Schema.Array(Draft),
  progress: Schema.Array(Progress),
});
export type State = typeof PanelState.Type;
const Meta = Schema.Struct({
  ...VibeBossDemoVersion.fields,
  order: Schema.Int,
  taskId: Schema.optionalKey(Schema.String),
  migratedFrom: Schema.optionalKey(Schema.String),
});
type Meta = typeof Meta.Type;
const decodeMeta = Schema.decodeUnknownEffect(Schema.fromJsonString(Meta));
const decodePanel = Schema.decodeUnknownEffect(Schema.fromJsonString(PanelState));
const encodePanel = Schema.encodeEffect(Schema.fromJsonString(PanelState));
const encodeMeta = Schema.encodeEffect(Schema.fromJsonString(Meta));
const validId = Schema.is(DemoVersionId);
const validLayout = Schema.is(DemoLayout);
const validExtra = Schema.is(DemoExtraLayout);
const validExternal = Schema.is(DemoExternalSlots);
export const positions = (state: State) => [...state.slots, ...state.extraSlots];
export const firstFree = (state: State) => {
  const ids = positions(state);
  return (
    VIBEBOSS_DEMO_ALL_SLOTS.find(
      (slot) =>
        !ids[slot - 1] &&
        !state.externalSlots.some((r) => r.slot === slot) &&
        !state.progress.some((step) => step.slot === slot),
    ) ?? null
  );
};
const split = (ids: ReadonlyArray<string | null>) => ({
  slots: [ids[0]!, ids[1]!, ids[2]!] as const,
  extraSlots: ids.slice(3),
});
const empty: State = {
  migrated: true,
  layoutRevision: 0,
  libraryRevision: 0,
  slots: [null, null, null],
  extraSlots: [],
  externalSlots: [],
  metadataRevision: 0,
  adoptions: [],
  annotations: [],
  drafts: [],
  progress: [],
};

export const save = Effect.fn("DemoLibrary.save")(function* (p: Panel, state: State) {
  const file = p.path.join(p.folder, "panel.json");
  const temp = file + "." + NodeCrypto.randomUUID() + ".tmp";
  yield* p.fs.writeFileString(temp, (yield* encodePanel(state)) + "\n", { flag: "wx" }).pipe(
    Effect.andThen(p.fs.rename(temp, file)),
    Effect.onError(() => p.fs.remove(temp, { force: true }).pipe(Effect.ignore)),
    Effect.andThen(publishStatus(p.folder)),
  );
}, Effect.mapError(fileError));

export const readMeta = Effect.fn("DemoLibrary.readMeta")(function* (p: Panel, id: string) {
  const dir = p.path.join(p.folder, "versions", id);
  if (!validId(id) || !(yield* directoryExists(p, dir)))
    return yield* refuse("Unknown demo version.");
  const file = p.path.join(dir, "meta.json");
  if ((yield* p.fs.lstat(file)).type !== "File") return yield* refuse("Invalid version metadata.");
  const meta = yield* decodeMeta(yield* p.fs.readFileString(file));
  if (meta.id !== id) return yield* refuse("Invalid version metadata.");
  // Derive paths from the current panel, including for old versions with only thumb.png.
  const { thumbnailPath: _light, darkThumbnailPath, ...version } = meta;
  const ready = meta.thumbnail === "ready";
  return {
    ...version,
    ...(ready ? { thumbnailPath: demoVersionThumbnailPath(p.threadId, id) } : {}),
    ...(ready && darkThumbnailPath
      ? { darkThumbnailPath: demoVersionThumbnailPath(p.threadId, id, "dark") }
      : {}),
  };
}, Effect.mapError(fileError));

export const versions = Effect.fn("DemoLibrary.versions")(function* (p: Panel) {
  const dir = p.path.join(p.folder, "versions");
  if (!(yield* directoryExists(p, dir))) return [];
  const ids = (yield* p.fs.readDirectory(dir)).filter(validId);
  const items = yield* Effect.forEach(ids, (id) => readMeta(p, id), { concurrency: 4 });
  return items.sort((a, b) => b.order - a.order);
}, Effect.mapError(fileError));

export const updateMeta = Effect.fn("DemoLibrary.updateMeta")(function* (p: Panel, meta: Meta) {
  const file = p.path.join(p.folder, "versions", meta.id, "meta.json");
  const temp = file + "." + NodeCrypto.randomUUID() + ".tmp";
  yield* p.fs.writeFileString(temp, (yield* encodeMeta(meta)) + "\n", { flag: "wx" }).pipe(
    Effect.andThen(p.fs.rename(temp, file)),
    Effect.onError(() => p.fs.remove(temp, { force: true }).pipe(Effect.ignore)),
  );
}, Effect.mapError(fileError));

// Pre-library imports may have an agent name but no author thread.
const authorKey = (v: Pick<Meta, "agent" | "authorId">) =>
  v.authorId === null ? "agent:" + v.agent : "thread:" + v.authorId;
const nextNumber = (items: readonly Meta[]) =>
  items.reduce((n, v) => Math.max(n, v.draftNumber ?? 0), 0) + 1;
const numberLegacyDrafts = Effect.fn("DemoLibrary.numberLegacyDrafts")(function* (p: Panel) {
  const items = yield* versions(p);
  const numbers = new Map<string, number>();
  for (const v of items) if (v.draftNumber) numbers.set(authorKey(v), v.draftNumber);
  let next = nextNumber(items);
  for (const v of items.reverse()) {
    if (v.draftNumber) continue;
    const draftNumber = numbers.get(authorKey(v)) ?? next++;
    numbers.set(authorKey(v), draftNumber);
    yield* updateMeta(p, { ...v, draftNumber });
  }
});

const archive = Effect.fn("DemoLibrary.archive")(
  function* (
    p: Panel,
    source: Parameters<typeof stageSubmission>[1],
    author: Pick<Meta, "agent" | "authorId" | "taskId" | "migratedFrom" | "taskCardId">,
    items: readonly Meta[],
    order: number,
    options?: {
      title?: string | null;
      submittedAt?: string | undefined;
      mobile?: boolean | undefined;
    },
  ) {
    const { directory, html } = yield* stageSubmission(p, source);
    const previous = items.find((v) => authorKey(v) === authorKey(author));
    const id = NodeCrypto.randomUUID();
    const version: Meta = {
      ...author,
      id,
      order,
      agentKind: demoAgentKind(author.agent),
      title: options?.title ?? pageTitle(html),
      submittedAt: options?.submittedAt ?? DateTime.formatIso(yield* DateTime.now),
      seq: (author.authorId === null ? 0 : (previous?.seq ?? 0)) + 1,
      draftNumber: previous?.draftNumber ?? nextNumber(items),
      mobile: options?.mobile ?? previous?.mobile ?? false,
      thumbnail: "pending",
    };
    yield* p.fs.writeFileString(
      p.path.join(directory, "meta.json"),
      (yield* encodeMeta(version)) + "\n",
      { flag: "wx" },
    );
    yield* p.fs.rename(directory, p.path.join(p.folder, "versions", id));
    return version;
  },
  Effect.scoped,
  Effect.mapError(fileError),
);

const oldTask = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      taskId: VibeBossDemoFileStatus.fields.taskId,
      reservedFor: VibeBossDemoFileStatus.fields.reservedFor,
    }),
  ),
);
const legacy = Effect.fn("DemoLibrary.legacy")(function* (p: Panel, base: string, slot: number) {
  const dir = p.path.join(base, String(slot));
  if (!(yield* directoryExists(p, dir))) return null;
  const file = p.path.join(dir, "status.json");
  if (!(yield* p.fs.exists(file))) return null;
  const info = yield* p.fs.lstat(file);
  if (info.type !== "File") return yield* refuse("Invalid demo status.");
  const text = yield* p.fs.readFileString(file);
  const status = parseDemoStatus(text, NodeCrypto.createHash("sha256").update(text).digest("hex"));
  if (!status) return yield* refuse("Invalid demo status.");
  return {
    dir,
    status,
    submittedAt: Option.getOrUndefined(info.mtime)?.toISOString(),
    ...Option.getOrUndefined(oldTask(text)),
  };
}, Effect.mapError(fileError));

export const legacySnapshot = Effect.fn("DemoLibrary.legacySnapshot")(
  function* (p: Panel, previous: VibeBossDemoSnapshot) {
    if (yield* p.fs.exists(p.path.join(p.folder, "panel.json"))) return previous;
    const slots: Array<VibeBossDemoSnapshot["slots"][number]> = [];
    for (const slot of VIBEBOSS_DEMO_SLOTS) {
      const status = yield* legacy(p, p.folder, slot).pipe(
        Effect.map((item) => item?.status),
        Effect.orElseSucceed(() => previous.slots.find((item) => item.slot === slot)?.status),
      );
      if (status) slots.push({ slot, status });
    }
    return { slots };
  },
  Effect.orElseSucceed(() => ({ slots: [] })),
);

const migrate = Effect.fn("DemoLibrary.migrate")(function* (p: Panel, history: string) {
  yield* preparePanel(p);
  const items = yield* versions(p);
  const slots: [...DemoLayout] = [null, null, null];
  const drafts: Draft[] = [];
  const progress: Array<typeof Progress.Type> = [];
  for (const base of [history, p.folder]) {
    if (!(yield* directoryExists(p, base))) continue;
    for (const slot of VIBEBOSS_DEMO_SLOTS) {
      const item = yield* legacy(p, base, slot);
      if (!item) continue;
      const { taskId, status, dir } = item;
      const [binding] = taskId
        ? yield* p.db<{ child_id: string }>`SELECT child_id FROM vibeboss_demo_reservations
        WHERE task_id=${taskId} AND parent_id=${p.threadId}`
        : [];
      const authorId = binding?.child_id ?? null;
      if (isDemoReady(status)) {
        const migratedFrom = (base === history ? "history/" : "current/") + slot;
        let version = items.find((v) => v.migratedFrom === migratedFrom);
        if (!version) {
          version = yield* archive(
            p,
            { legacyDirectory: dir },
            { authorId, agent: status.agent, migratedFrom, ...(taskId ? { taskId } : {}) },
            items,
            items.length + 1,
            { title: status.title, submittedAt: item.submittedAt },
          );
          items.unshift(version);
        }
        if (base === p.folder) slots[slot - 1] = version.id;
      } else if (base === p.folder) {
        const id = taskId ?? NodeCrypto.randomUUID();
        drafts.push({
          id,
          authorId: authorId ?? p.threadId,
          agent: status.agent,
          hint: slot,
          ...(taskId ? { taskId } : { legacySlot: slot }),
          ...(item.reservedFor ? { reservedFor: item.reservedFor } : {}),
        });
        if (!status.failed)
          progress.push({ slot, draftId: id, progress: status.progress, waiting: status.waiting });
      }
    }
  }
  const state: State = {
    ...empty,
    slots,
    drafts,
    progress,
    libraryRevision: items.length,
    layoutRevision: slots.some(Boolean) ? 1 : 0,
  };
  yield* save(p, state);
  return state;
}, Effect.mapError(fileError));

export const load = Effect.fn("DemoLibrary.load")(function* (p: Panel) {
  const { path, fs, folder } = p;
  const base = path.join(p.root, ".vibeboss");
  if (!(yield* directoryExists(p, base))) return empty;
  const current =
    (yield* directoryExists(p, path.dirname(folder))) && (yield* directoryExists(p, folder));
  const file = path.join(folder, "panel.json");
  if (current && (yield* fs.exists(file))) {
    if ((yield* fs.lstat(file)).type !== "File") return yield* refuse("Invalid demo panel.");
    const state = yield* decodePanel(yield* fs.readFileString(file));
    const dir = path.join(folder, "versions");
    if (!(yield* directoryExists(p, dir))) return yield* refuse("Missing demo library.");
    // A crash between publishing a directory and replacing panel.json leaves one complete version.
    const count = (yield* fs.readDirectory(dir)).filter(validId).length;
    if (count > state.libraryRevision || state.metadataRevision === undefined) {
      if (state.metadataRevision === undefined) yield* numberLegacyDrafts(p);
      const recovered = {
        ...state,
        libraryRevision: Math.max(count, state.libraryRevision),
        metadataRevision: state.metadataRevision ?? 0,
      };
      yield* save(p, recovered);
      return recovered;
    }
    return state;
  }
  const history = path.join(base, "demo-history", path.basename(folder));
  const historic =
    (yield* directoryExists(p, path.dirname(history))) && (yield* directoryExists(p, history));
  return current || historic ? yield* migrate(p, history) : empty;
}, Effect.mapError(fileError));

export const snapshot = Effect.fn("DemoLibrary.snapshot")(function* (p: Panel, state: State) {
  const statuses: SlotStatus[] = [];
  const ids = positions(state);
  for (const slot of VIBEBOSS_DEMO_ALL_SLOTS.slice(0, ids.length)) {
    const id = ids[slot - 1];
    if (id) {
      const v = yield* readMeta(p, id);
      requestThumbnail(p, v);
      statuses.push({
        slot,
        versionId: id,
        authorId: v.authorId,
        seq: v.seq,
        ...(v.draftNumber ? { draftNumber: v.draftNumber } : {}),
        ...(v.mobile !== undefined ? { mobile: v.mobile } : {}),
        ...(v.thumbnail ? { thumbnail: v.thumbnail } : {}),
        ...(v.thumbnailPath ? { thumbnailPath: v.thumbnailPath } : {}),
        ...(v.darkThumbnailPath ? { darkThumbnailPath: v.darkThumbnailPath } : {}),
        ...(v.taskCardId ? { taskCardId: v.taskCardId } : {}),
        status: {
          agent: v.agent,
          agentKind: v.agentKind,
          title: v.title,
          progress: 100,
          waiting: false,
          failed: false,
          version: id,
        },
      });
      continue;
    }
    const step = state.progress.find((s) => s.slot === slot);
    const draft = step && state.drafts.find((d) => d.id === step.draftId);
    if (step && draft)
      statuses.push({
        slot,
        versionId: null,
        authorId: draft.authorId,
        status: {
          agent: draft.agent,
          agentKind: demoAgentKind(draft.agent),
          title: null,
          progress: step.progress,
          waiting: step.waiting,
          failed: false,
          version: `${step.draftId}:${step.progress}:${step.waiting}`,
        },
      });
  }
  return {
    slots: statuses.filter((s): s is VibeBossDemoSnapshot["slots"][number] => s.slot <= 3),
    extraSlots: statuses.filter(
      (s): s is NonNullable<VibeBossDemoSnapshot["extraSlots"]>[number] => s.slot > 3,
    ),
    slotCount: ids.length,
    externalSlots: state.externalSlots,
    metadataRevision: state.metadataRevision ?? 0,
    adoptions: state.adoptions,
    annotations: state.annotations,
    layoutRevision: state.layoutRevision,
    libraryRevision: state.libraryRevision,
    versionCount: state.libraryRevision,
  };
});

export const arrange = Effect.fn("DemoLibrary.arrange")(
  function* (p: Panel, input: VibeBossDemoArrangeInput) {
    const state = yield* load(p);
    if (state.layoutRevision !== input.expectedLayoutRevision)
      return { status: "conflict" as const, snapshot: yield* snapshot(p, state) };
    const { slots, removedSlot } = input;
    // Old clients edit only the visible three. Picking a hidden version moves it forward.
    const extraSlots =
      input.extraSlots ?? state.extraSlots.map((id) => (slots.includes(id) ? null : id));
    const externalSlots =
      input.externalSlots ?? state.externalSlots.filter((r) => !slots[r.slot - 1]);
    const ids = [...slots, ...extraSlots];
    const local = ids.filter((id) => id !== null);
    const external = new Set(externalSlots.map((r) => r.slot));
    const refs = new Set(
      externalSlots.map((r) => JSON.stringify([r.environmentId, r.threadId, r.versionId])),
    );
    if (
      p.threadId !== input.threadId ||
      !validLayout(slots) ||
      !validExtra(extraSlots) ||
      !validExternal(externalSlots) ||
      new Set(local).size !== local.length ||
      refs.size !== externalSlots.length ||
      external.size !== externalSlots.length ||
      externalSlots.some((r) => ids[r.slot - 1] !== null)
    )
      return yield* refuse("Invalid demo layout.");
    const progress: Array<typeof Progress.Type> = [];
    for (const step of state.progress) {
      if (step.slot === removedSlot) continue;
      const shift =
        removedSlot && step.slot > removedSlot && ids.length < 3 + state.extraSlots.length;
      const slot = VIBEBOSS_DEMO_ALL_SLOTS[step.slot - (shift ? 2 : 1)];
      if (slot && ids[slot - 1] === null && !external.has(slot)) progress.push({ ...step, slot });
    }
    const next = {
      ...state,
      slots,
      extraSlots,
      externalSlots,
      progress,
      layoutRevision: state.layoutRevision + 1,
    };
    // Resolve every ID from this thread before publishing any change.
    const result = yield* snapshot(p, next);
    yield* preparePanel(p);
    yield* save(p, next);
    return { status: "applied" as const, snapshot: result };
  },
  (effect, p) => locked(p.folder, effect),
);

const cardForDraft = Effect.fn("DemoLibrary.cardForDraft")(
  function* (p: Panel, draft: Draft, previous: Meta | undefined) {
    if (isSuperAgent({ threadId: draft.authorId })) return;
    const db = p.db;
    const candidates = yield* db<{ id: string; member: number }>`
      SELECT c.id, EXISTS (
        SELECT 1 FROM vibeboss_task_card_threads t
        WHERE t.card_id=c.id AND t.role!='lead'
          AND (t.thread_id=${draft.authorId} OR t.task_id=${draft.taskId ?? null})
      ) AS member FROM vibeboss_task_cards c
      WHERE c.lead_thread_id=${p.threadId} AND c.stage IN ('active','waiting')`;
    const bound = candidates.filter((c) => c.member);
    if (bound.length === 1) return bound[0]?.id;
    if (previous?.taskCardId && candidates.some((c) => c.id === previous.taskCardId))
      return previous.taskCardId;
    return candidates.length === 1 ? candidates[0]?.id : undefined;
  },
  Effect.catch((cause) =>
    Effect.logWarning("Could not associate Demo with a task card", cause).pipe(
      Effect.as(undefined),
    ),
  ),
);

export const versionsForCard = Effect.fn("DemoLibrary.versionsForCard")(
  function* (p: Panel, cardId: string, excludeAuthor?: string) {
    const state = yield* load(p);
    const ids = positions(state).filter((id): id is string => id !== null);
    const visible = yield* Effect.forEach(ids, (id) => readMeta(p, id));
    const choices = visible.filter(
      (v) =>
        v.authorId !== excludeAuthor &&
        ((!excludeAuthor && !v.taskCardId) || v.taskCardId === cardId) &&
        !visible.some((other) => authorKey(other) === authorKey(v) && other.order > v.order),
    );
    const unassigned = choices.filter((v) => !v.taskCardId);
    for (const v of unassigned) yield* updateMeta(p, { ...v, taskCardId: cardId });
    if (unassigned.length)
      yield* save(p, { ...state, metadataRevision: (state.metadataRevision ?? 0) + 1 });
    return choices.map((v) => {
      const draftNumber = v.draftNumber ?? v.order;
      return { threadId: p.threadId, versionId: v.id, label: `第 ${draftNumber} 稿`, draftNumber };
    });
  },
  (effect, p) => locked(p.folder, effect),
);

export const submit = Effect.fn("DemoLibrary.submit")(function* (
  p: Panel,
  state: State,
  draft: Draft,
  cwd: string,
  automatic = false,
  mobile?: boolean,
) {
  const items = yield* versions(p);
  if (automatic && draft.taskId && items.some((item) => item.taskId === draft.taskId)) return null;
  const previous = items.find((item) => item.authorId === draft.authorId);
  const { authorId, agent, taskId } = draft;
  const taskCardId = yield* cardForDraft(p, draft, previous);
  const source = draft.legacySlot
    ? { legacyDirectory: p.path.join(p.folder, String(draft.legacySlot)) }
    : { cwd, draftId: draft.id };
  const version = yield* archive(
    p,
    source,
    { authorId, agent, ...(taskId ? { taskId } : {}), ...(taskCardId ? { taskCardId } : {}) },
    items,
    state.libraryRevision + 1,
    { mobile },
  );
  const ids = positions(state);
  const prior = previous ? ids.indexOf(previous.id) : -1;
  const own = state.progress.find((step) => step.draftId === draft.id);
  // An older draft resubmitted after a reset can replace the new round’s progress as before.
  const slot =
    VIBEBOSS_DEMO_ALL_SLOTS[prior] ??
    own?.slot ??
    firstFree(previous ? { ...state, progress: [] } : state);
  if (slot) ids[slot - 1] = version.id;
  yield* save(p, {
    ...state,
    ...split(ids),
    libraryRevision: version.order,
    layoutRevision: state.layoutRevision + (slot ? 1 : 0),
    drafts: draft.legacySlot ? state.drafts.filter((d) => d.id !== draft.id) : state.drafts,
    progress: state.progress.filter((step) => step.draftId !== draft.id && step.slot !== slot),
  });
  requestThumbnail(p, version);
  return { versionId: version.id, seq: version.seq, slot };
});
