// VibeBoss: the agent that holds the user's Lark identity (Doubao Work today). Lark's user identity
// only works inside that agent, so VibeBoss runs its CLI directly: sign-in check, QR sign-in,
// and one-shot prompts. The CLI reads piped stdin until EOF, so stdin is always closed or fed.
// @effect-diagnostics nodeBuiltinImport:off globalTimers:off globalDate:off - a plain child-process adapter: spawns the CLI, kills it on timeout, caches its sign-in briefly.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import type { VibeBossTodayLogin } from "@t3tools/contracts";

const BINARY = NodePath.join(
  NodeOS.homedir(),
  "Library/Application Support/doubao_cli/app/current/doubao",
);
const STATUS_TTL_MS = 60_000;
const LOGIN_TIMEOUT_MS = 5 * 60_000;

export const installed = () => NodeFS.existsSync(BINARY);

export interface RunResult {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly timedOut: boolean;
}

/** Runs the CLI once. `input` becomes the prompt for `-p -`; otherwise stdin is closed at once. */
export function run(
  args: ReadonlyArray<string>,
  options: { readonly timeoutMs: number; readonly input?: string; readonly cwd?: string },
): Promise<RunResult> {
  return new Promise((resolve) => {
    const child = NodeChildProcess.spawn(BINARY, [...args], {
      cwd: options.cwd ?? NodeOS.homedir(),
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => (stdout += chunk));
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
      stderr = (stderr + chunk).slice(-8000);
    });
    child.stdin.end(options.input ?? "");
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGTERM");
      setTimeout(() => child.kill("SIGKILL"), 5000).unref();
    }, options.timeoutMs);
    child.on("error", (error) => {
      clearTimeout(timer);
      resolve({ code: null, stdout, stderr: `${stderr}\n${error.message}`, timedOut });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr, timedOut });
    });
  });
}

/** The text of a `--output-format json` reply. */
export function replyText(stdout: string): string {
  const line = stdout
    .trim()
    .split("\n")
    .findLast((item) => item.trim().startsWith("{"));
  if (line === undefined) return "";
  try {
    const parsed = JSON.parse(line) as { result?: unknown };
    const result = parsed.result;
    if (typeof result === "string") return result;
    if (result !== null && typeof result === "object" && "content" in result) {
      return String((result as { content: unknown }).content ?? "");
    }
  } catch {
    return "";
  }
  return "";
}

let status: { at: number; signedIn: boolean } | null = null;

export async function signedIn(fresh = false): Promise<boolean> {
  if (!installed()) return false;
  if (!fresh && status !== null && Date.now() - status.at < STATUS_TTL_MS) return status.signedIn;
  const result = await run(["auth", "status"], { timeoutMs: 20_000 });
  const ok = result.code === 0 && !/未登录|not\s+logged/i.test(result.stdout + result.stderr);
  status = { at: Date.now(), signedIn: ok };
  return ok;
}

let login: Omit<VibeBossTodayLogin, "signedIn"> = { phase: "idle", qr: null, message: null };
let loginChild: NodeChildProcess.ChildProcess | null = null;

export const loginState = async (): Promise<VibeBossTodayLogin> => ({
  ...login,
  signedIn: login.phase === "done" || (login.phase !== "waiting" && (await signedIn())),
});

/** Signs out of Doubao Work, ending any QR sign-in still waiting. */
export async function logout(): Promise<VibeBossTodayLogin> {
  loginChild?.kill("SIGTERM");
  loginChild = null;
  login = { phase: "idle", qr: null, message: null };
  if (installed()) await run(["auth", "logout"], { timeoutMs: 20_000 });
  return { ...login, signedIn: await signedIn(true) };
}

/** Starts a QR sign-in, or returns the one already waiting. */
export function startLogin(): VibeBossTodayLogin {
  if (!installed()) {
    login = { phase: "failed", qr: null, message: "这台电脑没有安装 Doubao Work" };
    return { ...login, signedIn: false };
  }
  if (login.phase === "waiting" && loginChild !== null) return { ...login, signedIn: false };
  login = { phase: "waiting", qr: null, message: null };
  const child = NodeChildProcess.spawn(BINARY, ["auth", "login", "--qr=png"], {
    cwd: NodeOS.homedir(),
    stdio: ["pipe", "pipe", "pipe"],
  });
  loginChild = child;
  child.stdin.end();
  let output = "";
  const onData = (chunk: string) => {
    output += chunk;
    if (login.qr !== null) return;
    const file = output.match(/(\/[^\s"'，。]+\.png)/)?.[1];
    if (file === undefined || !NodeFS.existsSync(file)) return;
    login = {
      ...login,
      qr: `data:image/png;base64,${NodeFS.readFileSync(file).toString("base64")}`,
    };
  };
  child.stdout.setEncoding("utf8").on("data", onData);
  child.stderr.setEncoding("utf8").on("data", onData);
  const timer = setTimeout(() => child.kill("SIGTERM"), LOGIN_TIMEOUT_MS);
  child.on("close", (code) => {
    clearTimeout(timer);
    // Sign-out already reset the state; a killed child must not mark it failed.
    if (loginChild !== child) return;
    loginChild = null;
    void signedIn(true).then((ok) => {
      login = ok
        ? { phase: "done", qr: null, message: null }
        : {
            phase: "failed",
            qr: null,
            message:
              code === null ? "二维码已过期" : output.trim().split("\n").at(-1) || "登录没有完成",
          };
    });
  });
  return { ...login, signedIn: false };
}
