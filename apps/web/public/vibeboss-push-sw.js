// VibeBoss web push. Handles only push and notificationclick: no fetch handler, no caching.
const THREAD_KINDS = ["completed", "failed", "approval", "input"];

function readPayload(event) {
  try {
    const data = event.data ? event.data.json() : null;
    if (!data || data.version !== 1 || typeof data.title !== "string") return null;
    if (data.kind === "test") return data;
    if (
      THREAD_KINDS.includes(data.kind) &&
      typeof data.environmentId === "string" &&
      data.environmentId.length > 0 &&
      typeof data.threadId === "string" &&
      data.threadId.length > 0
    )
      return data;
    return null;
  } catch {
    return null;
  }
}

function targetPath(data) {
  if (!data || data.kind === "test" || !data.environmentId || !data.threadId) return "/";
  return `/${encodeURIComponent(data.environmentId)}/${encodeURIComponent(data.threadId)}`;
}

self.addEventListener("push", (event) => {
  // iOS revokes the subscription when a push shows nothing, so every push shows a notification.
  const data = readPayload(event);
  const title = data ? data.title : "VibeBoss";
  const options = data
    ? {
        body: typeof data.body === "string" ? data.body : "",
        tag: typeof data.tag === "string" ? data.tag : undefined,
        data: { path: targetPath(data) },
        icon: "/apple-touch-icon.png",
      }
    : { body: "", data: { path: "/" }, icon: "/apple-touch-icon.png" };
  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const raw = event.notification.data && event.notification.data.path;
  const path = typeof raw === "string" && /^\/(?!\/)/.test(raw) ? raw : "/";
  const url = new URL(path, self.location.origin).href;
  event.waitUntil(
    self.clients
      .matchAll({ type: "window", includeUncontrolled: true })
      .then((windows) => {
        const existing = windows.find(
          (client) => new URL(client.url).origin === self.location.origin,
        );
        if (!existing) return self.clients.openWindow(url);
        // The page routes in place, so an open app keeps its state instead of reloading.
        // oxlint-disable-next-line unicorn/require-post-message-target-origin -- Client.postMessage takes no target origin.
        existing.postMessage({ type: "vibeboss-push-open", path });
        return existing.focus();
      })
      .catch(() => self.clients.openWindow(url)),
  );
});
