import { GITHUB_STAR_PROMPT_IDLE_MS } from "@t3tools/client-runtime/github-star-prompt";

// User-driven actions (send, navigate, type, scroll) start with one of these; touch fires pointerdown.
const ACTIVITY_EVENTS = ["pointerdown", "keydown", "wheel", "focus"] as const;

export function watchWindowIdle(changed: (idle: boolean) => void) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let idle = false;
  const restart = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      // Input inside another app or an embedded frame never reaches us; the next focus restarts.
      if (!document.hasFocus() || document.activeElement?.matches("iframe, webview")) return;
      idle = true;
      changed(true);
    }, GITHUB_STAR_PROMPT_IDLE_MS);
    if (idle) {
      idle = false;
      changed(false);
    }
  };
  for (const type of ACTIVITY_EVENTS) {
    window.addEventListener(type, restart, { capture: true, passive: true });
  }
  restart();
  return () => {
    clearTimeout(timer);
    for (const type of ACTIVITY_EVENTS) window.removeEventListener(type, restart, true);
  };
}

export function waitForIdle() {
  return new Promise<void>((resolve) => {
    const stop = watchWindowIdle(() => {
      stop();
      resolve();
    });
  });
}
