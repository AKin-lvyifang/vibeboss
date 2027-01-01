// oxlint-disable effecttsgo/global-date -- the preload under test reads the browser clock, faked here.
import type { VibeBossHudSnapshot } from "@t3tools/contracts/vibebossHud";
import { expect, it, vi } from "vite-plus/test";

import { VIBEBOSS_HUD_WINDOW_CHANNEL } from "./ipc/channels.ts";

const hud = vi.hoisted(() => ({
  listener: null as ((event: unknown, state: unknown) => void) | null,
  send: vi.fn(),
}));
vi.mock("electron", () => ({
  ipcRenderer: {
    on: (channel: string, listener: (event: unknown, state: unknown) => void) => {
      if (channel === "desktop:vibeboss-hud-window") hud.listener = listener;
    },
    send: hud.send,
  },
}));

const START = Date.parse("2026-12-07T10:15:00.000Z");
/** The faked clock the preload reads. */
const clock = () => vi.getMockedSystemTime()?.getTime() ?? START;
vi.useFakeTimers({ now: START });
vi.stubGlobal("requestAnimationFrame", () => 0);
document.body.innerHTML = '<div id="hud"></div>';
await import("./vibeboss-hud-preload.ts");
window.dispatchEvent(new Event("DOMContentLoaded"));

const todo = (todoId: string) => ({
  todoId,
  environmentId: "env",
  title: `待办 ${todoId}`,
  reason: "过期 1 天",
  snooze: "tomorrow" as const,
  snoozeLabel: "明天再提",
});
const snapshot = (
  todos: ReadonlyArray<ReturnType<typeof todo>>,
  notice?: { readonly todoId: string; readonly at: number },
): VibeBossHudSnapshot => ({
  enabled: true,
  doNotDisturb: false,
  avatar: null,
  avatarShape: "square",
  collapsed: null,
  groups: [],
  usage: [],
  todos,
  ...(notice
    ? {
        todoNotice: {
          environmentId: "env",
          todoId: notice.todoId,
          at: new Date(notice.at).toISOString(),
        },
      }
    : {}),
  labels: {
    todos: "待办",
    todoDone: "完成",
    noTodos: "暂无提醒",
    todoNow: "现在该做",
    threads: "会话",
    usage: "额度",
    approve: "批准",
    decline: "拒绝",
    clear: "清除",
    idle: "空闲",
    finished: "已完成",
    asks: "问：",
    noUsage: "无",
  },
});
const send = (next: VibeBossHudSnapshot) =>
  hud.listener?.({}, { snapshot: next, layout: { notchWidth: 184, barHeight: 32 } });
const peeking = () =>
  document.querySelector(".panel.peek:not(.leave)")?.textContent?.includes("待办") ?? false;
const peekedTitle = () =>
  document.querySelector(".panel.peek:not(.leave) .title")?.textContent ?? null;
const openPanel = () =>
  document.dispatchEvent(
    new MouseEvent("mousemove", { clientX: window.innerWidth / 2, clientY: 5 }),
  );
const closePanel = async () => {
  document.dispatchEvent(new MouseEvent("mouseleave"));
  await vi.advanceTimersByTimeAsync(100);
};
const panelTab = () =>
  document.querySelector(".panel:not(.peek):not(.leave) .seg .on")?.textContent;
/** Lets any peek run out so the next case starts closed and quiet. */
const settle = async () => {
  await closePanel();
  await vi.advanceTimersByTimeAsync(10_000);
};

it("peeks once at a reminder whose first snapshot arrives before its row", async () => {
  // The HUD's very first snapshot already carries the claim; the row comes with the next list.
  send(snapshot([], { todoId: "a", at: clock() }));
  expect(peeking()).toBe(false);
  send(snapshot([todo("a")], { todoId: "a", at: clock() }));
  expect(peekedTitle()).toBe("待办 a");
  await vi.advanceTimersByTimeAsync(7_000);
  expect(peeking()).toBe(false);
  send(snapshot([todo("a")], { todoId: "a", at: clock() - 7_000 }));
  expect(peeking()).toBe(false);
  await settle();
});

it("keeps a reminder that arrives while the panel is open, and peeks once it closes", async () => {
  send(snapshot([todo("a"), todo("b")]));
  openPanel();
  expect(panelTab()).toBe("会话");
  const at = clock();
  send(snapshot([todo("a"), todo("b")], { todoId: "b", at }));
  // The user keeps the tab they were reading.
  expect(panelTab()).toBe("会话");
  expect(peeking()).toBe(false);
  await closePanel();
  expect(peekedTitle()).toBe("待办 b");
  await vi.advanceTimersByTimeAsync(7_000);
  expect(peeking()).toBe(false);
  send(snapshot([todo("a"), todo("b")], { todoId: "b", at }));
  expect(peeking()).toBe(false);
  await settle();
});

it("drops a reminder whose to-do was done before it could peek", async () => {
  send(snapshot([todo("c")]));
  openPanel();
  const at = clock();
  send(snapshot([todo("c")], { todoId: "c", at }));
  send(snapshot([], { todoId: "c", at }));
  await closePanel();
  expect(peeking()).toBe(false);
  await settle();
});

it("gives up on a reminder that had no chance to peek for ten minutes", async () => {
  send(snapshot([todo("d")]));
  openPanel();
  const at = clock();
  send(snapshot([todo("d")], { todoId: "d", at }));
  await vi.advanceTimersByTimeAsync(10 * 60_000);
  await closePanel();
  expect(peeking()).toBe(false);
  await settle();
});

it("uses the HUD window channel it was built for", () => {
  expect(VIBEBOSS_HUD_WINDOW_CHANNEL).toBe("desktop:vibeboss-hud-window");
});

it("changes the clipped strip, snaps without animation and preserves the transparent window", async () => {
  await settle();
  send({ ...snapshot([]), style: "mecha", corners: "square", motion: "none" });
  const root = document.getElementById("hud")!;
  const blob = root.querySelector<HTMLElement>(".blob")!;
  expect(root.dataset.style).toBe("mecha");
  expect(root.dataset.motion).toBe("none");
  expect(blob.style.borderRadius).toContain("4px");
  expect(blob.style.height).toBe("32px");
  openPanel();
  expect(blob.style.width).toBe("480px");
  send({ ...snapshot([]), style: "sketchbook", corners: "round", motion: "none" });
  expect(blob.style.borderRadius).toContain("26px");
  expect(document.body.style.background).toBe("");
  expect(root.style.background).toBe("");
  await closePanel();
  expect(root.querySelector(".leave")).toBeNull();
  expect(blob.style.borderRadius).toContain("16px");
  send(snapshot([]));
  expect(root.dataset.style).toBe("classic");
  const idle = snapshot([]);
  const preview: VibeBossHudSnapshot = {
    ...idle,
    labels: { ...idle.labels, customize: "自定义" },
    style: "sketchbook",
    palette: {
      dark: false,
      canvas: "#fffdf4",
      surface: "#fffef9",
      text: "#283447",
      accent: "#2459ae",
      accentForeground: "#ffffff",
    },
    motion: "none",
    previewId: 1,
  };
  send(preview);
  expect(root.dataset.mode).toBe("light");
  expect(root.style.getPropertyValue("--hud-canvas")).toBe("#fffdf4");
  expect(blob.style.width).toBe("480px");
  await vi.advanceTimersByTimeAsync(7000);
  send(preview);
  expect(root.querySelector(".panel")).toBeNull();
  send({ ...preview, previewId: 2 });
  root.querySelector<HTMLButtonElement>(".customize")!.click();
  expect(hud.send).toHaveBeenLastCalledWith(VIBEBOSS_HUD_WINDOW_CHANNEL, {
    kind: "action",
    action: { type: "customize" },
  });
  expect(root.querySelector(".panel")).toBeNull();
  send(idle);
  expect(root.style.getPropertyValue("--hud-canvas")).toBe("");
  await settle();
});
