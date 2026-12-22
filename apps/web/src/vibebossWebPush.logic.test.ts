import { describe, expect, it, vi } from "vite-plus/test";

import {
  base64UrlToBytes,
  checkWebPush,
  disableWebPush,
  enableWebPush,
  rememberPairReturnPath,
  resolveWebPushSurface,
  sanitizeThreadReturnPath,
  shouldShowWebPushPrompt,
  takePairReturnPath,
  type WebPushApi,
  type WebPushBrowser,
} from "./vibebossWebPush.logic";

const KEY =
  "BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFgDzkrxZJjSgSnfckjBJuBkr3qBUYIHBQFLXYp5Nksh8U";
const OTHER_KEY = "BOtherKey" + "A".repeat(78);
const IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1";

function fakeSubscription(key: string, endpoint = "https://web.push.apple.com/abc") {
  return {
    endpoint,
    options: { applicationServerKey: base64UrlToBytes(key).buffer },
    toJSON: () => ({ endpoint, keys: { p256dh: "B" + "p".repeat(86), auth: "a".repeat(22) } }),
    unsubscribe: vi.fn(async () => true),
  };
}

function fakeBrowser(input: {
  permission?: NotificationPermission;
  answer?: NotificationPermission;
  existing?: ReturnType<typeof fakeSubscription> | null;
  created?: ReturnType<typeof fakeSubscription>;
}) {
  const log: string[] = [];
  let current = input.existing ?? null;
  const pushManager = {
    getSubscription: vi.fn(async () => current),
    subscribe: vi.fn(async () => {
      log.push("subscribe");
      current = input.created ?? fakeSubscription(KEY);
      return current;
    }),
  };
  const registration = { pushManager } as unknown as ServiceWorkerRegistration;
  const browser: WebPushBrowser = {
    permission: () => input.permission ?? "default",
    requestPermission: vi.fn(async () => {
      log.push("permission");
      return input.answer ?? "granted";
    }),
    registration: async () => registration,
  };
  return { browser, registration, pushManager, log };
}

function fakeApi(overrides: Partial<WebPushApi> = {}, log: string[] = []) {
  const api: WebPushApi = {
    config: vi.fn(async () => ({ publicKey: KEY })),
    status: vi.fn(async () => ({ registered: true })),
    subscribe: vi.fn(async () => {
      log.push("register");
      return { registered: true };
    }),
    unsubscribe: vi.fn(async () => ({ registered: false })),
    test: vi.fn(async () => ({ accepted: true })),
    ...overrides,
  };
  return api;
}

describe("resolveWebPushSurface", () => {
  const base = { maxTouchPoints: 5, electron: false, pushSupported: true };
  it("shows the install guide in iPhone Safari and the switch in the home screen app", () => {
    expect(resolveWebPushSurface({ ...base, userAgent: IPHONE, standalone: false })).toBe(
      "needs-install",
    );
    expect(resolveWebPushSurface({ ...base, userAgent: IPHONE, standalone: true })).toBe(
      "installed",
    );
  });
  it("treats iPadOS's desktop user agent as Apple mobile", () => {
    const ipad = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15";
    expect(resolveWebPushSurface({ ...base, userAgent: ipad, standalone: false })).toBe(
      "needs-install",
    );
  });
  it("hides the row on desktop app, desktop browsers and Android", () => {
    expect(
      resolveWebPushSurface({ ...base, userAgent: IPHONE, standalone: true, electron: true }),
    ).toBe("hidden");
    expect(
      resolveWebPushSurface({
        ...base,
        maxTouchPoints: 0,
        userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/130",
        standalone: false,
      }),
    ).toBe("hidden");
    expect(
      resolveWebPushSurface({
        ...base,
        userAgent: "Mozilla/5.0 (Linux; Android 14) Chrome/130 Mobile",
        standalone: true,
      }),
    ).toBe("hidden");
  });
});

describe("enableWebPush", () => {
  it("asks for permission before waiting on anything, then subscribes and registers", async () => {
    const { browser, registration, log } = fakeBrowser({ answer: "granted" });
    const api = fakeApi({}, log);
    let release!: () => void;
    const prepared = new Promise<{ registration: ServiceWorkerRegistration; publicKey: string }>(
      (resolve) => {
        release = () => resolve({ registration, publicKey: KEY });
      },
    );
    const result = enableWebPush(browser, api, "zh", prepared);
    // Synchronously inside the click: the prompt is already requested.
    expect(browser.requestPermission).toHaveBeenCalledTimes(1);
    release();
    await expect(result).resolves.toBe("on");
    expect(log).toEqual(["permission", "subscribe", "register"]);
    expect(api.subscribe).toHaveBeenCalledWith(
      expect.objectContaining({ endpoint: "https://web.push.apple.com/abc", locale: "zh" }),
    );
  });

  it("does not report on when the server refuses the registration", async () => {
    const { browser, registration } = fakeBrowser({ answer: "granted" });
    const api = fakeApi({ subscribe: vi.fn(async () => Promise.reject(new Error("500"))) });
    await expect(
      enableWebPush(browser, api, "en", Promise.resolve({ registration, publicKey: KEY })),
    ).resolves.toBe("failed");
  });

  it("stops at a denied permission without subscribing", async () => {
    const { browser, registration, pushManager } = fakeBrowser({ answer: "denied" });
    const api = fakeApi();
    await expect(
      enableWebPush(browser, api, "en", Promise.resolve({ registration, publicKey: KEY })),
    ).resolves.toBe("denied");
    expect(pushManager.subscribe).not.toHaveBeenCalled();
    expect(api.subscribe).not.toHaveBeenCalled();
  });

  it("replaces a subscription made for another server key", async () => {
    const stale = fakeSubscription(OTHER_KEY);
    const { browser, registration, pushManager } = fakeBrowser({
      answer: "granted",
      existing: stale,
    });
    await enableWebPush(
      browser,
      fakeApi(),
      "en",
      Promise.resolve({ registration, publicKey: KEY }),
    );
    expect(stale.unsubscribe).toHaveBeenCalled();
    expect(pushManager.subscribe).toHaveBeenCalled();
  });
});

describe("checkWebPush", () => {
  it("is off when this browser has a subscription the server does not know", async () => {
    const { browser } = fakeBrowser({ permission: "granted", existing: fakeSubscription(KEY) });
    const api = fakeApi({ status: vi.fn(async () => ({ registered: false })) });
    await expect(checkWebPush(browser, api, "zh")).resolves.toBe("off");
  });
  it("is on only when both sides agree", async () => {
    const { browser } = fakeBrowser({ permission: "granted", existing: fakeSubscription(KEY) });
    await expect(checkWebPush(browser, fakeApi(), "zh")).resolves.toBe("on");
  });
  it("reports denied without contacting the server", async () => {
    const { browser } = fakeBrowser({ permission: "denied" });
    const api = fakeApi();
    await expect(checkWebPush(browser, api, "zh")).resolves.toBe("denied");
    expect(api.config).not.toHaveBeenCalled();
  });
  it("resubscribes when the server key changed", async () => {
    const stale = fakeSubscription(OTHER_KEY);
    const { browser, pushManager } = fakeBrowser({ permission: "granted", existing: stale });
    const api = fakeApi();
    await expect(checkWebPush(browser, api, "en")).resolves.toBe("on");
    expect(stale.unsubscribe).toHaveBeenCalled();
    expect(pushManager.subscribe).toHaveBeenCalled();
    expect(api.subscribe).toHaveBeenCalled();
  });
});

describe("disableWebPush", () => {
  it("removes the server record and the browser subscription", async () => {
    const subscription = fakeSubscription(KEY);
    const { browser } = fakeBrowser({ permission: "granted", existing: subscription });
    const api = fakeApi();
    await expect(disableWebPush(browser, api)).resolves.toBe("off");
    expect(api.unsubscribe).toHaveBeenCalledWith("https://web.push.apple.com/abc");
    expect(subscription.unsubscribe).toHaveBeenCalled();
  });
  it("still drops the browser subscription when the server call fails", async () => {
    const subscription = fakeSubscription(KEY);
    const { browser } = fakeBrowser({ permission: "granted", existing: subscription });
    const api = fakeApi({ unsubscribe: vi.fn(async () => Promise.reject(new Error("offline"))) });
    await expect(disableWebPush(browser, api)).resolves.toBe("off-on-phone");
    expect(subscription.unsubscribe).toHaveBeenCalled();
  });
  it("stays on when the browser cannot read its subscription", async () => {
    const { browser, pushManager } = fakeBrowser({ permission: "granted" });
    pushManager.getSubscription.mockRejectedValueOnce(new Error("temporary"));
    const api = fakeApi();
    await expect(disableWebPush(browser, api)).resolves.toBe("still-on");
    expect(api.unsubscribe).not.toHaveBeenCalled();
  });
  it("stays on when neither side drops the subscription, and is off once the server did", async () => {
    const subscription = fakeSubscription(KEY);
    subscription.unsubscribe.mockResolvedValue(false);
    const { browser } = fakeBrowser({ permission: "granted", existing: subscription });
    const offline = fakeApi({
      unsubscribe: vi.fn(async () => Promise.reject(new Error("offline"))),
    });
    await expect(disableWebPush(browser, offline)).resolves.toBe("still-on");
    await expect(disableWebPush(browser, fakeApi())).resolves.toBe("off");
  });
});

describe("shouldShowWebPushPrompt", () => {
  const state = {
    surface: "installed",
    status: "off",
    busy: false,
    promptDismissed: false,
  } as const;
  it("shows only before the permission is decided and until dismissed", () => {
    expect(shouldShowWebPushPrompt(state, "default")).toBe(true);
    expect(shouldShowWebPushPrompt(state, "granted")).toBe(false);
    expect(shouldShowWebPushPrompt(state, "denied")).toBe(false);
    expect(shouldShowWebPushPrompt({ ...state, promptDismissed: true }, "default")).toBe(false);
    expect(shouldShowWebPushPrompt({ ...state, surface: "needs-install" }, "default")).toBe(false);
  });
});

describe("pair return path", () => {
  it("accepts only same-site thread paths", () => {
    expect(sanitizeThreadReturnPath("/env-1/thread-1")).toBe("/env-1/thread-1");
    expect(sanitizeThreadReturnPath("/env%3A1/thread_1")).toBe("/env%3A1/thread_1");
    for (const bad of [
      "https://evil.example/env/thread",
      "//evil.example/thread",
      "/settings/general",
      "/env/thread/extra",
      "/env/thread?x=1",
      "/env/%2F%2Fevil",
      "/env/%E0%A4%A",
      "/onlyone",
      "javascript:alert(1)",
      null,
      42,
    ]) {
      expect(sanitizeThreadReturnPath(bad)).toBeNull();
    }
  });

  it("is used once and cleared by a non-thread visit", () => {
    const store = new Map<string, string>();
    const storage = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => void store.set(key, value),
      removeItem: (key: string) => void store.delete(key),
    } as unknown as Storage;
    rememberPairReturnPath("/env-1/thread-1", storage);
    expect(takePairReturnPath(storage)).toBe("/env-1/thread-1");
    expect(takePairReturnPath(storage)).toBeNull();
    rememberPairReturnPath("/env-1/thread-1", storage);
    rememberPairReturnPath("/", storage);
    expect(takePairReturnPath(storage)).toBeNull();
  });
});
