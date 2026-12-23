import type { WebPushSubscription } from "@t3tools/contracts";

export const WEB_PUSH_SERVICE_WORKER_URL = "/vibeboss-push-sw.js";
export const WEB_PUSH_OPEN_MESSAGE = "vibeboss-push-open";

/** Where this page can stand: hidden (desktop, other browsers), Safari tab, or home screen app. */
export type WebPushSurface = "hidden" | "needs-install" | "installed";
export type WebPushStatus = "checking" | "off" | "on" | "denied" | "failed" | "unsupported";

export interface WebPushState {
  readonly surface: WebPushSurface;
  readonly status: WebPushStatus;
  readonly busy: boolean;
  readonly promptDismissed: boolean;
}

export interface WebPushApi {
  readonly config: () => Promise<{ readonly publicKey: string }>;
  readonly status: (endpoint: string) => Promise<{ readonly registered: boolean }>;
  readonly subscribe: (subscription: WebPushSubscription) => Promise<unknown>;
  readonly unsubscribe: (endpoint: string) => Promise<unknown>;
  readonly test: (endpoint: string) => Promise<{ readonly accepted: boolean }>;
}

export interface WebPushPlatform {
  readonly userAgent: string;
  readonly maxTouchPoints: number;
  readonly standalone: boolean;
  readonly electron: boolean;
  readonly pushSupported: boolean;
}

export interface WebPushBrowser {
  readonly permission: () => NotificationPermission;
  readonly requestPermission: () => Promise<NotificationPermission>;
  readonly registration: () => Promise<ServiceWorkerRegistration>;
}

export function isAppleMobile(platform: Pick<WebPushPlatform, "userAgent" | "maxTouchPoints">) {
  return (
    /iPhone|iPad|iPod/.test(platform.userAgent) ||
    // iPadOS Safari reports a Mac user agent.
    (/Macintosh/.test(platform.userAgent) && platform.maxTouchPoints > 1)
  );
}

export function resolveWebPushSurface(platform: WebPushPlatform): WebPushSurface {
  if (platform.electron || !isAppleMobile(platform)) return "hidden";
  if (!platform.standalone) return "needs-install";
  return platform.pushSupported ? "installed" : "hidden";
}

export function webPushLocale(locale: string): "zh" | "en" {
  return locale.toLowerCase().startsWith("zh") ? "zh" : "en";
}

export function base64UrlToBytes(value: string): Uint8Array<ArrayBuffer> {
  const base64 = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = base64 + "=".repeat((4 - (base64.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

function bytesToBase64Url(buffer: ArrayBuffer | null): string | null {
  if (!buffer) return null;
  let binary = "";
  for (const byte of new Uint8Array(buffer)) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function subscriptionMatchesKey(subscription: PushSubscription, publicKey: string) {
  return bytesToBase64Url(subscription.options.applicationServerKey) === publicKey;
}

export function toWebPushSubscription(
  subscription: PushSubscription,
  locale: "zh" | "en",
): WebPushSubscription | null {
  const json = subscription.toJSON();
  const p256dh = json.keys?.p256dh;
  const auth = json.keys?.auth;
  if (!json.endpoint || !p256dh || !auth) return null;
  return { endpoint: json.endpoint, keys: { p256dh, auth }, locale };
}

/** Status the server and this browser agree on; a browser-only subscription is not "on". */
export async function checkWebPush(
  browser: WebPushBrowser,
  api: WebPushApi,
  locale: "zh" | "en",
): Promise<WebPushStatus> {
  const permission = browser.permission();
  if (permission === "denied") return "denied";
  const [registration, config] = await Promise.all([browser.registration(), api.config()]);
  const subscription = await registration.pushManager.getSubscription();
  if (!subscription || permission !== "granted") return "off";
  if (!subscriptionMatchesKey(subscription, config.publicKey)) {
    await subscription.unsubscribe();
    return subscribeAndRegister(registration, config.publicKey, api, locale);
  }
  const { registered } = await api.status(subscription.endpoint);
  return registered ? "on" : "off";
}

async function subscribeAndRegister(
  registration: ServiceWorkerRegistration,
  publicKey: string,
  api: WebPushApi,
  locale: "zh" | "en",
): Promise<WebPushStatus> {
  const subscription = await registration.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: base64UrlToBytes(publicKey),
  });
  const payload = toWebPushSubscription(subscription, locale);
  if (!payload) return "failed";
  const registered = await api.subscribe(payload).then(
    () => true,
    () => false,
  );
  return registered ? "on" : "failed";
}

/**
 * Must be called straight from a click: iOS only shows the permission prompt for a user gesture,
 * so the request goes out before anything is awaited.
 */
export async function enableWebPush(
  browser: WebPushBrowser,
  api: WebPushApi,
  locale: "zh" | "en",
  prepared: Promise<{ registration: ServiceWorkerRegistration; publicKey: string }>,
): Promise<WebPushStatus> {
  const permission = await browser.requestPermission();
  if (permission === "denied") return "denied";
  if (permission !== "granted") return "off";
  const { registration, publicKey } = await prepared;
  const existing = await registration.pushManager.getSubscription();
  if (existing && !subscriptionMatchesKey(existing, publicKey)) await existing.unsubscribe();
  return subscribeAndRegister(registration, publicKey, api, locale);
}

/**
 * `off`: nothing more is sent. `off-on-phone`: only the browser dropped it, so the server cleans up
 * after its next attempt. `still-on`: neither side dropped it, so notifications keep coming.
 */
export type WebPushDisableResult = "off" | "off-on-phone" | "still-on";

export async function disableWebPush(
  browser: WebPushBrowser,
  api: WebPushApi,
): Promise<WebPushDisableResult> {
  let subscription: PushSubscription | null;
  try {
    const registration = await browser.registration();
    subscription = await registration.pushManager.getSubscription();
  } catch {
    return "still-on";
  }
  if (!subscription) return "off";
  const removed = await api.unsubscribe(subscription.endpoint).then(
    () => true,
    () => false,
  );
  const dropped = await subscription.unsubscribe().catch(() => false);
  if (removed) return "off";
  return dropped ? "off-on-phone" : "still-on";
}

export async function sendTestWebPush(browser: WebPushBrowser, api: WebPushApi) {
  const registration = await browser.registration();
  const subscription = await registration.pushManager.getSubscription();
  if (!subscription) return false;
  const { accepted } = await api.test(subscription.endpoint);
  return accepted;
}

/** Only same-site thread paths survive pairing: `/{environmentId}/{threadId}`, nothing else. */
const RESERVED_FIRST_SEGMENTS = new Set([
  "settings",
  "draft",
  "linked",
  "sample",
  "pair",
  "api",
  "ws",
  "oauth",
  ".well-known",
]);
const ID_SEGMENT = /^[A-Za-z0-9._:~-]{1,200}$/;

export function sanitizeThreadReturnPath(value: unknown): string | null {
  if (typeof value !== "string" || !value.startsWith("/") || value.startsWith("//")) return null;
  const parts = value.split("/");
  if (parts.length !== 3) return null;
  const [, environment, thread] = parts;
  if (!environment || !thread) return null;
  const decoded: string[] = [];
  for (const part of [environment, thread]) {
    let text: string;
    try {
      text = decodeURIComponent(part);
    } catch {
      return null;
    }
    if (!ID_SEGMENT.test(text)) return null;
    decoded.push(text);
  }
  if (RESERVED_FIRST_SEGMENTS.has(decoded[0]!)) return null;
  return `/${decoded.map((part) => encodeURIComponent(part)).join("/")}`;
}

const RETURN_PATH_KEY = "vibeboss:pair-return-path";

export function rememberPairReturnPath(pathname: string, storage: Storage | null = safeSession()) {
  const path = sanitizeThreadReturnPath(pathname);
  if (!storage) return;
  try {
    if (path) storage.setItem(RETURN_PATH_KEY, path);
    else storage.removeItem(RETURN_PATH_KEY);
  } catch {
    // Private mode can refuse storage; pairing then lands on home as before.
  }
}

/** Reads and clears the saved target, so it is used once. */
export function takePairReturnPath(storage: Storage | null = safeSession()): string | null {
  if (!storage) return null;
  try {
    const value = storage.getItem(RETURN_PATH_KEY);
    storage.removeItem(RETURN_PATH_KEY);
    return sanitizeThreadReturnPath(value);
  } catch {
    return null;
  }
}

function safeSession(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.sessionStorage;
  } catch {
    return null;
  }
}

export function shouldShowWebPushPrompt(current: WebPushState, permission: string | null) {
  return (
    current.surface === "installed" &&
    !current.promptDismissed &&
    permission === "default" &&
    (current.status === "off" || current.status === "checking")
  );
}
