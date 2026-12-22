import * as Effect from "effect/Effect";
import { useEffect, useSyncExternalStore } from "react";

import { isElectron } from "./env";
import { PrimaryEnvironmentHttpClient } from "./environments/primary/httpClient";
import { runPrimaryHttp } from "./lib/runtime";
import {
  checkWebPush,
  disableWebPush,
  enableWebPush,
  resolveWebPushSurface,
  sendTestWebPush,
  WEB_PUSH_SERVICE_WORKER_URL,
  webPushLocale,
  type WebPushApi,
  type WebPushBrowser,
  type WebPushDisableResult,
  type WebPushPlatform,
  type WebPushState,
  type WebPushStatus,
} from "./vibebossWebPush.logic";

const PROMPT_DISMISSED_KEY = "vibeboss:web-push-prompt-dismissed";

function livePlatform(): WebPushPlatform {
  if (typeof window === "undefined" || typeof navigator === "undefined") {
    return {
      userAgent: "",
      maxTouchPoints: 0,
      standalone: false,
      electron: true,
      pushSupported: false,
    };
  }
  const standalone =
    (navigator as Navigator & { standalone?: boolean }).standalone === true ||
    window.matchMedia?.("(display-mode: standalone)").matches === true;
  return {
    userAgent: navigator.userAgent,
    maxTouchPoints: navigator.maxTouchPoints ?? 0,
    standalone,
    electron: isElectron,
    pushSupported:
      window.isSecureContext &&
      "serviceWorker" in navigator &&
      "PushManager" in window &&
      typeof Notification !== "undefined",
  };
}

let registrationPromise: Promise<ServiceWorkerRegistration> | null = null;

const liveBrowser: WebPushBrowser = {
  permission: () => Notification.permission,
  requestPermission: () => Notification.requestPermission(),
  registration: () => {
    registrationPromise ??= navigator.serviceWorker
      .register(WEB_PUSH_SERVICE_WORKER_URL, { scope: "/" })
      .then(() => navigator.serviceWorker.ready);
    // A failed registration is retried on the next click.
    registrationPromise.catch(() => {
      registrationPromise = null;
    });
    return registrationPromise;
  },
};

const liveApi: WebPushApi = {
  config: () =>
    runPrimaryHttp(
      PrimaryEnvironmentHttpClient.pipe(
        Effect.flatMap((client) => client.webPush.config({ headers: {} })),
      ),
    ),
  status: (endpoint) =>
    runPrimaryHttp(
      PrimaryEnvironmentHttpClient.pipe(
        Effect.flatMap((client) => client.webPush.status({ headers: {}, payload: { endpoint } })),
      ),
    ),
  subscribe: (payload) =>
    runPrimaryHttp(
      PrimaryEnvironmentHttpClient.pipe(
        Effect.flatMap((client) => client.webPush.subscribe({ headers: {}, payload })),
      ),
    ),
  unsubscribe: (endpoint) =>
    runPrimaryHttp(
      PrimaryEnvironmentHttpClient.pipe(
        Effect.flatMap((client) =>
          client.webPush.unsubscribe({ headers: {}, payload: { endpoint } }),
        ),
      ),
    ),
  test: (endpoint) =>
    runPrimaryHttp(
      PrimaryEnvironmentHttpClient.pipe(
        Effect.flatMap((client) => client.webPush.test({ headers: {}, payload: { endpoint } })),
      ),
    ),
};

function readPromptDismissed() {
  try {
    return window.localStorage.getItem(PROMPT_DISMISSED_KEY) === "1";
  } catch {
    return false;
  }
}

const surface = resolveWebPushSurface(livePlatform());
let state: WebPushState = {
  surface,
  status: surface === "installed" ? "checking" : "unsupported",
  busy: false,
  promptDismissed: surface === "installed" ? readPromptDismissed() : true,
};
const listeners = new Set<() => void>();
let prepared: Promise<{ registration: ServiceWorkerRegistration; publicKey: string }> | null = null;
let checkStarted = false;

function setState(next: Partial<WebPushState>) {
  state = { ...state, ...next };
  for (const listener of listeners) listener();
}

function prepare() {
  prepared ??= Promise.all([liveBrowser.registration(), liveApi.config()]).then(
    ([registration, config]) => ({ registration, publicKey: config.publicKey }),
  );
  // A failed attempt is retried on the next click.
  prepared.catch(() => {
    prepared = null;
  });
  return prepared;
}

function startCheck(locale: "zh" | "en") {
  if (checkStarted || state.surface !== "installed") return;
  checkStarted = true;
  void prepare().catch(() => undefined);
  checkWebPush(liveBrowser, liveApi, locale).then(
    (status) => setState({ status }),
    () => setState({ status: liveBrowser.permission() === "denied" ? "denied" : "failed" }),
  );
}

export function useWebPushState(locale: string): WebPushState {
  const snapshot = useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => state,
    () => state,
  );
  const pushLocale = webPushLocale(locale);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the browser's push subscription and the server's record once per page load.
  useEffect(() => startCheck(pushLocale), [pushLocale]);
  return snapshot;
}

/** Call synchronously from the click handler. */
export function turnOnWebPush(locale: string): Promise<WebPushStatus> {
  setState({ busy: true });
  const result = enableWebPush(liveBrowser, liveApi, webPushLocale(locale), prepare()).catch(
    (): WebPushStatus => (liveBrowser.permission() === "denied" ? "denied" : "failed"),
  );
  return result.then((status) => {
    setState({ status, busy: false });
    return status;
  });
}

export function turnOffWebPush(): Promise<WebPushDisableResult> {
  setState({ busy: true });
  return disableWebPush(liveBrowser, liveApi).then((result) => {
    setState(result === "still-on" ? { busy: false } : { status: "off", busy: false });
    return result;
  });
}

export function sendTestNotification(): Promise<boolean> {
  return sendTestWebPush(liveBrowser, liveApi).catch(() => false);
}

export function dismissWebPushPrompt() {
  try {
    window.localStorage.setItem(PROMPT_DISMISSED_KEY, "1");
  } catch {
    // Without storage the prompt stays dismissed for this session only.
  }
  setState({ promptDismissed: true });
}

export function currentNotificationPermission(): NotificationPermission | null {
  return typeof Notification === "undefined" ? null : Notification.permission;
}
