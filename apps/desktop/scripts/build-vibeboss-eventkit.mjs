// VibeBoss: builds the helper that reads the Mac's calendars and reminders (EventKit) for the
// Today page. The server finds it next to the Apple Speech helper in a packaged app, or in
// native/eventkit/build in dev. Needs only the Command Line Tools, macOS 14 or later.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as NodeUtil from "node:util";

// oxlint-disable-next-line t3code/no-global-process-runtime -- The Swift compiler targets the actual host; this script has no Effect runtime.
const hostArch = process.arch;
// oxlint-disable-next-line t3code/no-global-process-runtime -- EventKit exists only in the macOS SDK.
const hostPlatform = process.platform;

const { values } = NodeUtil.parseArgs({
  options: { output: { type: "string" }, arch: { type: "string", default: hostArch } },
});
const required = values.output !== undefined;

if (hostPlatform !== "darwin") {
  if (required) throw new Error("The EventKit helper can only be built on macOS.");
} else {
  const targets = { arm64: ["arm64"], x64: ["x86_64"], universal: ["arm64", "x86_64"] }[
    values.arch
  ];
  if (targets === undefined) throw new Error(`Unsupported macOS architecture: ${values.arch}`);
  const root = NodeURL.fileURLToPath(new URL("../../../native/eventkit/", import.meta.url));
  const source = NodePath.resolve(root, "EventKitHelper.swift");
  const output = values.output ?? NodePath.resolve(root, "build", "vibeboss-eventkit");
  let current = false;
  try {
    current = NodeFS.statSync(output).mtimeMs >= NodeFS.statSync(source).mtimeMs;
  } catch {}
  if (!current) {
    NodeFS.mkdirSync(NodePath.dirname(output), { recursive: true });
    const temporary = `${output}.${process.pid}.tmp`;
    const slices = targets.map((target) => `${temporary}.${target}`);
    try {
      targets.forEach((target, index) =>
        NodeChildProcess.execFileSync(
          "xcrun",
          [
            "swiftc",
            "-O",
            "-swift-version",
            "5",
            "-target",
            `${target}-apple-macos14.0`,
            source,
            "-o",
            slices[index],
          ],
          { stdio: "inherit" },
        ),
      );
      NodeChildProcess.execFileSync("xcrun", ["lipo", "-create", ...slices, "-output", temporary], {
        stdio: "inherit",
      });
      NodeFS.renameSync(temporary, output);
    } catch (cause) {
      if (required) throw new Error("Building the EventKit helper failed.", { cause });
      console.warn(
        "Skipping the EventKit helper; the Today page cannot read calendars or reminders.",
      );
    } finally {
      for (const file of [temporary, ...slices]) NodeFS.rmSync(file, { force: true });
    }
  }
}
