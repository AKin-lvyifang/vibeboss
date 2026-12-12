// VibeBoss: the agent that holds the user's Lark identity (Doubao Work today). Lark's user identity
// only works inside that agent, so VibeBoss runs its CLI directly: sign-in check, QR sign-in,
// and one-shot prompts. The CLI reads piped stdin until EOF, so stdin is always closed or fed.
// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers, effecttsgo/global-date -- a plain child-process adapter: spawns the CLI, kills it on timeout, caches its sign-in briefly.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { VibeBossTodayModels, type VibeBossTodayLogin } from "@t3tools/contracts";

import * as Schema from "effect/Schema";

const decodeModels = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      is_error: Schema.optional(Schema.Boolean),
      result: VibeBossTodayModels,
    }),
  ),
);
export async function listModels() {
  return availableModels(await run(["model", "list", "--json"], { timeoutMs: 15_000 }));
}

export function availableModels(result: RunResult) {
  const reply = decodeModels(result.stdout);
  if (result.code !== 0 || result.timedOut || reply._tag === "None" || reply.value.is_error)
    return { models: [] };
  return { models: reply.value.result.models.filter((model) => model.id !== "9") };
}

const BINARY = NodePath.join(
  NodeOS.homedir(),
  "Library/Application Support/doubao_cli/app/current/doubao",
);
const STATUS_TTL_MS = 60_000;
const LOGIN_TIMEOUT_MS = 5 * 60_000;
// Doubao Work ships as an npm package whose install script downloads the runtime (about 50 MB).
const PACKAGE_URL = "https://registry.npmjs.org/@bytedance/doubao-cli/latest";
const DOWNLOAD_TIMEOUT_MS = 2 * 60_000;
const INSTALL_TIMEOUT_MS = 15 * 60_000;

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

/** The CLI can exit with its only explanation in the JSON envelope on stdout. */
export function parseRun(run: RunResult, timeoutMessage: string) {
  const line = run.stdout
    .trim()
    .split("\n")
    .findLast((item) => item.trim().startsWith("{"));
  let envelope: {
    result?: unknown;
    is_error?: boolean;
    errors?: unknown;
    error?: { code?: unknown };
  } = {};
  try {
    envelope = JSON.parse(line ?? "{}") ?? {};
  } catch {
    // Successful runs without an envelope are diagnosed by the caller's business parser.
  }
  const code = typeof envelope.error?.code === "string" ? envelope.error.code : "";
  const first = Array.isArray(envelope.errors)
    ? envelope.errors.find((s): s is string => typeof s === "string" && s.trim() !== "")
    : "";
  const reason =
    first ||
    code ||
    run.stderr.trim().split("\n").at(-1) ||
    `命令退出（${run.code ?? "未知状态"}）`;
  const error = run.timedOut
    ? timeoutMessage
    : envelope.is_error || first || code || run.code !== 0
      ? `Doubao Work：${reason.slice(0, 200)}`
      : null;
  const result = envelope.result;
  const text =
    typeof result === "string"
      ? result
      : result && typeof result === "object" && "content" in result
        ? String(result.content ?? "")
        : "";
  const modelRejected =
    !run.timedOut &&
    code === "invalid_arguments" &&
    /未找到模型|模型不存在|不支持此模型|模型不可用|unknown model|model not found|unsupported model/i.test(
      first || "",
    );
  return { text, error, modelRejected, tooLong: !run.timedOut && code === "message_too_long" };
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

function exec(
  file: string,
  args: ReadonlyArray<string>,
  options: { readonly timeoutMs: number; readonly env?: NodeJS.ProcessEnv },
): Promise<void> {
  return new Promise((resolve, reject) => {
    NodeChildProcess.execFile(
      file,
      [...args],
      { timeout: options.timeoutMs, env: options.env, maxBuffer: 8 * 1024 * 1024 },
      (error, _stdout, stderr) => {
        if (error === null) return resolve();
        const reason = stderr.trim().split("\n").at(-1);
        reject(new Error(reason || error.message, { cause: error }));
      },
    );
  });
}

/**
 * Installs Doubao Work without npm: fetches the package from the npm registry, checks it against
 * the registry's SHA-512, and runs its own install script, which downloads and verifies the
 * runtime. curl does the downloads so they follow the same proxy settings as agents.
 */
async function install(): Promise<void> {
  const directory = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "vibeboss-doubao-"));
  try {
    const curl = ["--fail", "--silent", "--show-error", "--location", "--proto", "=https"];
    const metaFile = NodePath.join(directory, "package.json");
    await exec("curl", [...curl, "--output", metaFile, PACKAGE_URL], {
      timeoutMs: DOWNLOAD_TIMEOUT_MS,
    });
    const meta = JSON.parse(NodeFS.readFileSync(metaFile, "utf8")) as {
      dist?: { tarball?: unknown; integrity?: unknown };
    };
    const tarball = meta.dist?.tarball;
    const integrity = meta.dist?.integrity;
    if (
      typeof tarball !== "string" ||
      !tarball.startsWith("https://registry.npmjs.org/") ||
      typeof integrity !== "string" ||
      !integrity.startsWith("sha512-")
    ) {
      throw new Error("安装包信息不完整");
    }
    const archive = NodePath.join(directory, "package.tgz");
    await exec("curl", [...curl, "--output", archive, tarball], { timeoutMs: DOWNLOAD_TIMEOUT_MS });
    const digest = NodeCrypto.createHash("sha512")
      .update(NodeFS.readFileSync(archive))
      .digest("base64");
    if (`sha512-${digest}` !== integrity) throw new Error("安装包校验没有通过");
    await exec("tar", ["-xzf", archive, "-C", directory], { timeoutMs: DOWNLOAD_TIMEOUT_MS });
    // The packaged server is the app's own executable, which runs scripts only in this mode.
    await exec(process.execPath, [NodePath.join(directory, "package/scripts/install.cjs")], {
      timeoutMs: INSTALL_TIMEOUT_MS,
      env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
    });
    if (!installed()) throw new Error("安装脚本运行完了，但没有找到 Doubao Work");
  } finally {
    NodeFS.rmSync(directory, { recursive: true, force: true });
  }
}

/**
 * Starts a QR sign-in, or returns the one already waiting. Without Doubao Work on this computer
 * it reports "missing"; with `installFirst` it installs it and then shows the code.
 */
export function startLogin(installFirst = false): VibeBossTodayLogin {
  if (login.phase === "installing") return { ...login, signedIn: false };
  if (!installed()) {
    if (!installFirst) {
      login = { phase: "missing", qr: null, message: null };
      return { ...login, signedIn: false };
    }
    login = { phase: "installing", qr: null, message: null };
    void install().then(
      () => {
        login = { phase: "idle", qr: null, message: null };
        startLogin();
      },
      (error: unknown) => {
        const reason = error instanceof Error ? error.message : String(error);
        login = { phase: "failed", qr: null, message: `Doubao Work 没有装上：${reason}` };
      },
    );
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
