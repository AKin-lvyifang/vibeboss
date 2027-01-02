// Run with Node 24.24.0: node apps/server/scripts/vibeboss-update-dsh.mjs 0.4.0-rc.2
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeModule from "node:module";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

const version = process.argv[2];
if (!/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/u.test(version ?? ""))
  throw new Error("Specify an exact dsh version.");
const registry = "https://registry.npmjs.org/";
const npm = NodePath.resolve(
  process.execPath,
  HostProcess.Platform.defaultValue() === "win32" ? "../node_modules" : "../../lib/node_modules",
  "npm/bin/npm-cli.js",
);
const cache = NodeModule.createRequire(npm)("cacache");
// https://registry.npmjs.org/-/npm/v1/keys. Limit the retired key to historical releases.
const keys = new Map([
  [
    "SHA256:jl3bwswu80PjjokCgh0o2w5c2U4LhQAE57gj9cz1kzA",
    {
      expires: Date.parse("2025-01-29T00:00:00Z"),
      key: "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE1Olb3zMAFFxXKHiIkQO5cJ3Yhl5i6UPp+IhuteBJbuHcA5UogKo0EWtlWwW6KSaKoTNEYL7JlCQiVnkhBktUgg==",
    },
  ],
  [
    "SHA256:DhQ8wR5APBvFHLF/+Tc+AYvPOdTpcIDqOhxsBHRwC7U",
    {
      expires: Infinity,
      key: "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEY6Ya7W++7aUPzvMTrezH6Ycx3c+HOKYCcNGybJZSCJq/fd7Qa8uuAKtdIkUQtQiEKERhAmE5lMMJhP8OkDOa2g==",
    },
  ],
]);
const directory = NodePath.resolve(import.meta.dirname, "../src/provider/vibeboss-dsh");
const project = {
  name: "vibeboss-deepseek",
  private: true,
  dependencies: { "@deepseek-ai/dsh": version },
};
const temp = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "vibeboss-dsh-"));
const json = (data) => JSON.stringify(data, null, 2) + "\n";
try {
  await NodeFSP.writeFile(NodePath.join(temp, "package.json"), json(project));
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !/^npm_config_/iu.test(k)),
  );
  NodeChildProcess.execFileSync(
    process.execPath,
    [
      npm,
      "install",
      "--package-lock-only",
      "--ignore-scripts",
      "--no-fund",
      "--no-audit",
      "--no-update-notifier",
      "--allow-git=none",
      "--allow-directory=none",
      "--allow-remote=none",
      "--allow-file=none",
      "--registry=" + registry,
      "--cache=" + NodePath.join(temp, "cache"),
      "--userconfig=" + NodePath.join(temp, "user.npmrc"),
      "--globalconfig=" + NodePath.join(temp, "global.npmrc"),
    ],
    { cwd: temp, env, stdio: "inherit", timeout: 600000 },
  );
  const lock = JSON.parse(await NodeFSP.readFile(NodePath.join(temp, "package-lock.json"), "utf8"));
  const counts = new Map();
  for (const [path, pkg] of Object.entries(lock.packages)) {
    if (!path) continue;
    const name = path.split("node_modules/").at(-1);
    const id = name + "@" + pkg.version;
    const expected = registry + name + "/-/" + name.split("/").at(-1) + "-" + pkg.version + ".tgz";
    if (
      pkg.link ||
      pkg.name ||
      pkg.resolved !== expected ||
      !/^sha512-[A-Za-z0-9+/]{86}==$/u.test(pkg.integrity)
    )
      throw new Error("Unexpected source or digest: " + id);
    const url = registry + name.replace("/", "%2f");
    const { data } = await cache.get(
      NodePath.join(temp, "cache", "_cacache"),
      "make-fetch-happen:request-cache:" + url,
    );
    const meta = JSON.parse(data);
    const dist = meta.versions[pkg.version].dist;
    const valid = dist.signatures?.find(({ keyid, sig }) => {
      const key = keys.get(keyid);
      return (
        key &&
        Date.parse(meta.time[pkg.version]) < key.expires &&
        NodeCrypto.verify(
          "sha256",
          Buffer.from(id + ":" + pkg.integrity),
          { key: Buffer.from(key.key, "base64"), type: "spki", format: "der" },
          Buffer.from(sig, "base64"),
        )
      );
    });
    if (!valid || dist.tarball !== expected || dist.integrity !== pkg.integrity)
      throw new Error("Unverified npm package: " + id);
    counts.set(valid.keyid, (counts.get(valid.keyid) ?? 0) + 1);
  }
  if (lock.packages["node_modules/@deepseek-ai/dsh"].version !== version)
    throw new Error("Unexpected dsh version");
  for (const os of ["darwin", "win32"])
    for (const cpu of ["arm64", "x64"]) {
      const native = Object.values(lock.packages).filter(
        (p) => p.optional && p.os?.includes(os) && p.cpu?.includes(cpu),
      );
      if (!native.length) throw new Error("Missing native dependencies for " + os + "-" + cpu);
      console.log(os, cpu, native.length);
    }
  console.log("Verified registry signatures", Object.fromEntries(counts));
  const previous = await NodeFSP.readFile(
    NodePath.join(directory, "package-lock.json"),
    "utf8",
  ).catch((e) => {
    if (e.code !== "ENOENT") throw e;
    return '{"packages":{}}';
  });
  const before = JSON.parse(previous).packages;
  for (const path of new Set([...Object.keys(before), ...Object.keys(lock.packages)])) {
    if (!path) continue;
    const a = before[path],
      b = lock.packages[path];
    if (a?.version !== b?.version || a?.integrity !== b?.integrity)
      console.log(path, a?.version ?? "-", "->", b?.version ?? "-");
  }
  await NodeFSP.mkdir(directory, { recursive: true });
  await NodeFSP.writeFile(NodePath.join(directory, "package.json"), json(project));
  await NodeFSP.writeFile(NodePath.join(directory, "package-lock.json"), json(lock));
} finally {
  await NodeFSP.rm(temp, { recursive: true, force: true });
}
