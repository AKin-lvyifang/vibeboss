import type { EnvironmentId, ProjectId, ThreadId, RunId } from "@t3tools/contracts/baseSchemas";
import type {
  TaskCardOpenInput,
  TaskCardGate,
  TaskCardReadInput,
  TaskCardUpdateInput,
  TaskCardStep,
  TaskCardRecord,
  TaskCardRecordCard,
  TaskCardError,
  TaskCard,
  TaskCardToolResult,
} from "@t3tools/contracts/vibebossTaskCards";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Schema from "effect/Schema";
import * as Struct from "effect/Struct";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import type { OrchestrationV2Subagent } from "@t3tools/contracts/orchestrationV2";
import { namedMember } from "../SyncMembers.ts";
import { tokenize } from "../KnowledgeIndex.ts";
import * as Model from "./TaskCardModel.ts";
import * as Merge from "./TaskCardMergeState.ts";
import type { Store } from "./TaskCardStore.ts";
import { type Actions, type Ports, now, error, passOn } from "./TaskCardActions.ts";

export type Caller = {
  threadId: ThreadId;
  projectId: ProjectId;
  title: string;
  role: "super" | "lead" | "member";
  runId?: RunId;
  remote?: boolean;
  lead?: Model.State["lead"];
};
type Binding = { card?: number | string | undefined; step?: string | undefined };
type Assignment = {
  taskId: string;
  threadId?: ThreadId;
  role?: string | undefined;
  name?: string | undefined;
  brief?: string | undefined;
  record?: OrchestrationV2Subagent | undefined;
  environmentId?: EnvironmentId | undefined;
};
const encode = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const uuid = Effect.flatMap(SecureRandom.SecureRandom, (r) => r.uuidV4()).pipe(
  Effect.provide(SecureRandom.layerWebCrypto),
);
const denied = () => error("forbidden", "Only the owning lead may modify this card.");
const matches = (c: Model.State, id: string | number) => c.id === id || c.number === id;
const live = (c: Model.State) => c.stage === "active" || c.stage === "waiting";
const { clean, verified } = Model;
function approvalSource(
  sources: readonly Model.Source[],
  quote: string,
  ...cutoffs: (string | undefined)[]
) {
  const key = clean(quote);
  const source =
    key &&
    sources.findLast((s) => !s.messageId.startsWith("answer:") && clean(s.text).includes(key));
  if (!source) return error("forbidden", "找不到对应的用户原话。");
  if (
    cutoffs.some(
      (at) => at && (!source.createdAt || Date.parse(source.createdAt) <= Date.parse(at)),
    )
  )
    return error("forbidden", "用户后来改过主意，请重新问。");
  const fragment = Model.incompleteQuote(source, key);
  return fragment === undefined
    ? source
    : error("forbidden", "请完整引用用户原话后重试。原句为「" + fragment + "」");
}
const reworded = (source: Model.Source, text: string) =>
  Model.incompleteQuote(source, clean(text)) !== undefined;
// Use the same quotation rules at both ends. The caller cannot supply message provenance.
/** Says what the user did write, so the agent can copy it instead of leaving the answer behind. */
const notSaid = (messages: readonly Model.Source[]) => {
  const said = messages.at(-1)?.text.slice(0, 500);
  return error(
    "forbidden",
    "没有送到：quote 和用户原话对不上，不能增减或改写任何字。" +
      (said ? "从这句里照抄连续的一段再交一次：「" + said + "」" : ""),
  );
};
export function peerSources(
  messages: readonly Model.Source[],
  i: TaskCardOpenInput | TaskCardUpdateInput,
) {
  const selected = new Set<Model.Source>();
  for (const grant of i.allow ?? []) {
    const source = approvalSource(messages, grant.quote);
    if (Model.isError(source)) return source;
    selected.add(source);
  }
  if ("answer" in i && i.answer?.quote) {
    const source = verified(messages, i.answer.quote);
    if (!source) return notSaid(messages);
    selected.add(source);
  }
  if ("tell" in i && i.tell) {
    const source = Model.tellSource(messages, i.tell);
    if (!source || Model.isError(source))
      return source ?? error("forbidden", "转达要用完整的一句。");
    selected.add(source);
  }
  return [...selected];
}
/** The Super Agent lists the choices and stops there unless the reminder sits next to the cards. */
export const advise = (
  by: Pick<Caller, "role">,
  result: TaskCardToolResult,
): TaskCardToolResult => {
  const open = by.role === "super" ? result.cards.filter((c) => c.ask) : [];
  if (!open.length) return result;
  const notice =
    open.map((c) => "#" + c.number).join("、") +
    " 在等用户决定。回复里每件写一句：什么事、建议选哪个、为什么。建议先看 ask.detail，没有就你自己判断一个。" +
    (open.length > 1 ? "最后另起一行写「可以按编号一句话回复，也可以在右侧逐件点。」" : "") +
    open
      .filter((c) => c.ask?.code)
      .map(
        (c) =>
          "#" +
          c.number +
          " 等批准的只有这一项，照它说，不要拿任务描述代替：" +
          c.ask?.code +
          (c.ask?.code?.includes('run tool "task_card_')
            ? "（只读写任务卡的进度，建议批准。）"
            : ""),
      )
      .join("\n");
  return { ...result, notice: [result.notice, notice].filter(Boolean).join("\n") };
};
export const readRecordBody = Effect.fn("TaskCardTools.readRecordBody")(function* (
  i: TaskCardReadInput,
  refs: readonly ReturnType<Actions["recordCard"]>[],
  io: Ports,
  threadId: ThreadId,
) {
  if (i.show !== "choose") return { kind: i.show ?? "cards", cards: refs } as const;
  const { messages } = yield* io.origin(threadId);
  if (i.tell) {
    const source = Model.tellSource(messages, i.tell);
    if (Model.isError(source)) return yield* source;
  }
  return {
    kind: i.show,
    cards: refs,
    ...(i.tell ? { tell: i.tell } : {}),
    messageIds: messages.map((m) => m.messageId),
    question: i.tell?.slice(0, 300) ?? i.query ?? "?",
    allowNew: true,
    picked: null,
  } as const;
});
function rank(cards: readonly Model.State[], query?: string) {
  if (!query) return cards;
  const words = new Set(tokenize(query).split(" ").filter(Boolean));
  return cards
    .map((c) => ({
      c,
      score: tokenize(c.title + " " + c.description)
        .split(" ")
        .filter((w) => words.has(w)).length,
    }))
    .filter((x) => x.score)
    .sort((a, b) => b.score - a.score)
    .map((x) => x.c);
}
function details(c: Model.State) {
  const card = Model.toCard(c);
  return { ...card, askId: card.ask?.id ?? null };
}
function grant(
  c: Model.State | undefined,
  input: TaskCardOpenInput["allow"],
  sources: readonly Model.Source[],
  at: string,
) {
  const grants: Model.State["grants"][number][] = [];
  for (const a of input ?? []) {
    const m = approvalSource(sources, a.quote, c?.meta?.revokedAt?.[a.gate]);
    if (Model.isError(m)) return m;
    const { environmentId, threadId, messageId, runId } = m;
    grants.push({
      gate: a.gate,
      scope: a.standing ? "standing" : "once",
      quote: a.quote,
      source: { environmentId, threadId, messageId, ...(runId ? { runId } : {}) },
      at,
      ...(!a.standing ? { heads: c ? Model.currentHeads(c) : [] } : {}),
    });
  }
  return grants;
}
function stepRecord(c: TaskCard, old: Model.State, op: TaskCardUpdateInput, actions: Actions) {
  const change = c.changes.length > old.changes.length ? c.changes.at(-1) : undefined;
  const finished: { label: string; title: string; note?: string }[] = [];
  const walk = (steps: readonly TaskCardStep[], prefix = "") =>
    steps
      .filter((s) => s.state !== "cut")
      .forEach((s, i) => {
        const label = prefix + (i + 1);
        if (op.finish?.some((f) => f.step === s.id))
          finished.push({ label, title: s.title, ...(s.note ? { note: s.note } : {}) });
        if (s.children) walk(s.children, label + ".");
      });
  walk(c.steps);
  return {
    kind: "steps",
    card: actions.recordCard(old),
    ...(!old.steps.length && op.steps?.length ? { written: op.steps.length } : {}),
    finished,
    added: change?.added.length ?? 0,
    removed: change?.removed.length ?? 0,
  } satisfies TaskCardRecord["body"];
}
function apply(
  c: Model.State,
  i: TaskCardUpdateInput,
  key: string,
  at: string,
): Model.State | ReturnType<typeof Model.invalid> {
  const start = new Set(i.start ?? []),
    finish = new Map(i.finish?.map((f) => [f.step, f]));
  let invalid = false;
  const completed: TaskCardGate[] = [];
  const update = (s: TaskCardStep): TaskCardStep => {
    if (s.state === "done") {
      // Ticked again along with new work. The first tick and its note stand.
      for (const { id } of [s, ...(s.children ?? [])]) finish.delete(id);
      return s;
    }
    if (s.state === "cut") return s;
    if (s.children?.length) return { ...s, children: s.children.map(update) };
    const f = finish.get(s.id);
    if (f) {
      if (s.gate === "merge" || (s.gate && Model.needsAnswer(c, s.gate, s))) invalid = true;
      if (s.gate) completed.push(s.gate);
      finish.delete(s.id);
      start.delete(s.id);
      return { ...s, state: "done", doneAt: at, ...(f.note ? { note: f.note } : {}) };
    }
    if (start.delete(s.id)) return { ...s, state: "doing" };
    return s;
  };
  const steps = i.start || i.finish ? c.steps.map(update) : c.steps;
  if (start.size || finish.size || invalid)
    return Model.invalid("步骤不存在、已结束或需要确认。可用 allow 引用用户刚才的回答。");
  if (i.qa && i.qa.planVersion !== c.planVersion)
    return Model.invalid("方案已改或要返工，请重新验收。");
  if (
    i.qa &&
    !i.qa.commits?.length &&
    c.pullRequests.some((p) => p.state !== "closed" && p.state !== "merged")
  )
    return Model.invalid("有打开的 PR，请用 qa.commits 填写 QA 报告里实际验过的提交号。");
  const qa = i.qa
    ? {
        ...i.qa,
        unverified: i.qa.unverified ?? [],
        selfChecked: i.qa.selfChecked ?? false,
        commits: i.qa.commits ?? [],
        at,
      }
    : c.qa;
  if (
    i.qa?.selfChecked &&
    (c.size !== "small" || (c.qa?.verdict === "failed" && i.qa.verdict === "passed"))
  )
    return Model.invalid("This card needs independent QA.");
  const advancing = !!(
    i.steps ||
    i.start?.length ||
    i.finish?.length ||
    i.qa ||
    i.state === "running" ||
    i.progress?.state === "working"
  );
  const stage =
    i.state === "running" || i.state === "error"
      ? "active"
      : (i.state ??
        (i.progress?.state === "waiting"
          ? "waiting"
          : (advancing || i.ask || i.report) && Model.canContinue(c)
            ? "active"
            : c.stage));
  if (
    i.state === "done" &&
    Model.toCard({ ...c, steps }).stepsDone !== Model.toCard({ ...c, steps }).stepsTotal
  )
    return Model.invalid("Finish every remaining step first.");
  let ask = c.ask;
  if (i.ask?.gate === "merge")
    return Model.invalid("请用 pull_request_merge 提交要合并的 PR 和提交号。");
  if (
    i.ask?.options?.length &&
    (i.ask.gate === "plan" || i.ask.gate === "check" || i.ask.gate === "ship") &&
    !i.ask.agree
  )
    return Model.invalid("自拟选项时请用 agree 填写表示同意的选项原文。");
  // A gate left out or misplaced makes a plain question, and its answer would confirm no step.
  if (i.ask?.at && Number.isNaN(Date.parse(i.ask.at)))
    return Model.invalid(
      "at 只写几点再问的时间。要用户确认某一步，用 gate 写 plan、pick、check 或 ship。",
    );
  if (i.ask?.agree && !i.ask.gate)
    return Model.invalid(
      "agree 只在要用户确认某一步时用，请同时用 gate 写 plan、pick、check 或 ship。普通问题不用写 agree。",
    );
  if (i.ask?.agree && !i.ask.options?.includes(i.ask.agree))
    return Model.invalid("agree 必须是选项里的原文。");
  if (i.ask)
    ask = {
      ...(i.ask.file ? { file: i.ask.file } : {}),
      ...(i.ask.agree ? { agree: "o" + i.ask.options?.indexOf(i.ask.agree) } : {}),
      id: key,
      gate: i.ask.gate ?? "question",
      question: i.ask.question,
      askedAt: at,
      options:
        i.ask.gate === "ship" && !i.ask.options?.length
          ? [
              { id: "ship", role: "primary" },
              { id: "hold", role: "secondary" },
            ]
          : i.ask.gate === "check" && !i.ask.options?.length
            ? [
                { id: "accept", role: "primary" },
                { id: "rework", role: "secondary" },
              ]
            : (i.ask.options ?? []).map((label, n) => ({
                id: "o" + n,
                label,
                role: label === i.ask?.recommended ? "primary" : "secondary",
              })),
      ...(i.ask.detail ? { detail: i.ask.detail } : {}),
      ...(i.ask.recommended
        ? { recommended: "o" + i.ask.options?.indexOf(i.ask.recommended) }
        : {}),
    };
  else if (i.state === "error")
    ask = {
      id: key,
      gate: "error",
      question: i.reason ?? null,
      askedAt: at,
      options: [
        { id: "retry", role: "primary" },
        { id: "stop", role: "secondary" },
      ],
    };
  else if (i.qa?.verdict === "needsUser")
    ask = {
      id: key,
      gate: "check",
      question: null,
      askedAt: at,
      unverified: qa?.unverified ?? [],
      options: [
        { id: "accept", role: "primary" },
        { id: "rework", role: "secondary" },
      ],
    };
  else if (stage === "done" || stage === "dropped" || i.state === "running") ask = null;
  const note =
    i.qa?.verdict === "passed" && !Model.tested(i.qa.commits ?? [], Model.currentHeads(c))
      ? Model.qaMismatch
      : (i.progress?.note ?? i.reason);
  const idea = c.idea
    ? {
        ...c.idea,
        ...(!c.idea.priorityPinned && i.priority
          ? {
              priority: i.priority,
              ...(i.priorityReason ? { priorityReason: i.priorityReason } : {}),
            }
          : {}),
        ...(i.findings ? { findings: i.findings } : {}),
      }
    : null;
  c = Model.consume(c, at, completed);
  return {
    ...Struct.omit(c, ["unrecorded", "reason"]),
    steps,
    ask,
    qa,
    stage,
    idea,
    ...(note ? { reason: note } : !advancing && c.reason ? { reason: c.reason } : {}),
    waiting:
      stage === "waiting"
        ? { ...(c.waiting ?? { reason: "blocked", autoStart: false }), ...(note ? { note } : {}) }
        : null,
    title: i.title ?? c.title,
    description: i.description ?? c.description,
    kind: i.kind ?? c.kind,
    followed: i.follow ?? c.followed,
    report: i.report ?? c.report,
    finishedAt: stage === "done" ? (c.finishedAt ?? at) : null,
    unread: c.unread || !!ask || stage === "done",
    reworkCount: c.reworkCount + (i.qa?.verdict === "failed" ? 1 : 0),
    reworking:
      stage === "done" || stage === "dropped"
        ? false
        : i.qa
          ? i.qa.verdict !== "passed" && (i.qa.verdict === "failed" || !!c.reworking)
          : !!c.reworking,
  };
}

export const openSources = Effect.fn("TaskCardTools.openSources")(function* (
  p: Caller,
  store: Store,
  io: Ports,
  cards: readonly Model.State[],
  old?: Model.State,
) {
  const local = cards
    .filter((s) => s.meta?.openedFrom?.threadId === p.threadId)
    .sort((a, b) => b.number - a.number)[0];
  const remoteAt = p.role === "super" && !p.remote ? yield* store.lastPeerOpen : undefined;
  const since = remoteAt && (!local || remoteAt > local.createdAt) ? remoteAt : local?.createdAt;
  const messages = old?.meta?.sources ?? (yield* io.origin(p.threadId, true, since)).messages;
  const turn = old ? [] : (yield* io.origin(p.threadId)).messages;
  const cut = messages.findLastIndex((m) => m.messageId === local?.meta?.openedFrom?.messageId);
  const sources = old?.meta?.sources ?? Model.sources(messages.slice(cut + 1), turn).slice(-40);
  return { messages, sources, since };
});

export function make(store: Store, actions: Actions, io: Ports) {
  const lock = KeyedLock.makeUnsafe<string>();
  const mine = (p: Caller) =>
    store
      .list(p.role === "super" ? undefined : p.threadId, true)
      .pipe(
        Effect.map((cards) =>
          cards.filter(
            (c) =>
              p.role === "super" ||
              (p.role === "member" && c.roles.some((r) => r.threadId === p.threadId)) ||
              (p.role === "lead" && c.leadThreadId === p.threadId),
          ),
        ),
      );
  const resolve = Effect.fn("TaskCardTools.resolve")(function* (
    p: Caller,
    input: Binding,
    child?: ThreadId,
  ) {
    const cards = (yield* mine(p)).filter(live);
    const prior = child ? cards.find((c) => c.roles.some((r) => r.threadId === child)) : undefined;
    const c =
      input.card !== undefined
        ? cards.find((c) => matches(c, input.card!))
        : (prior ?? (cards.length === 1 ? cards[0] : undefined));
    if (!c && (input.card !== undefined || input.step || cards.length > 1))
      return yield* error(
        "needs_answer",
        "Specify card and step. Open cards: " + cards.map((x) => "#" + x.number).join(", "),
      );
    const step =
      input.step ??
      (prior && prior.id === c?.id
        ? prior.roles.findLast((r) => r.threadId === child)?.stepId
        : undefined);
    if (
      step &&
      !c?.steps
        .flatMap((s) => (s.state === "cut" ? [] : [s, ...(s.children ?? [])]))
        .some((s) => s.id === step && s.state !== "cut" && s.state !== "done")
    ) {
      if (
        prior &&
        prior.id === c?.id &&
        prior.roles.some((r) => r.threadId === child && r.stepId === step)
      )
        return { card: c.id, step: undefined };
      return yield* Model.invalid(
        "请选择未完成的步骤。" +
          (c?.steps
            .flatMap((s) => s.children ?? [s])
            .filter((s) => s.state !== "done" && s.state !== "cut")
            .map((s) => s.id + " " + s.title)
            .join("、") ?? ""),
      );
    }
    return { card: c?.id, step };
  });
  const automatic = (p: Caller, role?: string) =>
    lock.withLock(
      p.threadId,
      Effect.gen(function* () {
        if (p.role !== "lead") return;
        const current = yield* store.thread(p.threadId);
        if (
          current.cardIds.length ||
          current.choice !== "undecided" ||
          role === "review" ||
          role === "research"
        )
          return;
        if ((yield* store.settings).directCards === "ask") {
          yield* store.choose(p.threadId, "asking");
          yield* actions.show(p.threadId, "want:" + p.threadId, {
            kind: "wantCard",
            state: "asking",
          });
          return;
        }
        const project = (yield* io.projects).find((x) => x.id === p.projectId);
        const title = p.title.trim().slice(0, 300) || "Task";
        const c = yield* store.create(
          {
            id: yield* uuid,
            projectId: p.projectId,
            projectTitle: project?.title ?? "",
            leadThreadId: p.threadId,
            stage: "active",
            origin: "lead",
            kind: "improve",
            size: "small",
            provisional: true,
            title,
            description: title,
            ...(p.runId ? { meta: { lastRun: p.runId } } : {}),
          },
          "auto:" + p.threadId,
        );
        yield* actions.show(
          p.threadId,
          "auto:" + c.id,
          { kind: "cards", cards: [actions.recordCard(c)] },
          c.id,
        );
        return c;
      }),
    );
  const attach = Effect.fn("TaskCardTools.attach")(function* (
    p: Caller,
    input: Binding,
    task: Assignment,
  ) {
    if (p.role !== "lead") return;
    const prior = yield* store.owner(task.taskId);
    if (prior) return yield* store.get(prior.id);
    const binding = yield* resolve(p, input, task.threadId);
    const c = binding.card ? yield* store.get(binding.card) : yield* automatic(p, task.role);
    const previous = task.threadId
      ? c?.roles.findLast((r) => r.threadId === task.threadId)
      : undefined;
    const title = previous?.title ?? task.name?.trim();
    const brief = task.brief?.trim() || title?.match(/[:：](.*)/u)?.[1]?.trim();
    const role: Model.Member = {
      ...(previous
        ? Struct.omit(previous, ["stepId", "notPicked", "brief", "planDone", "planTotal"])
        : {}),
      name: previous?.name ?? namedMember(title) ?? title ?? task.role ?? "member",
      ...(title ? { title } : {}),
      ...(brief ? { brief } : {}),
      ...(task.record ? Model.agentFields(task.record) : {}),
      ...(task.role === "design" ? { designRun: p.runId ?? null } : {}),
      taskId: task.taskId,
      state: "running" as const,
      ...(task.threadId ? { threadId: task.threadId } : {}),
      ...(binding.step ? { stepId: binding.step } : {}),
    };
    if (!c) {
      yield* store.defer(p.threadId, { role, environmentId: task.environmentId });
      return;
    }
    const id = c.id;
    return yield* store.change(
      { kind: "bind", input: { id, clientRequestId: "bind:" + task.taskId } },
      (s) => ({
        ...(s.steps.length ? Struct.omit(s, ["reason"]) : s),
        ...(Model.canContinue(s) ? { stage: "active" as const, waiting: null } : {}),
        lead: { ...s.lead, ...p.lead, running: true },
        meta: {
          ...s.meta,
          ...(p.runId ? { lastRun: p.runId } : {}),
          ...(task.environmentId
            ? { remote: { ...s.meta?.remote, [task.taskId]: task.environmentId } }
            : {}),
        },
        roles: [...s.roles, role],
      }),
    );
  });
  const open = Effect.fn("TaskCardTools.open")(function* (p: Caller, i: TaskCardOpenInput) {
    if (p.role === "member") return yield* denied();
    const projects = yield* io.projects;
    const project =
      p.role === "lead"
        ? projects.find((x) => x.id === p.projectId)
        : projects.find((x) => x.title === i.project || x.id === i.project);
    if (!project && (!i.idea || i.project))
      return yield* error(
        "not_found",
        "Use t3_project_create first. Projects: " + projects.map((x) => x.title).join(", "),
      );
    const key = i.clientRequestId ?? (yield* uuid);
    const requestId = "open:" + p.threadId + ":" + key;
    const old = yield* store.receipt(requestId);
    if (!old && i.notSameAs === undefined) {
      const similar = rank(
        (yield* mine(p)).filter(
          (c) => c.projectId === project?.id && !["done", "dropped"].includes(c.stage),
        ),
        i.title,
      ).slice(0, 4);
      if (similar.length)
        return {
          similar: true,
          notice:
            "「" +
            i.title +
            "」还没有建，也没有派出。下面是字面相近、没做完的旧卡：是同一件就更新那张；不是就把这些编号填进 notSameAs，马上再调一次 task_card_open。建好之前不能跟用户说已派出。",
          cards: similar.map(details),
        };
    }
    const { messages, sources, since } = yield* openSources(p, store, io, yield* mine(p), old);
    const at = yield* now;
    const recent =
      i.allow && since && !old ? (yield* io.origin(p.threadId, true)).messages : messages;
    const grants = old?.grants ? [...old.grants] : grant(undefined, i.allow, recent.slice(-40), at);
    if (!Array.isArray(grants)) return yield* grants;
    const source = sources.at(-1);
    const lead = p.role === "lead";
    const { choice } = yield* store.thread(p.threadId);
    const asked = lead && !i.idea && (choice === "asking" || choice === "declined");
    const c = yield* store.create(
      {
        id: yield* uuid,
        stage: i.idea ? "idea" : lead ? "active" : "draft",
        origin: lead ? "lead" : "superAgent",
        leadThreadId: lead ? p.threadId : null,
        projectId: project?.id ?? null,
        projectTitle: project?.title ?? "",
        title: i.title,
        description: i.description,
        kind: i.kind,
        size: i.size,
        ...(i.gates ? { plannedGates: i.gates } : {}),
        grants: old?.grants ?? grants,
        meta: old?.meta ?? {
          sources,
          openedFrom: { threadId: p.threadId, ...(source ? { messageId: source.messageId } : {}) },
          ...(p.runId ? { lastRun: p.runId } : {}),
        },
        ...(source?.text ? { quote: source.text.slice(0, 6000) } : {}),
        ...(i.idea
          ? {
              idea: old?.idea ?? {
                priority: i.priority ?? "medium",
                priorityPinned: false,
                findings: i.findings ?? [],
                mentionedAt: at,
                ...(i.priorityReason ? { priorityReason: i.priorityReason } : {}),
              },
            }
          : {}),
      },
      requestId,
      grants.length ? "user" : "agent",
    );
    if (asked) yield* actions.choice(p.threadId, c.id);
    let latest = yield* store.get(c.id);
    // Nothing was said since "a new one" was clicked, so the reply alone tells what became of it.
    const picked = i.idea && !lead ? yield* store.lastNewPick(p.threadId) : undefined;
    if (!old && !(picked && messages.every((m) => (m.createdAt ?? "") <= picked)))
      yield* actions.show(
        p.threadId,
        "new:" + c.id,
        { kind: "cards", cards: [actions.recordCard(c)], planVersion: c.planVersion },
        c.id,
      );
    if (
      !lead &&
      !i.confirmFirst &&
      latest.stage === "draft" &&
      !Model.needsAnswer(latest, "dispatch")
    )
      latest = yield* actions.dispatch(latest, "dispatch:" + c.id);
    return { similar: false, cards: [details(latest)] };
  });

  const update = Effect.fn("TaskCardTools.update")(function* (p: Caller, i: TaskCardUpdateInput) {
    if (p.role === "member" || (i.decided && p.role !== "super")) return yield* denied();
    // A lead that was told to rework tends to copy these two into its new plan. They add nothing there.
    if (p.role === "lead" && (i.tell || i.rework)) {
      i = Struct.omit(i, ["tell", "rework"]);
      if (Object.keys(Struct.omit(i, ["card", "expectedRevision", "clientRequestId"])).length === 0)
        return yield* Model.invalid(
          "tell 和 rework 只给 Super Agent 用。主控返工直接交 steps、size 和 expectedRevision，做完用 finish 和 report。",
        );
    }
    const owned = yield* mine(p);
    const id = i.card ?? (yield* resolve(p, {})).card;
    const before = id !== undefined ? owned.find((x) => matches(x, id)) : undefined;
    if (!before) return yield* denied();
    const c =
      i.qa && io.refresh && p.role === "lead"
        ? yield* io.refresh(p.threadId).pipe(Effect.andThen(store.get(before.id)))
        : before;
    // The answer a lead was sent is on its card already. It tends to repeat it with the finished step.
    if (p.role === "lead" && i.answer && !c.ask) {
      i = Struct.omit(i, ["answer"]);
      if (Object.keys(Struct.omit(i, ["card", "expectedRevision", "clientRequestId"])).length === 0)
        return yield* error(
          "conflict",
          "用户的回答已经送到，不用再交 answer。按回答接着做，做完用 finish 勾掉步骤，全部做完再交 report。没做完的步骤：" +
            c.steps
              .filter((s) => s.state !== "done" && s.state !== "cut")
              .map((s) => s.id + " " + s.title)
              .join("、"),
        );
    }
    if (p.role === "super") {
      const allowed = [
        "card",
        "expectedRevision",
        "clientRequestId",
        "answer",
        "decided",
        "tell",
        "rework",
        "send",
        "allow",
        "revoke",
        "follow",
      ];
      if (c.stage === "idea" || c.stage === "draft")
        allowed.push(
          "title",
          "description",
          "kind",
          "size",
          "priority",
          "priorityReason",
          "findings",
        );
      if (Object.keys(i).some((k) => !allowed.includes(k))) return yield* denied();
    }
    if (i.rework && (p.role !== "super" || !i.tell))
      return yield* Model.invalid("rework 需要由 Super Agent 随 tell 一起提交。");
    // A QA refresh can advance the revision on its own. Preserve the guard for concurrent edits.
    const withoutPrSync = (s: Model.State) =>
      Struct.omit(s, ["pullRequests", "revision", "updatedAt"]);
    const readAt = i.expectedRevision ?? 0;
    if (
      (i.steps || i.size) &&
      (readAt > before.revision ||
        readAt < (before.meta?.planRevision ?? before.revision) ||
        (before.revision !== c.revision && !Equal.equals(withoutPrSync(before), withoutPrSync(c))))
    )
      return yield* error("conflict", "Read the latest card first: " + encode(details(c)));
    if (i.steps && !i.size) return yield* Model.invalid("Send size with the plan.");
    const key = i.clientRequestId ?? (yield* uuid);
    if (i.decided) {
      if (
        Object.keys(i).some(
          (k) =>
            !["card", "expectedRevision", "clientRequestId", "decided", "tell", "rework"].includes(
              k,
            ),
        )
      )
        return yield* Model.invalid("定过的事请单独记，或与 tell 一起交。");
      if (!i.tell) {
        const decided = i.decided;
        const saved = yield* store.change(
          {
            kind: "decide",
            by: "agent",
            input: { id: c.id, clientRequestId: "update:" + key, decided },
          },
          (s, at) => Model.decide(s, decided, at),
        );
        return { cards: [details(saved)] };
      }
    }
    if (i.ask?.file) {
      if (/^(?:[a-z]:|[\\/])|(?:^|[\\/])\.\.(?:[\\/]|$)/iu.test(i.ask.file))
        return yield* Model.invalid("方案文件须在主控工作目录内。");
      if (io.checkFile) yield* io.checkFile(p.threadId, i.ask.file);
    }
    const current = yield* io.origin(p.threadId);
    const origin =
      i.allow || i.answer?.quote || i.tell ? yield* io.origin(p.threadId, true) : current;
    const sources = p.remote ? origin.messages : Model.sources(c.meta?.sources, origin.messages);
    const grants = grant(c, i.allow, sources, yield* now);
    if (!Array.isArray(grants)) return yield* grants;
    const retryMerge = c.ask?.cause?.kind === "mergeFailed" && i.answer?.option === "retry";
    const requiresApproval =
      i.answer && c.ask && (retryMerge || ["merge", "ship", "approve"].includes(c.ask.gate));
    // A message carries words, not consent. Only the quote is checked against the question.
    if (requiresApproval && i.tell)
      return yield* error(
        "invalid_action",
        "Answer this question with the user's own words in answer.quote. Send tell in another call.",
      );
    const source = i.answer?.quote
      ? requiresApproval
        ? approvalSource(
            sources,
            i.answer.quote,
            c.ask?.askedAt,
            retryMerge
              ? c.meta?.revokedAt?.merge
              : c.ask?.gate === "merge" || c.ask?.gate === "ship"
                ? c.meta?.revokedAt?.[c.ask.gate]
                : undefined,
          )
        : verified(sources, i.answer.quote)
      : i.tell
        ? Model.tellSource(current.messages, i.tell)
        : undefined;
    if (Model.isError(source)) return yield* source;
    if (p.remote && i.tell && !source) return yield* denied();
    if (i.answer?.quote && !source) return yield* notSaid(sources);
    const messages = Model.sources(
      current.messages,
      sources.filter(
        (m) =>
          m.messageId === source?.messageId ||
          grants.some((g) => g.source?.messageId === m.messageId),
      ),
    );
    const by = source || grants.length ? "user" : "agent";
    if (i.answer && (!c.ask || c.ask.id !== i.answer.askId))
      return yield* error("conflict", "这个问题已经有回答，或换成新的了。接着做，不用再记一次。");
    if (requiresApproval && !source) return yield* denied();
    const draft = c.stage === "idea" || c.stage === "draft";
    const patch =
      draft ||
      (i.answer && c.ask?.gate === "merge") ||
      Object.keys(i).some(
        (k) =>
          ![
            "card",
            "expectedRevision",
            "clientRequestId",
            "answer",
            "decided",
            "tell",
            "rework",
            "send",
          ].includes(k),
      );
    if (
      io.cancelMerge &&
      (i.steps ||
        i.size ||
        i.revoke?.includes("merge") ||
        i.state === "waiting" ||
        i.state === "dropped") &&
      !(yield* store.receipt("update:" + key))
    )
      yield* io.cancelMerge(c);
    const settings = yield* store.settings;
    const versions =
      i.ask?.gate === "pick" && io.versions ? yield* io.versions(p.threadId, c.id) : [];
    // Drafts are picked by their version. Options in the lead's own words have no link to them.
    if (i.ask && versions.length)
      i = { ...i, ask: Struct.omit(i.ask, ["options", "agree", "recommended"]) };
    const quote = origin.messages.at(-1)?.text.slice(0, 6000);
    const updated = !patch
      ? c
      : yield* store.change(
          {
            kind: "update",
            by,
            replanned: !!i.steps,
            ...(quote ? { verifiedQuote: quote } : {}),
            input: {
              ...Struct.omit(i, ["expectedRevision"]),
              id: c.id,
              clientRequestId: "update:" + key,
              ...(i.steps || i.size || grants.length ? { expectedRevision: c.revision } : {}),
            },
          },
          (s, at) => {
            if (i.steps && s.stage === "done") s = Model.rework(s, at);
            if (i.state === "dropped") s = Merge.transition(s, [], at, { kind: "reset" });
            let next = i.steps
              ? Model.replan(
                  s,
                  {
                    steps: i.steps,
                    size: i.size ?? s.size,
                    ...(i.cutReason ? { cutReason: i.cutReason } : {}),
                    ...(quote ? { quote } : {}),
                  },
                  settings,
                  at,
                )
              : i.size
                ? Model.resize(s, i.size, settings, at)
                : s;
            if (Model.isError(next)) return next;
            for (const gate of i.revoke ?? []) {
              next = Model.setAsk(next, { gate }, true, at, true);
              if (Model.isError(next)) return next;
            }
            const changed = apply(
              {
                ...next,
                grants: [
                  ...next.grants.filter((g) => !grants.some((n) => n.gate === g.gate)),
                  ...grants.filter((g) => !i.revoke?.includes(g.gate)),
                ],
              },
              i,
              key,
              at,
            );
            if (Model.isError(changed)) return changed;
            const question =
              changed.ask && versions.length
                ? { ...changed.ask, demoVersions: versions }
                : changed.ask;
            const until = i.ask?.at;
            const schedule = question && until && Date.parse(until) > Date.parse(at);
            return Model.completeIfReady(
              {
                ...changed,
                ask: schedule ? null : question,
                ...(schedule
                  ? {
                      stage: "waiting" as const,
                      waiting: {
                        reason: "time" as const,
                        until,
                        autoStart: false,
                        ...(i.reason ? { note: i.reason } : {}),
                      },
                    }
                  : {}),
                ...(p.role === "lead"
                  ? { lead: { ...changed.lead, ...p.lead, running: changed.stage === "active" } }
                  : {}),
                meta: {
                  ...Struct.omit(changed.meta ?? {}, [
                    "retry",
                    "turns",
                    "cancelledStep",
                    "unrecordedEvent",
                    "wake",
                  ]),
                  ...(changed.meta?.retry && !i.steps
                    ? {
                        retry: changed.meta.retry.filter(
                          (r) => !i.finish?.some((f) => f.step === r.step),
                        ),
                      }
                    : {}),
                  ...(p.runId && p.role === "lead" ? { lastRun: p.runId } : {}),
                  ...(draft || i.answer || grants.length
                    ? { sources: Model.sources(changed.meta?.sources, messages) }
                    : {}),
                  ...(schedule ? { scheduledAsk: question } : {}),
                },
              },
              at,
            );
          },
        );
    const card = details(updated);
    if (i.steps || i.finish || i.start)
      yield* actions.show(p.threadId, "step:" + key, stepRecord(card, c, i, actions), c.id);
    if (updated.waiting?.reason === "time") yield* actions.scheduleAsk(updated);
    if (i.answer) {
      if (!updated.ask || updated.ask.id !== i.answer.askId)
        return yield* error("conflict", "这个问题已经有回答，或换成新的了。接着做，不用再记一次。");

      const answered = yield* actions.card({
        kind: "answer",
        cardId: updated.id,
        by: source ? "user" : "agent",
        requestId: key,
        input: {
          ...i.answer,
          optionId: i.answer.option,
          source,
          messages,
          grants,
          // The lead may only approve with words the user wrote, so a reworded answer carries them.
          quote:
            source && i.answer.quote && reworded(source, i.answer.text)
              ? (Model.incompleteQuote(source, clean(i.answer.quote)) ?? i.answer.quote)
              : undefined,
        },
      });
      if (!source)
        yield* actions.show(
          p.threadId,
          "answered:" + key,
          {
            kind: "answered",
            card: actions.recordCard(updated),
            question: updated.ask.question ?? updated.title,
            answer: i.answer.text,
          },
          updated.id,
        );
      return { cards: [{ ...answered, askId: null }] };
    }
    if (i.tell) {
      const result = yield* passOn(actions, p.threadId, key, updated, i.tell, {
        source,
        messages,
        rework: i.rework,
        decided: i.decided,
      });
      if (result._tag === "Failure") return yield* result.failure;
      return {
        cards: [details(patch ? yield* actions.settlePending(result.success) : result.success)],
      };
    }
    if (i.send && Model.needsAnswer(updated, "dispatch"))
      return yield* error("needs_answer", "请先引用用户同意派出的原话。");
    if (i.send) {
      const sent = yield* actions.dispatch(updated, key);
      // The persisted dispatch receipt predates delivery. Replaying it cannot turn a failed send into a success.
      if ((sent.meta?.dispatches ?? 0) <= (c.meta?.dispatches ?? 0)) return { cards: [details(c)] };
      yield* actions.show(
        p.threadId,
        "sent:" + sent.id + ":" + sent.meta?.dispatches,
        { kind: "cards", cards: [actions.recordCard(sent)], sent: "reply" },
        sent.id,
      );
      return { cards: [details(sent)] };
    }
    const settled = patch ? yield* actions.settlePending(updated) : updated;
    yield* actions.notify(settled);
    return { cards: [details(settled)] };
  });
  const read = Effect.fn("TaskCardTools.read")(function* (
    p: Caller,
    i: TaskCardReadInput,
  ): Effect.fn.Return<
    TaskCardToolResult & { refs?: readonly TaskCardRecordCard[] },
    TaskCardError
  > {
    const all = yield* mine(p);
    const ids = i.cards?.length ? i.cards : i.card !== undefined ? [i.card] : [];
    const listing = p.role === "super" && !ids.length;
    const terms = listing ? i.query?.toLowerCase().trim().split(/\s+/u) : undefined;
    const zone = listing && i.month ? DateTime.zoneMakeLocal() : undefined;
    const matchesFilter = (c: Model.State) => {
      if (i.show === "choose" && !c.leadThreadId) return false;
      if (ids.length) return ids.some((id) => matches(c, id));
      if (zone) {
        if (c.stage !== "done" || !c.finishedAt) return false;
        const local = DateTime.setZone(DateTime.makeUnsafe(c.finishedAt), zone);
        if (DateTime.formatIsoDate(local).slice(0, 7) !== i.month) return false;
      }
      if (terms) {
        const content = [
          c.projectTitle,
          c.title,
          c.description,
          c.report?.outcome,
          ...(c.decisions ?? []).map((d) => d.text),
        ]
          .join("\n")
          .toLowerCase();
        if (!terms.every((term) => content.includes(term))) return false;
      }
      switch (i.status) {
        case "needsUser":
          return ["error", "check", "approve", "confirm", "conflict"].includes(
            Model.toCard(c).status,
          );
        case "all":
          return true;
        case "done":
          return c.stage === "done";
        case "ideas":
          return c.stage === "idea";
        default:
          return (listing && !!(i.month || terms)) || live(c) || c.stage === "draft";
      }
    };
    const filtered = all.filter(matchesFilter);
    const cards = listing
      ? filtered
          .sort(
            (a, b) =>
              (b.finishedAt ?? b.updatedAt).localeCompare(a.finishedAt ?? a.updatedAt) ||
              b.number - a.number,
          )
          .slice(0, 60)
      : rank(filtered, ids.length ? undefined : i.query).slice(0, 20);
    if (ids.length && !cards.length)
      return yield* error("not_found", "No card with that number that you can read.");
    const refs = i.show ? cards.map(actions.recordCard) : [];
    if (!p.remote && refs.length) {
      const body = yield* readRecordBody(i, refs, io, p.threadId);
      yield* actions.show(p.threadId, yield* uuid, body, cards[0]!.id);
    }
    if (!listing) return { cards: cards.map(details) };
    const receivedAt = yield* now;
    const detailsForList = cards.map(details);
    const summaries = detailsForList.map(
      ({ id, number, projectTitle, title, status, statusLine, finishedAt, updatedAt }) => ({
        environmentId: io.environmentId,
        label: "本机",
        id,
        number,
        projectTitle,
        title,
        status,
        statusLine,
        finishedAt,
        updatedAt,
        receivedAt,
      }),
    );
    const reminder = advise(p, { cards: detailsForList }).notice;
    const notice = [
      reminder && "请按卡号读详情。" + reminder,
      filtered.length > cards.length &&
        "还有 " + (filtered.length - cards.length) + " 张，加月份或关键词缩小范围",
    ]
      .filter(Boolean)
      .join("\n");
    return {
      cards: [],
      summaries,
      ...(notice ? { notice } : {}),
      ...(p.remote && refs.length ? { refs } : {}),
    };
  });
  /**
   * The computer a call is for. Agents put a project's id, or its computer's name, where the
   * computer's id belongs, and give up on the card when told that computer is not linked.
   */
  const computer = Effect.fn("TaskCardTools.computer")(function* (
    value: EnvironmentId,
    named: (value: EnvironmentId) => Effect.Effect<EnvironmentId>,
  ) {
    const here = (yield* io.projects).some((x) => x.id === (value as string));
    return here ? io.environmentId : yield* named(value);
  });
  return { open, update, read, automatic, resolve, attach, computer };
}
export type Api = ReturnType<typeof make>;
