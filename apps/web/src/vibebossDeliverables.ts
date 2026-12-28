// VibeBoss: which files count as a thread's deliverables, and which team member a delegated child
// thread belongs to. Pure, so the details panel and its tests share one definition.
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2Subagent } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";

export type DeliverableKind = "page" | "document" | "image" | "media" | "package";

const KIND_BY_EXTENSION: Readonly<Record<string, DeliverableKind>> = {
  html: "page",
  htm: "page",
  md: "document",
  pdf: "document",
  docx: "document",
  pptx: "document",
  xlsx: "document",
  csv: "document",
  png: "image",
  jpg: "image",
  jpeg: "image",
  webp: "image",
  gif: "image",
  svg: "image",
  mp4: "media",
  mov: "media",
  mp3: "media",
  wav: "media",
  dmg: "package",
  exe: "package",
  pkg: "package",
  zip: "package",
  apk: "package",
};

// Code and build folders hold assets and generated files, not things handed to a person.
const SOURCE_SEGMENTS = new Set([
  "src",
  "public",
  "app",
  "apps",
  "packages",
  "lib",
  "node_modules",
  "dist",
  "build",
  "test",
  "tests",
  "__tests__",
]);

// Rule, memory and project boilerplate files are written for agents or tooling.
const AGENT_FILES = new Set([
  "agents.md",
  "claude.md",
  "gemini.md",
  "soul.md",
  "memory.md",
  "readme.md",
  "changelog.md",
  "license.md",
  "contributing.md",
  "security.md",
]);

function segmentsOf(path: string): ReadonlyArray<string> {
  return path.split(/[\\/]+/).filter((segment) => segment !== "");
}

export function deliverableKind(path: string): DeliverableKind | null {
  const name = segmentsOf(path).at(-1) ?? "";
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return null;
  return KIND_BY_EXTENSION[name.slice(dot + 1).toLowerCase()] ?? null;
}

/**
 * A file the agent named in its reply counts when its type is one a person opens; a file it only
 * created must also live outside code folders.
 */
export function isDeliverable(path: string, source: "mentioned" | "created"): boolean {
  if (deliverableKind(path) === null) return false;
  const segments = segmentsOf(path);
  const name = (segments.at(-1) ?? "").toLowerCase();
  if (AGENT_FILES.has(name)) return false;
  if (segments.some((segment) => segment.startsWith(".") && segment !== "." && segment !== ".."))
    return false;
  if (source === "created" && segments.slice(0, -1).some((segment) => SOURCE_SEGMENTS.has(segment)))
    return false;
  return true;
}

export interface TeamMember {
  readonly id: string;
  readonly name: string;
  readonly providerInstanceId: string;
  readonly model: string;
}

const TITLE_PREFIX = /^\s*@([\p{L}\p{N}_-]+)\s*[：:]\s*/u;

/**
 * The lead titles each delegation "@name：task". Without that prefix, a member whose agent and
 * model match is the next best guess, then the only member on that agent.
 */
export function memberForDelegation(
  delegation: {
    readonly title: string | null;
    readonly providerInstanceId: string | null;
    readonly model: string | null;
  },
  members: ReadonlyArray<TeamMember>,
): { readonly member: TeamMember | null; readonly title: string } {
  const title = delegation.title ?? "";
  const prefix = TITLE_PREFIX.exec(title);
  if (prefix) {
    const named = members.find((member) => member.name === prefix[1]);
    if (named) return { member: named, title: title.slice(prefix[0].length) };
  }
  const sameAgent = members.filter(
    (member) => member.providerInstanceId === delegation.providerInstanceId,
  );
  const sameModel =
    delegation.model === null
      ? []
      : sameAgent.filter((member) => member.model.trim() === delegation.model);
  const member =
    sameModel.length === 1 ? sameModel[0]! : sameAgent.length === 1 ? sameAgent[0]! : null;
  return { member, title };
}

type RoundRecord = Pick<OrchestrationV2Subagent, "id" | "status" | "startedAt" | "updatedAt">;
type NoteRecord = Pick<OrchestrationV2Subagent, "prompt" | "brief" | "promptOmitted">;

export interface DelegatedChild<Round> {
  readonly childThreadId: ThreadId;
  /** Every task sent to this child, oldest first. */
  readonly rounds: ReadonlyArray<Round>;
  /** The round whose status the child's row shows. */
  readonly current: Round;
  readonly latest: Round;
  readonly latestSentAt: number;
}

export type DelegationState = "running" | "paused" | "stopped" | "done";

export function delegationState(status: OrchestrationV2Subagent["status"]): DelegationState {
  switch (status) {
    case "pending":
    case "running":
    case "waiting":
      return "running";
    case "idle":
      return "paused";
    case "completed":
      return "done";
    case "failed":
    case "cancelled":
    case "interrupted":
      return "stopped";
  }
}

// Work still open outranks a later round that already ended, such as a cancelled queued task.
const CURRENT_ROUND_ORDER: ReadonlyArray<ReadonlyArray<OrchestrationV2Subagent["status"]>> = [
  ["running", "waiting"],
  ["pending"],
  ["idle"],
];

/** One entry per child thread, however many tasks it was sent, ordered by its first task. */
export function delegatedChildren<
  Round extends RoundRecord & Pick<OrchestrationV2Subagent, "childThreadId">,
>(records: ReadonlyArray<Round>): ReadonlyArray<DelegatedChild<Round>> {
  const sentAt = (round: Round) => DateTime.toEpochMillis(round.startedAt ?? round.updatedAt);
  const byChild = new Map<ThreadId, [Round, ...Round[]]>();
  for (const record of records.toSorted((left, right) => sentAt(left) - sentAt(right))) {
    if (record.childThreadId === null) continue;
    const rounds = byChild.get(record.childThreadId);
    if (rounds) rounds.push(record);
    else byChild.set(record.childThreadId, [record]);
  }
  return [...byChild].map(([childThreadId, rounds]) => {
    const latest = rounds.at(-1) ?? rounds[0];
    const open = CURRENT_ROUND_ORDER.map((statuses) =>
      rounds.findLast((round) => statuses.includes(round.status)),
    ).find((round) => round !== undefined);
    return {
      childThreadId,
      rounds,
      current: open ?? latest,
      latest,
      latestSentAt: sentAt(latest),
    };
  });
}

/**
 * Adds the records a long thread's first load left out. A live record keeps its state and takes
 * only the task text that was dropped from it.
 */
export function withLoadedRounds<Round extends RoundRecord & NoteRecord>(
  live: ReadonlyArray<Round>,
  loaded: ReadonlyArray<Round>,
): ReadonlyArray<Round> {
  const loadedById = new Map(loaded.map((record) => [record.id, record]));
  const liveIds = new Set(live.map((record) => record.id));
  return [
    ...loaded.filter((record) => !liveIds.has(record.id)),
    ...live.map((record) => {
      const full = record.promptOmitted ? loadedById.get(record.id) : undefined;
      return full
        ? {
            ...record,
            prompt: full.prompt,
            promptOmitted: full.promptOmitted,
            brief: record.brief ?? full.brief,
          }
        : record;
    }),
  ];
}

// The server opens a delegated task with this line; it says nothing about the task.
const ROLE_LINE = /^\s*Act as the [^\n]{1,80}? sub-agent for this task\.\s*/;
const NON_PROSE_LINE = /^\s*(?:#{1,6}\s|```|-{3,}\s*$)/;
const LIST_MARKER = /^\s*(?:(?:[-*+>]|\d+[.)])\s+|\d+、\s*)+/;
const SENTENCE_BREAK = /(?<=[。！？!?；])|(?<=\.)(?=\s)/;
const NAMES_THE_AGENT = /^(?:你是|You are)\s*(?:@[\p{L}\p{N}_-]+|[\w-]+)$/u;

function firstSentence(prompt: string): string | null {
  for (const line of prompt.replace(ROLE_LINE, "").split("\n")) {
    if (NON_PROSE_LINE.test(line)) continue;
    for (const part of line.replace(LIST_MARKER, "").split(SENTENCE_BREAK)) {
      const sentence = part
        .replace(/\*\*|`/g, "")
        .trim()
        .replace(/[。；;：:.\s]+$/, "");
      if (/[\p{L}\p{N}]/u.test(sentence) && !NAMES_THE_AGENT.test(sentence)) return sentence;
    }
  }
  return null;
}

/** What a round was for: the lead's own note, else the first thing its task says. */
export function roundNote(round: NoteRecord): string | null {
  return round.brief?.trim() || firstSentence(round.prompt);
}

export function roundNoteIsMissing(round: NoteRecord): boolean {
  return !round.brief?.trim() && round.promptOmitted === true;
}

const FILE_PREVIEW_LIMIT = 3;

/** How many files a list leaves out while short; never one, whose row the button would take. */
export function hiddenFileCount(total: number): number {
  return total > FILE_PREVIEW_LIMIT + 1 ? total - FILE_PREVIEW_LIMIT : 0;
}
