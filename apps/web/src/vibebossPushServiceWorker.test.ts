// oxlint-disable effecttsgo/node-builtin-import -- loads the static service worker file and runs it in a sandbox.
import * as NodeFS from "node:fs";
import * as NodeVM from "node:vm";

import { describe, expect, it, vi } from "vite-plus/test";

const source = NodeFS.readFileSync(
  new URL("../public/vibeboss-push-sw.js", import.meta.url),
  "utf8",
);
const ORIGIN = "https://vb-1234.example.ts.net";

interface FakeClient {
  url: string;
  focus: ReturnType<typeof vi.fn>;
  postMessage: ReturnType<typeof vi.fn>;
}

function loadWorker(windows: FakeClient[] = []) {
  const handlers = new Map<string, (event: unknown) => void>();
  const showNotification = vi.fn(async () => undefined);
  const openWindow = vi.fn(async () => null);
  const self = {
    location: { origin: ORIGIN },
    registration: { showNotification },
    clients: { matchAll: vi.fn(async () => windows), openWindow, claim: vi.fn() },
    skipWaiting: vi.fn(),
    addEventListener: (type: string, handler: (event: unknown) => void) =>
      handlers.set(type, handler),
  };
  NodeVM.runInNewContext(source, { self, URL });
  const dispatch = async (type: string, event: Record<string, unknown>) => {
    let pending: Promise<unknown> = Promise.resolve();
    handlers.get(type)!({
      ...event,
      waitUntil: (promise: Promise<unknown>) => (pending = promise),
    });
    await pending;
  };
  const push = (data: unknown) =>
    dispatch("push", {
      data:
        data === undefined
          ? null
          : {
              json: () => {
                if (typeof data === "string") return JSON.parse(data);
                return data;
              },
            },
    });
  const click = (path: unknown) => {
    const close = vi.fn();
    return dispatch("notificationclick", { notification: { close, data: { path } } }).then(
      () => close,
    );
  };
  return { handlers, showNotification, openWindow, push, click };
}

const thread = (kind: string) => ({
  version: 1,
  kind,
  title: "做完了",
  body: "修复登录页白屏",
  tag: "vibeboss:env-1:thread-1",
  environmentId: "env 1",
  threadId: "thread/1",
});

describe("vibeboss push service worker", () => {
  it("handles only push and notification clicks; never fetch", () => {
    const { handlers } = loadWorker();
    expect([...handlers.keys()].toSorted()).toEqual([
      "activate",
      "install",
      "notificationclick",
      "push",
    ]);
  });

  it.each(["completed", "failed", "approval", "input"])(
    "shows a %s notification that opens the encoded thread path",
    async (kind) => {
      const worker = loadWorker();
      await worker.push(thread(kind));
      expect(worker.showNotification).toHaveBeenCalledWith("做完了", {
        body: "修复登录页白屏",
        tag: "vibeboss:env-1:thread-1",
        data: { path: "/env%201/thread%2F1" },
        icon: "/apple-touch-icon.png",
      });
    },
  );

  it("shows the test notification pointing at home", async () => {
    const worker = loadWorker();
    await worker.push({ version: 1, kind: "test", title: "测试通知", body: "VibeBoss", tag: "t" });
    expect(worker.showNotification).toHaveBeenCalledWith(
      "测试通知",
      expect.objectContaining({ data: { path: "/" } }),
    );
  });

  it.each([
    ["unparseable JSON", "{not json"],
    ["an unknown kind", { ...thread("completed"), kind: "other" }],
    ["a thread kind without ids", { ...thread("failed"), threadId: "" }],
    ["a newer version", { ...thread("completed"), version: 2 }],
    ["no data", undefined],
  ])("still shows a generic notification for %s", async (_label, data) => {
    const worker = loadWorker();
    await worker.push(data);
    expect(worker.showNotification).toHaveBeenCalledWith("VibeBoss", {
      body: "",
      data: { path: "/" },
      icon: "/apple-touch-icon.png",
    });
  });

  it("focuses an open window and routes it to the thread", async () => {
    const client: FakeClient = {
      url: `${ORIGIN}/settings/general`,
      focus: vi.fn(async () => client),
      postMessage: vi.fn(),
    };
    const worker = loadWorker([client]);
    const close = await worker.click("/env%201/thread%2F1");
    expect(close).toHaveBeenCalled();
    expect(client.postMessage).toHaveBeenCalledWith({
      type: "vibeboss-push-open",
      path: "/env%201/thread%2F1",
    });
    expect(client.focus).toHaveBeenCalled();
    expect(worker.openWindow).not.toHaveBeenCalled();
  });

  it("opens a new window when none is open", async () => {
    const worker = loadWorker();
    await worker.click("/env%201/thread%2F1");
    expect(worker.openWindow).toHaveBeenCalledWith(`${ORIGIN}/env%201/thread%2F1`);
  });

  it("never opens another origin from notification data", async () => {
    const worker = loadWorker();
    await worker.click("//evil.example/x");
    expect(worker.openWindow).toHaveBeenCalledWith(`${ORIGIN}/`);
  });
});
