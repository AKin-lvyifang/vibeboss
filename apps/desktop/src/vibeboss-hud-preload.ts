// oxlint-disable effecttsgo/global-timers -- A sandboxed preload has no Effect runtime.
// The HUD page has no script of its own (its CSP forbids any), so this sandboxed preload draws it.
import type {
  VibeBossHudAction,
  VibeBossHudRow,
  VibeBossHudSnapshot,
} from "@t3tools/contracts/vibebossHud";
import { ipcRenderer } from "electron";

import { VIBEBOSS_HUD_WINDOW_CHANNEL } from "./ipc/channels.ts";
import { HUD_DESTINATION_ICONS, HUD_ICONS, HUD_PROVIDER_ICONS } from "./vibeboss/hudIcons.ts";
import {
  hudClientRequestId,
  hudEarCounts,
  type HudMemoryCard,
  hudMemoryCards,
  hudMemoryPending,
} from "./vibeboss/hudMemory.ts";
import { type HudTab, hudTodoKey, pendingTodoPeek, tabOnOpen } from "./vibeboss/hudTodos.ts";

interface HudLayout {
  readonly notchWidth: number;
  readonly barHeight: number;
}
interface HudState {
  readonly snapshot: VibeBossHudSnapshot;
  readonly layout: HudLayout;
}

const PEEK_MS = 6_000;
// Just long enough to cross the gap between the bar and a row without the panel blinking.
const CLOSE_DELAY_MS = 40;
const MAX_INLINE_OPTIONS = 3;

let state: HudState | null = null;
let open = false;
let tab: HudTab = "threads";
let peekKey: string | null = null;
let peekTodo: string | null = null;
let todoPeekTimer: ReturnType<typeof setTimeout> | undefined;
// Reminders already drawn. Only render adds to it, at the moment it draws the row, so a reminder
// that arrives while the panel is open or before its row is listed waits instead of being lost.
const shownNotices = new Set<string>();
let peekTimer: ReturnType<typeof setTimeout> | undefined;
let closeTimer: ReturnType<typeof setTimeout> | undefined;
let previewTimer: ReturnType<typeof setTimeout> | undefined;
let knownDone: ReadonlySet<string> | null = null;
let mouseInside = false;

const send = (message: unknown) => ipcRenderer.send(VIBEBOSS_HUD_WINDOW_CHANNEL, message);
const act = (action: VibeBossHudAction) => send({ kind: "action", action });

type Child = Node | string | null | undefined | false;
function h(tag: string, className: string, ...children: ReadonlyArray<Child>) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  for (const child of children) if (child) element.append(child);
  return element;
}
// Only ever called with the constant markup from hudIcons.ts.
function icon(markup: string, className: string) {
  const element = h("span", `icon ${className}`);
  element.innerHTML = markup;
  return element;
}
function button(label: string, className: string, onClick: () => void) {
  const element = h("button", className, label);
  element.addEventListener("click", (event) => {
    event.stopPropagation();
    onClick();
  });
  return element;
}

function avatar(snapshot: VibeBossHudSnapshot, nod: boolean) {
  if (!snapshot.avatar) return null;
  const image = h("img", `avatar ${snapshot.avatarShape}${nod ? " nod" : ""}`) as HTMLImageElement;
  image.src = snapshot.avatar;
  image.alt = "";
  return image;
}

function openThread(row: VibeBossHudRow, proposalId?: string) {
  const { environmentId, threadId } = row;
  act(
    row.memoryItems
      ? { type: "memory-open", environmentId, threadId, proposalId }
      : { type: "open", environmentId, threadId },
  );

  open = false;
  if (peekKey === row.key) peekKey = null;
  render();
}

function rowElement(row: VibeBossHudRow, kind: string, snapshot: VibeBossHudSnapshot) {
  const { labels } = snapshot;
  const ref = { environmentId: row.environmentId, threadId: row.threadId };
  const lead =
    kind === "attention"
      ? icon(row.question ? HUD_ICONS.question : HUD_ICONS.hand, "warn")
      : kind === "error"
        ? icon(HUD_ICONS.alert, "err")
        : kind === "working"
          ? icon(HUD_ICONS.working, "dim spin")
          : icon(HUD_ICONS.done, "ok");
  const sub = h("div", "sub", row.question && row.detail ? labels.asks : null, row.detail);
  if (row.code) sub.append(" ", h("code", "", row.code));
  const body = h(
    "div",
    "grow",
    h("div", "line", h("span", "title", row.title), " ", h("span", "agent", row.agent)),
    row.detail || row.code ? sub : null,
  );
  if (row.progress && row.progress.total > 0) {
    const fill = h("i", "");
    fill.style.width = `${Math.min(100, (row.progress.done / row.progress.total) * 100)}%`;
    body.append(h("div", "bar", fill));
  }
  const element = h("div", "row", lead, body);
  element.addEventListener("click", () => openThread(row));
  const { approvalRequestId, question } = row;
  if (approvalRequestId) {
    element.append(
      button(labels.decline, "pill", () =>
        act({ type: "decline", ...ref, requestId: approvalRequestId }),
      ),
      button(labels.approve, "pill primary", () =>
        act({ type: "approve", ...ref, requestId: approvalRequestId }),
      ),
    );
  } else if (
    question &&
    question.options.length > 0 &&
    question.options.length <= MAX_INLINE_OPTIONS
  ) {
    element.classList.add("wrap");
    element.append(
      h(
        "span",
        "options",
        ...question.options.map((option, index) =>
          button(option.label, index === 0 ? "pill primary" : "pill", () =>
            act({
              type: "answer",
              ...ref,
              requestId: question.requestId,
              questionId: question.questionId,
              value: option.value,
            }),
          ),
        ),
      ),
    );
  }
  const fragment = document.createDocumentFragment();
  fragment.append(element);
  for (const child of row.children ?? []) {
    const childRow = h(
      "div",
      "row child",
      icon(HUD_ICONS.child, "dim"),
      h("div", "grow line", h("span", "", child.title), " ", h("span", "agent", child.detail)),
    );
    childRow.addEventListener("click", () => openThread(row));
    fragment.append(childRow);
  }
  return fragment;
}

type HudMemoryItem = NonNullable<VibeBossHudRow["memoryItems"]>[number];

function diffLine(sign: "m" | "p", parts: ReadonlyArray<{ text: string; changed: boolean }>) {
  return h(
    "div",
    sign,
    sign === "m" ? "− " : "+ ",
    ...parts.map((part) => (part.changed ? h("mark", "", part.text) : part.text)),
  );
}

function memoryItemElement(
  row: VibeBossHudRow,
  item: HudMemoryItem,
  snapshot: VibeBossHudSnapshot,
) {
  const { labels } = snapshot;
  const ref = {
    environmentId: row.environmentId,
    threadId: row.threadId,
    proposalId: item.proposalId,
    itemId: item.itemId,
    expectedItemRevision: item.itemRevision,
  };
  if (item.state !== "pending") {
    const saved = item.state === "saved";
    return h(
      "div",
      "mem done",
      icon(saved ? HUD_ICONS.check : HUD_ICONS.x, saved ? "ok" : ""),
      h("span", "el", item.text),
      h("span", "", (saved ? labels.memorySaved : labels.memoryNotSaved) ?? ""),
      button(labels.memoryUndo ?? "", "link", () =>
        act({ type: "memory-undo", ...ref, clientRequestId: hudClientRequestId() }),
      ),
    );
  }
  const body = item.diff
    ? h("div", "df", diffLine("m", item.diff.before), diffLine("p", item.diff.after))
    : h("div", "tx", item.text);
  const element = h(
    "div",
    "mem",
    body,
    h(
      "div",
      "ft",
      h(
        "span",
        "dst",
        icon(HUD_DESTINATION_ICONS[item.destinationKind ?? "file"], ""),
        h("span", "", item.scope ? `${item.destination} · ${item.scope}` : item.destination),
      ),
      button(labels.memorySkip ?? "", "pill", () =>
        act({ type: "memory-decline", ...ref, clientRequestId: hudClientRequestId() }),
      ),
      // A change is saved only once its before and after are on screen.
      item.unseenChange
        ? null
        : button(item.acceptLabel ?? labels.memorySave ?? "", "pill primary", () =>
            act({ type: "memory-accept", ...ref, clientRequestId: hudClientRequestId() }),
          ),
    ),
  );
  element.addEventListener("click", () => openThread(row, item.proposalId));
  return element;
}

function saveAllButton(row: VibeBossHudRow, card: HudMemoryCard, label: string) {
  return button(label, "pill", () =>
    act({
      type: "memory-accept-all",
      environmentId: row.environmentId,
      threadId: row.threadId,
      proposalId: card.proposalId,
      expectedProposalRevision: card.revision,
      clientRequestId: hudClientRequestId(),
    }),
  );
}

/**
 * A thread with memory to confirm: the row opens it, each item below is answered in place. Each
 * card keeps its own "Save all"; with one card it sits on the row, as in the thread.
 */
function memoryRowElement(row: VibeBossHudRow, snapshot: VibeBossHudSnapshot) {
  const pending = hudMemoryPending(row);
  const cards = hudMemoryCards(row);
  const saveAll = snapshot.labels.memorySaveAll;
  const sub = h("div", "sub", row.agent, row.detail ? ` · ${row.detail}` : "");
  const element = h(
    "div",
    "row",
    icon(HUD_ICONS.bookmark, pending > 0 ? "warn" : "dim"),
    h("div", "grow", h("div", "line title", row.title), sub),
  );
  element.addEventListener("click", () => openThread(row));
  const [only] = cards;
  if (cards.length === 1 && only?.canSaveAll && saveAll) {
    element.append(saveAllButton(row, only, saveAll));
  }
  const fragment = document.createDocumentFragment();
  fragment.append(element);
  for (const card of cards) {
    if (cards.length > 1 && card.canSaveAll && saveAll) {
      fragment.append(h("div", "memcard", saveAllButton(row, card, saveAll)));
    }
    for (const item of card.items) fragment.append(memoryItemElement(row, item, snapshot));
  }
  return fragment;
}

function threadsPanel(snapshot: VibeBossHudSnapshot) {
  const fragment = document.createDocumentFragment();
  for (const group of snapshot.groups) {
    if (group.rows.length === 0) continue;
    fragment.append(
      h(
        "div",
        "group",
        group.label,
        group.kind === "done"
          ? button(snapshot.labels.clear, "pill", () => act({ type: "clear-done" }))
          : null,
      ),
      ...group.rows.map((row) =>
        row.memoryItems !== undefined
          ? memoryRowElement(row, snapshot)
          : rowElement(row, group.kind, snapshot),
      ),
    );
  }
  if (!fragment.hasChildNodes()) fragment.append(h("div", "group", snapshot.labels.idle));
  return fragment;
}

function usagePanel(snapshot: VibeBossHudSnapshot) {
  const fragment = document.createDocumentFragment();
  for (const account of snapshot.usage) {
    const mark = HUD_PROVIDER_ICONS[account.driver];
    fragment.append(
      h(
        "div",
        "group",
        h("span", "account", mark ? icon(mark, "") : null, account.name),
        h("span", "agent", account.plan),
      ),
    );
    for (const window of account.windows) {
      const low = window.remainingPercent <= 10;
      const fill = h("i", low ? "low" : "");
      fill.style.width = `${Math.max(0, Math.min(100, window.remainingPercent))}%`;
      fragment.append(
        h(
          "div",
          "row static",
          h(
            "div",
            "grow",
            h(
              "div",
              "spread",
              h("span", "", window.label),
              h(
                "span",
                low ? "warn" : "",
                window.remaining,
                window.resets ? h("span", "agent", ` · ${window.resets}`) : null,
              ),
            ),
            h("div", "bar", fill),
          ),
        ),
      );
    }
  }
  if (!fragment.hasChildNodes()) fragment.append(h("div", "group", snapshot.labels.noUsage));
  return fragment;
}

type HudTodo = NonNullable<VibeBossHudSnapshot["todos"]>[number];

function todoRow(todo: HudTodo, snapshot: VibeBossHudSnapshot) {
  const ref = { environmentId: todo.environmentId, todoId: todo.todoId };
  const element = h(
    "div",
    "row",
    icon(HUD_ICONS.flag, "warn"),
    h(
      "div",
      "grow",
      h("div", "line title", todo.title),
      todo.reason ? h("div", "sub", todo.reason) : null,
    ),
    button(todo.snoozeLabel, "pill", () =>
      act({ type: "todo-snooze", ...ref, snooze: todo.snooze }),
    ),
    button(snapshot.labels.todoDone ?? "", "pill primary", () =>
      act({ type: "todo-done", ...ref }),
    ),
  );
  element.addEventListener("click", () => {
    act({ type: "todo-open", ...ref });
    open = false;
    peekTodo = null;
    render();
  });
  return element;
}

function todosPanel(snapshot: VibeBossHudSnapshot) {
  const fragment = document.createDocumentFragment();
  const todos = snapshot.todos ?? [];
  const environmentId = todos[0]?.environmentId;
  if (todos.length > 1 && environmentId !== undefined && snapshot.labels.todoDoneAll) {
    fragment.append(
      h(
        "div",
        "group",
        snapshot.labels.todoNow ?? "",
        button(snapshot.labels.todoDoneAll, "pill", () =>
          act({ type: "todo-done-all", environmentId }),
        ),
      ),
    );
  }
  for (const todo of todos) fragment.append(todoRow(todo, snapshot));
  if (!fragment.hasChildNodes()) {
    fragment.append(h("div", "empty", snapshot.labels.noTodos ?? ""));
  }
  return fragment;
}

function tabs(snapshot: VibeBossHudSnapshot) {
  const tabButton = (id: HudTab, label: string) =>
    button(label, tab === id ? "on" : "", () => {
      tab = id;
      if (id === "usage") act({ type: "refresh-usage" });
      render();
    });
  const todoCount = snapshot.todos?.length ?? 0;
  const threadsTab = tabButton("threads", snapshot.labels.threads);
  const attention = snapshot.attentionCount ?? 0;
  if (attention > 0) threadsTab.append(h("span", "count", String(attention)));
  const todoTab = snapshot.labels.todos ? tabButton("todos", snapshot.labels.todos) : null;
  if (todoTab && todoCount > 0) todoTab.append(h("span", "count", String(todoCount)));
  const customize = snapshot.labels.customize
    ? button(snapshot.labels.customize, "customize", () => {
        act({ type: "customize" });
        open = false;
        render();
      })
    : null;
  return h(
    "div",
    "tabs",
    h("span", "seg", threadsTab, todoTab, tabButton("usage", snapshot.labels.usage)),
    customize,
  );
}

// One spring drives the whole shape, so a change of mind mid-motion carries its speed over
// instead of restarting. CSS transitions cannot do that, which is what made it look staged.
const stiffnessFor = (response: number) => ((2 * Math.PI) / response) ** 2;
// Opening is quick with a small bounce; closing is quicker still and does not bounce.
const GROW_STIFFNESS = stiffnessFor(0.34);
const SHRINK_STIFFNESS = stiffnessFor(0.26);
const BOUNCY_DAMPING = 0.72;
const SETTLED = 0.05;
const BAR_RADIUS = 13;
const PANEL_RADIUS = 20;
const PANEL_WIDTH = 480;
const LEAVE_MS = 200;

interface Shape {
  left: number;
  width: number;
  height: number;
  radius: number;
}
const SHAPE_KEYS = ["left", "width", "height", "radius"] as const;
const current: Shape = { left: 0, width: 0, height: 0, radius: BAR_RADIUS };
const velocity: Shape = { left: 0, width: 0, height: 0, radius: 0 };
let rest: Shape = { ...current };
let target: Shape = { ...current };
let bouncy = true;
let expanded = false;
let animationFrame = 0;
let lastTick = 0;
let lastMode = "";
let lastEars = "";
let rightEarWidth = 0;
let notchHalfWidth = 0;

function paint() {
  const blob = document.querySelector<HTMLElement>(".blob");
  const stage = document.querySelector<HTMLElement>(".stage");
  if (!blob || !stage) return;
  blob.style.left = `${current.left}px`;
  blob.style.width = `${Math.max(0, current.width)}px`;
  blob.style.height = `${Math.max(0, current.height)}px`;
  blob.style.borderRadius = `0 0 ${current.radius}px ${current.radius}px`;
  // The content stays put on screen while the shape around it moves and clips it.
  stage.style.left = `${-current.left}px`;
  // The ears ride the shape's two edges, so opening carries them out to the panel's corners.
  const left = stage.querySelector<HTMLElement>(".ear:not(.end)");
  const right = stage.querySelector<HTMLElement>(".ear.end");
  if (left) left.style.left = `${current.left}px`;
  if (right) {
    const edge = current.left + current.width;
    // A longer status can arrive before the spring has made room for it beside the notch.
    const start =
      notchHalfWidth > 0 ? Math.max(notchHalfWidth, edge - rightEarWidth) : edge - rightEarWidth;
    right.style.left = `${start}px`;
    if (notchHalfWidth > 0) right.style.width = `${Math.max(0, edge - start)}px`;
  }
}

function tick(now: number) {
  // A late frame catches up in small steps, so a hiccup never turns into slow motion.
  const elapsed = Math.min(0.1, (now - lastTick) / 1000);
  const steps = Math.max(1, Math.ceil(elapsed / 0.008));
  lastTick = now;
  const stiffness = bouncy ? GROW_STIFFNESS : SHRINK_STIFFNESS;
  const damping = 2 * (bouncy ? BOUNCY_DAMPING : 1) * Math.sqrt(stiffness);
  let moving = false;
  for (const key of SHAPE_KEYS) {
    for (let step = 0; step < steps; step++) {
      const force = -stiffness * (current[key] - target[key]) - damping * velocity[key];
      velocity[key] += force * (elapsed / steps);
      current[key] += velocity[key] * (elapsed / steps);
    }
    if (Math.abs(velocity[key]) > SETTLED || Math.abs(current[key] - target[key]) > SETTLED) {
      moving = true;
    } else {
      current[key] = target[key];
      velocity[key] = 0;
    }
  }
  paint();
  // Stops at rest so an idle HUD repaints nothing.
  animationFrame = moving ? requestAnimationFrame(tick) : 0;
}

function aim(motion: VibeBossHudSnapshot["motion"]) {
  bouncy = motion !== "subtle" && rest.width * rest.height >= target.width * target.height;
  target = { ...rest };
  if (motion === "none") {
    if (animationFrame) cancelAnimationFrame(animationFrame);
    animationFrame = 0;
    for (const key of SHAPE_KEYS) {
      current[key] = target[key];
      velocity[key] = 0;
    }
    paint();
    return;
  }
  if (animationFrame === 0) {
    lastTick = performance.now();
    animationFrame = requestAnimationFrame(tick);
  }
}

function render() {
  const root = document.getElementById("hud");
  if (!root || !state) return;
  const { snapshot, layout } = state;
  const style = snapshot.style ?? "classic";
  const motion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
    ? "none"
    : (snapshot.motion ?? "theme");
  root.dataset.style = style === "classic" && snapshot.palette ? "palette" : style;
  root.dataset.motion = motion;
  const palette = snapshot.palette;
  root.dataset.mode = palette?.dark === false ? "light" : "dark";
  for (const key of ["canvas", "surface", "text", "accent", "accentForeground"] as const) {
    root.style.setProperty("--hud-" + key, palette?.[key] ?? "");
  }
  const square =
    snapshot.corners === "square" ||
    ((snapshot.corners ?? "auto") === "auto" && (style === "mecha" || style === "salvage"));
  const round = snapshot.corners === "round";
  const notch = layout.notchWidth > 0;
  const peekRow =
    peekKey === null || !snapshot.enabled
      ? undefined
      : snapshot.groups
          .find((group) => group.kind === "done")
          ?.rows.find((row) => row.key === peekKey);
  if (peekTodo === null && !open && snapshot.enabled && !snapshot.doNotDisturb) {
    // oxlint-disable-next-line effecttsgo/global-date -- a sandboxed preload has no Effect clock.
    const pending = pendingTodoPeek(snapshot, shownNotices, Date.now());
    if (pending) {
      shownNotices.add(pending.noticeKey);
      peekTodo = hudTodoKey(pending.todo);
      peekKey = null;
      clearTimeout(todoPeekTimer);
      todoPeekTimer = setTimeout(() => {
        peekTodo = null;
        render();
      }, PEEK_MS);
    }
  }
  const peekTodoRow =
    peekTodo === null || !snapshot.enabled || snapshot.doNotDisturb
      ? undefined
      : snapshot.todos?.find((todo) => hudTodoKey(todo) === peekTodo);
  const todoCount = snapshot.enabled ? (snapshot.todos?.length ?? 0) : 0;
  const attentionCount = snapshot.enabled ? (snapshot.attentionCount ?? 0) : 0;
  let stage = root.querySelector<HTMLElement>(".stage");
  if (!stage) {
    stage = h("div", "stage");
    root.replaceChildren(h("div", "blob", stage));
  }
  root.style.setProperty("--bar", `${layout.barHeight}px`);
  root.style.setProperty("--panel", `${PANEL_WIDTH}px`);
  // Each side stays within the panel, so a long status never pushes the bar out of the window.
  root.style.setProperty("--ear-max", `${(PANEL_WIDTH - layout.notchWidth) / 2}px`);

  const showOpen = open && snapshot.enabled;
  const quiet = !showOpen && snapshot.enabled && snapshot.doNotDisturb;
  const collapsed = snapshot.enabled ? snapshot.collapsed : null;
  // Left says who (the avatar), right says what; the right side hugs its outer edge.
  // The open panel keeps the same top row as the closed bar.
  const left = h("div", "ear");
  const right = h("div", "ear end");
  if (snapshot.enabled && snapshot.doNotDisturb) {
    left.append(avatar(snapshot, false) ?? "");
    right.append(icon(HUD_ICONS.moon, "dim"));
  } else if (peekTodoRow && !showOpen) {
    // A reminder: the ear only says it is time; the row below names the to-do.
    left.append(avatar(snapshot, true) ?? "");
    right.append(h("b", "warn", snapshot.labels.todoNow ?? ""));
  } else if (peekRow && !showOpen) {
    // The row below already names the thread; repeating it here pushed the bar off-centre.
    left.append(avatar(snapshot, false) ?? "");
    right.append(h("span", "ok", snapshot.labels.finished));
  } else if (hudEarCounts(snapshot) && (todoCount > 0 || attentionCount > 0)) {
    // With anything waiting on the user, the status moves beside the avatar and the right ear
    // counts what waits: the same number as the Threads tab, then reminders.
    const urgent = !showOpen && (collapsed?.tone === "attention" || collapsed?.tone === "error");
    left.append(avatar(snapshot, urgent) ?? "");
    if (collapsed) {
      const tone = collapsed.tone === "error" ? "err" : collapsed.tone === "working" ? "" : "warn";
      left.append(h("b", tone, collapsed.text));
    }
    if (attentionCount > 0) {
      right.append(icon(HUD_ICONS.hand, "warn"), h("b", "warn", String(attentionCount)));
    }
    if (todoCount > 0) {
      right.append(icon(HUD_ICONS.flag, "warn"), h("b", "warn", String(todoCount)));
    }
  } else if (collapsed) {
    const urgent = !showOpen && (collapsed.tone === "attention" || collapsed.tone === "error");
    left.append(avatar(snapshot, urgent) ?? "");
    const tone = collapsed.tone === "error" ? "err" : collapsed.tone === "working" ? "" : "warn";
    right.append(h("b", tone, collapsed.text));
  }
  let panel: HTMLElement | null = null;
  if (showOpen) {
    if (tab === "todos" && !snapshot.labels.todos) tab = "threads";
    panel = h("div", "panel", tabs(snapshot));
    panel.append(
      tab === "usage"
        ? usagePanel(snapshot)
        : tab === "todos"
          ? todosPanel(snapshot)
          : threadsPanel(snapshot),
    );
  } else if (peekTodoRow) {
    panel = h("div", "panel peek", todoRow(peekTodoRow, snapshot));
  } else if (peekRow) {
    panel = h("div", "panel peek", rowElement(peekRow, "done", snapshot));
  }
  // Snapshots arrive while the panel is open; only a change of view fades its content.
  const mode = showOpen ? tab : peekTodoRow ? "peek-todo" : peekRow ? "peek" : "closed";
  const changed = mode !== lastMode;
  const scrollTop = !changed && panel ? stage.querySelector(".panel:not(.leave)")?.scrollTop : 0;
  lastMode = mode;
  // Hide a completion immediately when do not disturb is enabled, even if it is fading out.
  const outgoingPanel = quiet ? ".panel:not(.peek)" : ".panel";
  const leaving =
    motion === "none"
      ? []
      : changed
        ? [...stage.querySelectorAll<HTMLElement>(`${outgoingPanel}:not(.leave)`)].map((old) => {
            // The old panel fades while the shape closes over it, rather than vanishing first.
            old.classList.add("leave");
            setTimeout(() => old.remove(), LEAVE_MS);
            return old;
          })
        : [...stage.querySelectorAll<HTMLElement>(`${outgoingPanel}.leave`)];
  if (changed) panel?.classList.add("enter");
  // The ears only fade when what they say changes, not when they slide out with the panel.
  const ears = `${left.childElementCount}|${right.textContent}|${right.childElementCount}`;
  if (ears !== lastEars) for (const ear of [left, right]) ear.classList.add("enter");
  lastEars = ears;
  stage.replaceChildren(...leaving, left, right, ...(panel ? [panel] : []));
  if (panel && scrollTop) panel.scrollTop = scrollTop;

  if (notch) {
    // Both ears take the wider one's width so the notch always sits in the middle.
    const ear = Math.ceil(
      Math.max(left.getBoundingClientRect().width, right.getBoundingClientRect().width),
    );
    left.style.width = right.style.width = `${ear}px`;
    right.style.overflow = "hidden";
  }
  const leftWidth = notch ? Math.max(left.offsetWidth, right.offsetWidth) : left.offsetWidth;
  const rightWidth = notch ? leftWidth : right.offsetWidth;
  rightEarWidth = rightWidth;
  // Without a notch the two ears meet at an offset that keeps the whole bar centered.
  notchHalfWidth = layout.notchWidth / 2;
  const center = notch ? 0 : (leftWidth - rightWidth) / 2;
  const barWidth = leftWidth + rightWidth + layout.notchWidth;
  expanded = panel !== null;
  rest = panel
    ? {
        left: -PANEL_WIDTH / 2,
        width: PANEL_WIDTH,
        height: layout.barHeight + panel.offsetHeight,
        radius: square ? 4 : round ? 26 : PANEL_RADIUS,
      }
    : {
        left: center - notchHalfWidth - leftWidth,
        width: barWidth,
        height: barWidth > 0 && snapshot.enabled ? layout.barHeight : 0,
        radius: square ? 4 : round ? layout.barHeight / 2 : BAR_RADIUS,
      };
  paint();
  aim(motion);
}

function receive(next: HudState) {
  if (
    next.snapshot.previewId &&
    next.snapshot.previewId !== state?.snapshot.previewId &&
    !mouseInside
  ) {
    clearTimeout(closeTimer);
    clearTimeout(previewTimer);
    open = true;
    tab = "threads";
    previewTimer = setTimeout(() => {
      open = false;
      render();
    }, PEEK_MS);
  }
  const done = new Set(
    next.snapshot.groups
      .filter((group) => group.kind === "done")
      .flatMap((group) => group.rows)
      .map((row) => row.key),
  );
  if (next.snapshot.doNotDisturb) {
    clearTimeout(peekTimer);
    clearTimeout(todoPeekTimer);
    peekKey = null;
    peekTodo = null;
  } else if (knownDone && !open && peekTodo === null) {
    // The first snapshot only records what was already finished; later arrivals peek.
    const fresh = [...done].find((key) => !knownDone?.has(key));
    if (fresh) {
      peekKey = fresh;
      clearTimeout(peekTimer);
      peekTimer = setTimeout(() => {
        peekKey = null;
        render();
      }, PEEK_MS);
    }
  }
  knownDone = done;
  state = next;
  render();
}

function setMouseInside(inside: boolean) {
  if (inside === mouseInside) return;
  mouseInside = inside;
  // The window is click-through except while the pointer is over something we drew.
  send({ kind: "mouse", inside });
  clearTimeout(closeTimer);
  clearTimeout(previewTimer);
  if (inside) {
    if (!open) {
      open = true;
      tab = tabOnOpen(tab, peekTodo !== null, !!state?.snapshot.labels.todos);
      peekTodo = null;
      render();
    }
  } else {
    closeTimer = setTimeout(() => {
      open = false;
      render();
    }, CLOSE_DELAY_MS);
  }
}

window.addEventListener("DOMContentLoaded", () => {
  document.addEventListener("mousemove", (event) => {
    const x = event.clientX - window.innerWidth / 2;
    // Judged against the resting shape, so a bounce never flickers the hover.
    const margin = expanded ? 10 : 0;
    setMouseInside(
      rest.height > 0 &&
        x >= rest.left - margin &&
        x <= rest.left + rest.width + margin &&
        event.clientY <= rest.height + margin,
    );
  });
  document.addEventListener("mouseleave", () => setMouseInside(false));
  ipcRenderer.on(VIBEBOSS_HUD_WINDOW_CHANNEL, (_event, next: HudState) => receive(next));
  send({ kind: "ready" });
});
