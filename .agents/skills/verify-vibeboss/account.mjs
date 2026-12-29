// Run from apps/server with node --input-type=module < ../../.claude/skills/verify-vibeboss/account.mjs
import * as NodeAssert from "node:assert/strict";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeOS from "node:os";
import * as NodeTimersPromises from "node:timers/promises";
import * as Effect from "effect/Effect";
import * as Host from "@t3tools/shared/HostProcess";
import * as Agent from "./src/vibeboss/today/LarkAgent.ts";
import { doubaoProvider } from "./src/vibeboss/today/TodayLogic.ts";
import { DOUBAO_MAC_COMMAND } from "@t3tools/shared/VibeBossDoubao";

for (const file of [
  String.raw`C:\Users\张 三\Temp\qrcode.png`,
  "C:/Users/Alice/Temp/qrcode.png",
  "/tmp/qrcode.png",
]) {
  const match = Agent.qrImagePath('QR code: "' + file + '"\r\n');
  NodeAssert.equal(match, file);
  console.log("QR", match);
}
const win = (command) =>
  Effect.runPromise(
    Agent.resolveBinary(command).pipe(
      Effect.provideService(Host.Platform, "win32"),
      Effect.provideService(Host.Environment, { LocalAppData: "D:\\张 三\\Local" }),
    ),
  );
const custom = String.raw`D:\Program Files\Work\doubao.exe`;
const expected = String.raw`D:\张 三\Local\doubao_cli\app\current\doubao.exe`;
for (const command of [undefined, DOUBAO_MAC_COMMAND, custom]) {
  const target = await win(command);
  NodeAssert.equal(target, command === custom ? custom : expected);
  console.log("Windows", command ?? "default", "=>", target);
}
const platform = await Effect.runPromise(Host.Platform);
if (platform === "darwin") {
  const local = await Effect.runPromise(Agent.resolveBinary());
  NodeAssert.equal(local, NodePath.join(NodeOS.homedir(), DOUBAO_MAC_COMMAND.slice(2)));
  NodeAssert.equal(await Effect.runPromise(Agent.resolveBinary(DOUBAO_MAC_COMMAND)), local);
  console.log("Mac default installed", Agent.installed(local));
  NodeAssert.equal(
    Agent.installed(local),
    NodeFS.existsSync(local) && NodeFS.statSync(local).isFile(),
  );
}
if (platform === "win32") {
  console.log("SKIP POSIX fake CLI on Windows");
  process.exit(0);
}
const dir = NodeFS.mkdtempSync(NodePath.resolve("../../node_modules/qa-doubao-"));
const image = Buffer.from("fake-qr-data");
const file = NodePath.join(dir, "张 三.png");
const first = NodePath.join(dir, "A", "doubao");
const second = NodePath.join(dir, "B", "doubao");
const marker = NodePath.join(dir, "signed");
async function until(ready) {
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    const state = await Agent.loginState(second);
    if (ready(state)) return state;
    NodeAssert.notEqual(state.phase, "failed", state.message);
    await NodeTimersPromises.setTimeout(50);
  }
  throw Error("No response from test CLI");
}
try {
  for (const name of [first, second]) NodeFS.mkdirSync(NodePath.dirname(name));
  NodeFS.writeFileSync(file, image);
  NodeFS.writeFileSync(first, "#!/bin/sh\nexit 0\n", { mode: 0o700 });
  NodeFS.writeFileSync(
    second,
    `#!/bin/sh
cd "$(dirname "$0")/.." || exit 1
case "$*" in
  'auth status') test -f signed ;;
  'auth login --qr=png') echo "QR code: $PWD/张 三.png"; while [ ! -f signed ]; do sleep 0.1; done ;;
  'auth logout') rm -f signed ;;
  *) exit 2 ;;
esac
`,
    { mode: 0o700 },
  );
  const provider = (commandPath) => ({
    driver: "acpRegistry",
    config: { source: "local", commandPath },
  });
  NodeAssert.deepEqual(
    doubaoProvider({ a: { ...provider(first), enabled: false }, b: provider(second) }),
    { id: "b", command: second },
  );
  NodeAssert.equal((await Agent.loginState(first)).signedIn, true);
  NodeAssert.equal((await Agent.loginState(second)).signedIn, false);
  console.log("switch A signed-in => B signed-out");
  NodeAssert.equal(Agent.startLogin(second).phase, "waiting");
  const waiting = await until((x) => x.qr);
  NodeAssert.equal(waiting.qr, "data:image/png;base64," + image.toString("base64"));
  NodeAssert.deepEqual(await Agent.loginState(first), {
    phase: "idle",
    signedIn: true,
    qr: null,
    message: null,
  });
  console.log("QR bytes matched, switch cleared pending QR");
  Agent.startLogin(second);
  await until((x) => x.qr);
  NodeFS.writeFileSync(marker, "test");
  NodeAssert.equal((await until((x) => x.phase === "done")).signedIn, true);
  NodeAssert.equal((await Agent.logout(second)).signedIn, false);
  NodeAssert.ok(!NodeFS.existsSync(marker));
  console.log("B waiting => done => signed-out");
} finally {
  await Agent.loginState(first);
  NodeFS.rmSync(dir, { recursive: true, force: true });
}
