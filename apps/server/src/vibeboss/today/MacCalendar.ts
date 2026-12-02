// VibeBoss: the Mac's calendars and reminders, read by a small EventKit helper. A packaged app
// ships it beside the Apple Speech helper; dev builds compile it into native/eventkit/build.
// @effect-diagnostics nodeBuiltinImport:off globalTimers:off - a plain child-process adapter for the helper binary.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

const TIMEOUT_MS = 20_000;

function helperPath(): string | null {
  const fromEnv = process.env.VIBEBOSS_EVENTKIT_HELPER;
  const candidates = [
    fromEnv,
    // Packaged: the server runs as the app's own executable, Contents/MacOS/<app>.
    NodePath.join(
      NodePath.dirname(process.execPath),
      "../Resources/apple-speech/vibeboss-eventkit",
    ),
    NodeURL.fileURLToPath(
      new URL("../../../../../native/eventkit/build/vibeboss-eventkit", import.meta.url),
    ),
  ];
  return candidates.find((file) => file !== undefined && NodeFS.existsSync(file)) ?? null;
}

export type HelperResult<A> =
  | { readonly status: "ok"; readonly value: A }
  | { readonly status: "denied" | "unavailable" };

function run<A>(args: ReadonlyArray<string>): Promise<HelperResult<A>> {
  const helper = helperPath();
  if (helper === null) return Promise.resolve({ status: "unavailable" });
  return new Promise((resolve) => {
    NodeChildProcess.execFile(
      helper,
      [...args],
      { timeout: TIMEOUT_MS, maxBuffer: 32 * 1024 * 1024 },
      (error, stdout) => {
        if (error !== null) {
          resolve({ status: error.code === 3 ? "denied" : "unavailable" });
          return;
        }
        try {
          resolve({ status: "ok", value: JSON.parse(stdout) as A });
        } catch {
          resolve({ status: "unavailable" });
        }
      },
    );
  });
}

export interface MacEvent {
  readonly id: string;
  readonly title: string;
  readonly start: string;
  readonly end: string;
  readonly allDay: boolean;
  readonly location: string;
  readonly calendar: string;
  readonly notes: string;
  readonly url: string;
  readonly attendees: number;
  readonly organizer: string;
  readonly canceled: boolean;
  readonly myStatus?: "accepted" | "tentative" | "declined" | "pending";
}

export interface MacReminder {
  readonly id: string;
  readonly title: string;
  readonly list: string;
  readonly notes: string;
  readonly done: boolean;
  readonly due?: string;
  readonly dueHasTime?: boolean;
}

// The helper's ISO parser takes whole seconds only, which is all a calendar range needs.
const wholeSeconds = (iso: string) => iso.replace(/\.\d+(?=Z|[+-]\d{2}:?\d{2}$)/, "");
export const events = (from: string, to: string) =>
  run<Array<MacEvent>>(["events", wholeSeconds(from), wholeSeconds(to)]);
export const reminders = () => run<Array<MacReminder>>(["reminders"]);

/**
 * Whether the Mac's Calendar has an account whose events it syncs (Exchange/Outlook, iCloud,
 * Lark over CalDAV). False only when the helper says there is none, so an error shows no hint.
 */
export const connected = async (): Promise<boolean> => {
  const result = await run<{ accounts: number }>(["accounts"]);
  return result.status !== "ok" || result.value.accounts > 0;
};
export const completeReminder = (id: string, done: boolean) =>
  run<{ ok: boolean }>(["complete", id, String(done)]);

const PRIVACY_URLS = {
  calendars: "x-apple.systempreferences:com.apple.preference.security?Privacy_Calendars",
  reminders: "x-apple.systempreferences:com.apple.preference.security?Privacy_Reminders",
  // Internet Accounts: where an Outlook (Exchange) or other calendar account is added.
  accounts: "x-apple.systempreferences:com.apple.Internet-Accounts-Settings.extension",
} as const;

/** Opens a System Settings pane: a privacy list with VibeBoss's switch, or Internet Accounts. */
export function openPrivacy(pane: keyof typeof PRIVACY_URLS): Promise<void> {
  return new Promise((resolve) => {
    NodeChildProcess.execFile("open", [PRIVACY_URLS[pane]], () => resolve());
  });
}
