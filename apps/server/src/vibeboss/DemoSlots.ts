// oxlint-disable effecttsgo/node-builtin-import -- stable cross-platform output names and temporary files.
import {
  demoAgentKind,
  demoFolderPath,
  demoPagePath,
  demoStatusPath,
  OrchestratorMcpFailure,
  VIBEBOSS_DEMO_SLOTS,
  VibeBossDemoFileStatus,
  type NodeId,
  type ThreadId,
  type ServerProvider,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import type * as SqlClient from "effect/sql/SqlClient";
import * as NodeCrypto from "node:crypto";
import { demoInstructions } from "./TastePrompts.ts";
import { isWithinRoot } from "../workspace/KnownWorkspaces.ts";

export const refuse = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });

export const locked = KeyedLock.makeUnsafe<string>().withLock;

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

export function agentName(provider: ServerProvider | undefined, fallback: string) {
  return !provider
    ? fallback
    : ["claudeAgent", "codex", "antigravity"].includes(provider.driver)
      ? provider.driver
      : (provider.displayName ?? provider.driver);
}
export interface Panel {
  root: string;
  threadId: string;
  folder: string;
  agent: string;
  fs: FileSystem.FileSystem;
  path: Path.Path;
}
export const panelAt = (
  root: string,
  threadId: string,
  agent: string,
  fs: FileSystem.FileSystem,
  path: Path.Path,
): Panel => ({
  root,
  threadId,
  fs,
  path,
  agent,
  folder: path.resolve(root, demoFolderPath(threadId)),
});
const statusJson = Schema.fromJsonString(VibeBossDemoFileStatus);
const decodeStatus = Schema.decodeUnknownOption(statusJson);
const encodeStatus = Schema.encodeEffect(statusJson);

const ENTITIES = new Map([
  ["amp", "&"],
  ["lt", "<"],
  ["gt", ">"],
  ["quot", '"'],
  ["apos", "'"],
  ["nbsp", " "],
]);

const decodeEntity = (entity: string, name: string) => {
  const code = /^#x([0-9a-f]+)$/i.exec(name)?.[1] ?? /^#(\d+)$/.exec(name)?.[1];
  if (code === undefined) return ENTITIES.get(name) ?? entity;
  const point = Number.parseInt(code, name[1] === "x" || name[1] === "X" ? 16 : 10);
  return point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : entity;
};

export function pageTitle(html: string): string | null {
  // The page's own title sits in its head; inline SVG icons in the body carry titles too.
  const head = html.replace(/<!--[\s\S]*?-->/g, "").split(/<body[\s>]/i)[0] ?? "";
  const raw = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(head)?.[1];
  if (raw === undefined) return null;
  const title = raw
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, decodeEntity)
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120);
  return title === "" ? null : title;
}

const fileError = (error: { readonly message: string }) =>
  refuse(`Could not read or write the demo files: ${error.message}`);

const statusFile = (panel: Panel, slot: number) =>
  panel.path.resolve(panel.root, demoStatusPath(panel.threadId, slot));
const pageFile = (panel: Panel, slot: number) =>
  panel.path.resolve(panel.root, demoPagePath(panel.threadId, slot));

export const readStatus = Effect.fn("DemoPanel.readStatus")(function* (panel: Panel, slot: number) {
  const file = statusFile(panel, slot);
  if (!(yield* panel.fs.exists(file))) return null;
  return Option.getOrNull(decodeStatus(yield* panel.fs.readFileString(file)));
}, Effect.mapError(fileError));

export const writeStatus = Effect.fn("DemoPanel.writeStatus")(function* (
  panel: Panel,
  slot: number,
  status: VibeBossDemoFileStatus,
) {
  yield* panel.fs.makeDirectory(panel.path.dirname(statusFile(panel, slot)), { recursive: true });
  const file = statusFile(panel, slot);
  const tmp = file + "." + NodeCrypto.randomUUID() + ".tmp";
  yield* panel.fs.writeFileString(tmp, `${yield* encodeStatus(status)}\n`).pipe(
    Effect.andThen(panel.fs.rename(tmp, file)),
    Effect.onError(() => panel.fs.remove(tmp, { force: true }).pipe(Effect.ignore)),
    Effect.andThen(publishStatus(panel.folder)),
  );
}, Effect.mapError(fileError));

export const releaseSlot = Effect.fn("DemoPanel.releaseSlot")(function* (
  panel: Panel,
  slot: number,
  status: VibeBossDemoFileStatus,
) {
  if (status.reservedFor) {
    const { taskId: _taskId, roundId: _roundId, ...original } = status;
    return yield* writeStatus(panel, slot, original);
  }
  yield* panel.fs.remove(panel.path.join(panel.folder, String(slot)), {
    recursive: true,
    force: true,
  });
  yield* publishStatus(panel.folder);
});

export const openedSlot = Effect.fn("DemoPanel.openedSlot")(function* (panel: Panel, slot: number) {
  if (!(VIBEBOSS_DEMO_SLOTS as ReadonlyArray<number>).includes(slot)) {
    return yield* refuse("slot must be 1, 2 or 3.");
  }
  const status = yield* readStatus(panel, slot);
  if (status === null) return yield* refuse(`Slot ${slot} is not open. Call demo_open first.`);
  return status;
});

export function slotAssignment(status: VibeBossDemoFileStatus) {
  return {
    agent: status.agent,
    ...(status.reservedFor ? { reservedFor: status.reservedFor } : {}),
    ...(status.taskId ? { taskId: status.taskId } : {}),
    ...(status.roundId ? { roundId: status.roundId } : {}),
  };
}

export const open = Effect.fn("DemoSlots.open")(function* (
  p: Panel,
  options: {
    newRound?: boolean | undefined;
    agent?: string | undefined;
    child?: boolean;
    waiting?: boolean | undefined;
    taskId?: string;
  },
) {
  const ignore = p.path.join(p.root, ".vibeboss/demo/.gitignore");
  if (options.newRound)
    yield* p.fs.remove(p.folder, { recursive: true, force: true }).pipe(Effect.mapError(fileError));
  yield* p.fs.makeDirectory(p.folder, { recursive: true }).pipe(Effect.mapError(fileError));
  if (!(yield* p.fs.exists(ignore).pipe(Effect.mapError(fileError))))
    yield* p.fs.writeFileString(ignore, "*\n").pipe(Effect.mapError(fileError));
  for (const slot of VIBEBOSS_DEMO_SLOTS) {
    const prev = yield* readStatus(p, slot);
    if (options.taskId && prev?.taskId === options.taskId && prev.roundId)
      return { slot, page: pageFile(p, slot), roundId: prev.roundId };
    if (prev) continue;
    const roundId = NodeCrypto.randomUUID();
    yield* writeStatus(p, slot, {
      agent: options.agent || p.agent,
      ...(!options.child && options.agent?.trim() ? { reservedFor: options.agent.trim() } : {}),
      progress: 0,
      revision: roundId,
      ...(options.waiting ? { waiting: true } : {}),
      ...(options.taskId ? { taskId: options.taskId, roundId } : {}),
    });
    return { slot, page: pageFile(p, slot), roundId };
  }
  return null;
});
export const submit = Effect.fn("DemoSlots.submit")(function* (
  p: Panel,
  slot: number,
  source?: { cwd: string; file: string },
) {
  const status = yield* openedSlot(p, slot),
    page = pageFile(p, slot);
  let target = page;
  if (source) {
    const root = yield* p.fs.realPath(source.cwd).pipe(Effect.mapError(fileError));
    target = yield* p.fs.realPath(p.path.join(root, source.file)).pipe(Effect.mapError(fileError));
    if (!isWithinRoot(p.path, target, root) || target !== p.path.join(root, source.file))
      return yield* refuse("Invalid demo output path.");
  }
  const info = yield* p.fs.stat(target).pipe(Effect.mapError(fileError));
  if (info.type !== "File" || Number(info.size) > 10_000_000)
    return yield* refuse("A demo must be one HTML file under 10 MB.");
  const html = yield* p.fs.readFileString(target).pipe(Effect.mapError(fileError));
  if (!html.trim()) return yield* refuse("The demo page is empty.");
  if (source) {
    const tmp = page + "." + NodeCrypto.randomUUID() + ".tmp";
    yield* p.fs
      .writeFileString(tmp, html, { flag: "wx" })
      .pipe(Effect.andThen(p.fs.rename(tmp, page)), Effect.mapError(fileError));
  }
  const title = pageTitle(html);
  yield* writeStatus(p, slot, {
    ...slotAssignment(status),
    progress: 100,
    revision: NodeCrypto.randomUUID(),
    ...(title ? { title } : {}),
    ...(!status.waiting ? {} : { waiting: false }),
  });
  return { slot, page };
});
export const taskInstructions = (id: string, separator: string) =>
  demoInstructions(outputFile(id, separator));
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
export function outputFile(id: string, separator = "/") {
  // IdAllocator uses encodeURIComponent for each part; percent escapes are literal filename characters.
  const filename = separator === "\\" ? id.replaceAll("%", "%25").replaceAll(":", "%3A") : id;
  const stem =
    filename.length <= 250 && /^[a-zA-Z0-9._~%!'():-]+$/.test(filename)
      ? filename
      : NodeCrypto.createHash("sha256").update(id).digest("hex");
  return ".vibeboss/demo-out/" + stem + ".html";
}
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

export const reserve = Effect.fn("DemoSlots.reserve")(function* (
  db: SqlClient.SqlClient,
  p: Panel,
  taskId: NodeId,
  childId: ThreadId,
  parentId: ThreadId,
  aliases: ReadonlyArray<string> = [],
) {
  return yield* locked(
    p.folder,
    Effect.gen(function* () {
      const existing = yield* binding(db, childId);
      if (existing) return existing;
      const names = new Set([p.agent, ...aliases].map(matchName));
      let candidate: { slot: number; status: VibeBossDemoFileStatus } | undefined;
      let opened: { slot: number; roundId: string } | null = null;
      for (const slot of VIBEBOSS_DEMO_SLOTS) {
        const prev = yield* readStatus(p, slot);
        if (prev?.taskId === taskId && prev.roundId) {
          opened = { slot, roundId: prev.roundId };
          break;
        }
        if (
          !candidate &&
          prev?.reservedFor &&
          !prev.taskId &&
          prev.progress < 100 &&
          names.has(matchName(prev.reservedFor))
        ) {
          candidate = { slot, status: prev };
        }
      }
      if (!opened && candidate) {
        const roundId = NodeCrypto.randomUUID();
        yield* writeStatus(p, candidate.slot, { ...candidate.status, taskId, roundId });
        opened = { slot: candidate.slot, roundId };
      }
      opened ??= yield* open(p, { taskId });
      const row: Binding = {
        task_id: taskId,
        child_id: childId,
        parent_id: parentId,
        root: p.root,
        slot: opened?.slot ?? 0,
        round_id: opened?.roundId ?? "",
        agent: p.agent,
        state: opened ? "reserved" : "full",
      };
      yield* db`INSERT INTO vibeboss_demo_reservations ${db.insert(row)}`.pipe(
        Effect.onError(() =>
          Effect.gen(function* () {
            if (!opened) return;
            const current = yield* readStatus(p, opened.slot);
            if (current?.taskId === taskId && current.roundId === opened.roundId)
              yield* releaseSlot(p, opened.slot, current);
          }).pipe(Effect.ignore),
        ),
        Effect.mapError(() => refuse("Unable to reserve the demo slot.")),
      );
      return row;
    }),
  );
});
export const owns = Effect.fn("DemoSlots.owns")(function* (panel: Panel, b: Binding, slot: number) {
  const status = yield* readStatus(panel, slot);
  if (
    !status ||
    !b.slot ||
    b.slot !== slot ||
    b.task_id !== status.taskId ||
    b.round_id !== status.roundId ||
    b.state === "failed"
  )
    return yield* refuse("This demo slot is no longer assigned to this task.");
  return status;
});
