import { isElectron } from "../../env";

interface InstallPrompt extends Event {
  prompt(): Promise<void>;
  readonly userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

function phoneBrowser() {
  if (
    isElectron ||
    typeof navigator === "undefined" ||
    ("standalone" in navigator && navigator.standalone)
  ) {
    return null;
  }
  const ua = navigator.userAgent;
  if (/iPhone.*Version\/.*Mobile\/.*Safari\//.test(ua) && !/CriOS|FxiOS|EdgiOS|OPiOS/.test(ua)) {
    return "safari";
  }
  if (/Android.*Chrome\/.*Mobile/.test(ua) && !/; wv\)|EdgA|OPR\/|SamsungBrowser/.test(ua)) {
    return "chrome";
  }
  return null;
}

export const homeScreenBrowser = phoneBrowser();

type InstallState = InstallPrompt | "installed" | null;
let current: InstallState = null;
const listeners = new Set<() => void>();

function update(next: InstallState) {
  current = next;
  for (const notify of listeners) notify();
}

export function readInstallState() {
  return current;
}

export function subscribeToInstallState(notify: () => void) {
  listeners.add(notify);
  return () => listeners.delete(notify);
}

// Chrome can offer installation while the pairing route is still loading, before React mounts.
export function trackHomeScreenInstall() {
  if (homeScreenBrowser !== "chrome" || window.matchMedia("(display-mode: standalone)").matches)
    return;
  const onPrompt = (event: Event) => {
    event.preventDefault();
    update(event as InstallPrompt);
  };
  const onInstalled = () => update("installed");
  window.addEventListener("beforeinstallprompt", onPrompt);
  window.addEventListener("appinstalled", onInstalled);
  import.meta.hot?.dispose(() => {
    window.removeEventListener("beforeinstallprompt", onPrompt);
    window.removeEventListener("appinstalled", onInstalled);
  });
}

export async function requestHomeScreenInstall() {
  const offer = current;
  if (!offer || offer === "installed") return;
  // A prompt is single-use, even when the person cancels it.
  update(null);
  try {
    await offer.prompt();
    const { outcome } = await offer.userChoice;
    if (outcome === "accepted") update("installed");
    return outcome;
  } catch {
    // A stale offer leaves the Chrome menu instructions available.
    return;
  }
}
