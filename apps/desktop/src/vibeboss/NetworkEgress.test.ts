// oxlint-disable effecttsgo/node-builtin-import -- Native verification runs Electron with an isolated disk profile.
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeModule from "node:module";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";
import * as NodeURL from "node:url";
import * as NodeUtil from "node:util";
import { it } from "vite-plus/test";

it("runs the backend egress, Codex guards and text generator in Electron's Node runtime", async () => {
  const electron = NodeModule.createRequire(import.meta.url)("electron") as string;
  const fixture = NodeURL.fileURLToPath(
    new URL("../../../server/src/vibeboss/fixtures/electronEgress.mjs", import.meta.url),
  );
  await NodeUtil.promisify(NodeChildProcess.execFile)(electron, [fixture], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
    timeout: 20000,
  });
});

// Chromium needs a display server on Linux even when no BrowserWindow is created.
it.skipIf(NodeProcess.platform === "linux" && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY)(
  "authenticates both native Electron partitions and refuses ordinary loopback clients",
  async () => {
    const profile = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "vb-proxy-auth-"));
    try {
      const electron = NodeModule.createRequire(import.meta.url)("electron") as string;
      const fixture = NodeURL.fileURLToPath(
        new URL("./fixtures/desktopProxyAuth.cjs", import.meta.url),
      );
      const { ELECTRON_RUN_AS_NODE: _runAsNode, ...env } = process.env;
      await NodeUtil.promisify(NodeChildProcess.execFile)(electron, [fixture, profile], {
        env,
        timeout: 15000,
      });
    } finally {
      await NodeFSP.rm(profile, { recursive: true, force: true });
    }
  },
);
