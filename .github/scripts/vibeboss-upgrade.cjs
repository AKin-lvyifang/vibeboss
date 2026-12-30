// Load Playwright from the workspace package that owns the desktop smoke test.
const { chromium } = require("node:module").createRequire(
  require("node:path").resolve("scripts/package.json"),
)("playwright-core");
const { spawn, execFileSync } = require("node:child_process");
const { setTimeout: delay } = require("node:timers/promises");
const { existsSync } = require("node:fs");
if (process.env.GITHUB_ACTIONS !== "true" || process.env.T3CODE_DESKTOP_MOCK_UPDATES !== "true") {
  throw Error("Upgrade verification requires a disposable GitHub runner and a test feed.");
}
const app = process.env.HOME + "/Applications/VibeBoss.app";
const exe = app + "/Contents/MacOS/VibeBoss";
const plist = app + "/Contents/Info.plist";
const expected = process.env.VERSION;
const run = (cmd, ...args) => execFileSync(cmd, args, { encoding: "utf8" }).trim();
const startup = spawn(exe, ["--remote-debugging-port=0"], { stdio: ["ignore", "inherit", "pipe"] });
async function main() {
  const url = await new Promise((resolve, reject) => {
    let text = "";
    const timeout = setTimeout(() => reject(Error("No desktop window")), 60000);
    startup.stderr.on("data", (chunk) => {
      text += chunk;
      const match = text.match(/DevTools listening on (ws:\/\/\S+)/);
      if (match) {
        clearTimeout(timeout);
        resolve(match[1]);
      }
    });
    startup.once("exit", (code) => reject(Error("Startup exited " + code)));
  });
  const browser = await chromium.connectOverCDP(url);
  const context = browser.contexts()[0];
  const page = context.pages()[0] || (await context.waitForEvent("page", { timeout: 60000 }));
  await page.waitForFunction(() => window.desktopBridge?.getUpdateState, undefined, {
    timeout: 90000,
  });
  const state = () => page.evaluate(() => window.desktopBridge.getUpdateState());
  const old = await state();
  console.log("Installed app", old.currentVersion, old.status);
  if (old.currentVersion !== process.env.PREVIOUS) throw Error("Wrong starting version");
  await page.evaluate(() => window.desktopBridge.checkForUpdate());
  for (let i = 0; i < 90; i++) {
    const s = await state();
    if (s.status === "available") {
      if (s.availableVersion !== expected) throw Error("Wrong offered version");
      console.log("Offered", s.availableVersion);
      await page.evaluate(() => window.desktopBridge.downloadUpdate());
      break;
    }
    if (["downloading", "downloaded"].includes(s.status)) break;
    if (["error", "disabled"].includes(s.status) || i === 89) throw Error(JSON.stringify(s));
    await delay(1000);
  }
  for (let i = 0; i < 120; i++) {
    const s = await state();
    if (s.status === "downloaded" && s.downloadedVersion === expected) break;
    if (s.status === "error" || i === 119) throw Error(JSON.stringify(s));
    await delay(1000);
  }
  console.log("Downloaded", expected, "requesting native install");
  const result = await page
    .evaluate((v) => window.desktopBridge.installUpdate(v), expected)
    .catch((e) => {
      if (!/closed|destroyed/.test(e.message)) throw e;
    });
  if (result && (!result.accepted || result.state?.status === "error"))
    throw Error(JSON.stringify(result));
  for (let i = 0; i < 150; i++) {
    await delay(1000);
    if (startup.exitCode === null && startup.signalCode === null) {
      const s = await state().catch(() => null);
      if (s?.status === "error") throw Error(JSON.stringify(s));
      continue;
    }
    if (!existsSync(plist)) continue;
    const version = run("/usr/bin/plutil", "-extract", "CFBundleShortVersionString", "raw", plist);
    const running = run("/bin/ps", "-axo", "pid=,command=")
      .split("\n")
      .some((line) => {
        const match = line.trim().match(/^(\d+)\s+(.+)/);
        return (
          match && +match[1] !== startup.pid && (match[2] === exe || match[2].startsWith(exe + " "))
        );
      });
    if (version === expected && running) {
      console.log("Native updater installed and relaunched", version);
      return;
    }
  }
  throw Error("Timed out waiting for the updated process");
}
main().then(
  () => process.exit(0),
  (error) => {
    console.error(error);
    process.exit(1);
  },
);
