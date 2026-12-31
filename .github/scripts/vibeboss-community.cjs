// GitHub Actions I/O. Content is read as Git objects, never checked out in the scanner.
const { execFileSync, spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const crypto = require("node:crypto");
const fromScripts = require("node:module").createRequire(
  path.resolve(__dirname, "../../scripts/package.json"),
);
const Effect = fromScripts("effect/Effect");
const NodeCrypto = fromScripts("@effect/platform-node/NodeCrypto");
const { check, inspect, validRevision } = fromScripts("./vibeboss/community/check.ts");
const { includeSkillLicense } = fromScripts("./vibeboss/skill-market/build.ts");
const { discover } = fromScripts("./vibeboss/community/discover.ts");
const { checkHighlights, publishHighlights } = fromScripts("./vibeboss/community/highlights.ts");
const { publish, empty, signedIndex } = fromScripts("./vibeboss/community/publication.ts");
const { safeName, issue, maxBytes } = fromScripts("@t3tools/shared/VibeBossCommunityRules");
const { parseCatalog, verifyIndex, mergeSkills, mergePlugins, storageOrigin } = fromScripts(
  "@t3tools/shared/VibeBossCommunityCatalog",
);
const kinds = ["skill", "plugin"];
class HighlightsError extends Error {}
const sha = (bytes) => crypto.createHash("sha256").update(bytes).digest("hex");
const read = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
function atomic(file, bytes) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + "." + crypto.randomUUID();
  fs.writeFileSync(tmp, bytes, { flag: "wx" });
  fs.renameSync(tmp, file);
}
const save = (file, data) => atomic(file, JSON.stringify(data));
const temporary = () => fs.mkdtempSync(path.join(os.tmpdir(), "vb-community-"));
const keyOk = /^(?:[a-zA-Z0-9][\w.-]{0,199}\/)?[a-f0-9]{64}\.(?:zip|webp)$/u;
const git = (cwd, ...args) =>
  execFileSync("git", args, {
    cwd,
    timeout: 120000,
    maxBuffer: 52000000,
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      GIT_TERMINAL_PROMPT: "0",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: os.devNull,
    },
  });
const problem = (code, file, hint) =>
  Object.assign(new Error(code), { issue: issue(code, file, hint) });
function gitFiles(dir, commit, prefix = "") {
  if (!/^[a-f0-9]{40}$/u.test(commit) || (prefix && !safeName(prefix)))
    throw new Error("Invalid source");
  const files = new Map();
  let total = 0;
  const manifest = git(dir, "ls-tree", "-rlz", commit + (prefix ? ":" + prefix : ""));
  for (const row of new TextDecoder("utf8", { fatal: true })
    .decode(manifest)
    .split("\0")
    .filter(Boolean)) {
    const cut = row.indexOf("\t"),
      name = row.slice(cut + 1),
      [mode, type, object, length] = row.slice(0, cut).split(/\s+/u);
    if (
      !safeName(name) ||
      !/^100(?:644|755)$/u.test(mode) ||
      type !== "blob" ||
      !/^[a-f0-9]{40}$/u.test(object)
    )
      throw problem("path", "作品目录", "链接、隐藏目录或不支持的文件类型。");
    total += Number(length);
    if (total > maxBytes || files.size >= 500)
      throw problem("size", name, "文件超过 50 MB 或 500 个文件。");
    const bytes = git(dir, "cat-file", "blob", object);
    if (bytes.length !== Number(length)) throw new Error("Object size mismatch");
    files.set(name, bytes);
  }
  return files;
}
function fromGit(dir, rev, commit) {
  const folder = rev.verified?.path ?? "";
  const files = gitFiles(dir, commit, folder);
  if (folder) {
    Effect.runSync(
      includeSkillLicense(files, { repo: rev.repo, commit }, (args) =>
        Effect.sync(() => git(dir, ...args)),
      ),
    );
  }
  return files;
}
function licenseDigest(files) {
  const file = [...files.keys()].find((n) => /^license(?:\.txt|\.md)?$/iu.test(n));
  return file ? sha(files.get(file).toString("utf8").trim()) : "";
}
function fetchRevision(cache, rev, commit) {
  if (!validRevision(rev) || !/^[a-f0-9]{40}$/u.test(commit)) throw new Error("Invalid revision");
  const dir = path.join(cache, String(rev.repoId));
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
    git(dir, "init", "--bare", "--quiet");
  }
  if (!fs.existsSync(path.join(cache, rev.repoId + "-" + commit))) {
    git(dir, "fetch", "--no-tags", "--depth=1", "https://github.com/" + rev.repo + ".git", commit);
    fs.writeFileSync(path.join(cache, rev.repoId + "-" + commit), "");
  }
  return dir;
}
function antivirus(files) {
  const dir = temporary();
  try {
    const names = [...files.keys()];
    for (const [i, file] of names.entries())
      fs.writeFileSync(path.join(dir, String(i)), files.get(file));
    const result = spawnSync(
      "clamscan",
      ["--no-summary", "--infected", "--max-filesize=50M", "--max-scansize=100M", dir],
      { encoding: "utf8", timeout: 180000, env: { PATH: process.env.PATH } },
    );
    if (result.status === 1)
      return names[Number(/\/(\d+):/u.exec(result.stdout)?.[1])] ?? "作品目录";
    if (result.status !== 0 || result.stderr.trim()) throw new Error("Virus scanner unavailable");
    return null;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
async function evaluateDependencies(
  deps,
  request = fetch,
  now = new Date().toISOString().slice(0, 10),
) {
  const checks = [];
  let blocked = false;
  const readJson = async (url, options = {}) => {
    const response = await request(url, {
      ...options,
      redirect: "error",
      signal: AbortSignal.timeout(30000),
    });
    if (!response.ok) throw new Error("Dependency service unavailable");
    return response.json();
  };
  if (deps.length > 300) throw new Error("Package count limit");
  for (const { name, ecosystem, version: spec } of deps) {
    let version = spec;
    if (ecosystem === "PyPI" && (spec === "latest" || spec.startsWith(">="))) {
      if (!/^[a-z0-9][a-z0-9._-]*$/iu.test(name)) throw new Error("Invalid package name");
      const meta = await readJson("https://pypi.org/pypi/" + encodeURIComponent(name) + "/json");
      const floor = spec === "latest" ? "0" : spec.slice(2);
      const compare = (a, b) => {
        const x = a.split("."),
          y = b.split(".");
        for (let i = 0; i < Math.max(x.length, y.length); i++) {
          const diff = Number(x[i] ?? 0) - Number(y[i] ?? 0);
          if (diff) return diff;
        }
        return 0;
      };
      version = Object.keys(meta.releases)
        .filter(
          (v) =>
            /^\d+(?:\.\d+)*$/u.test(v) &&
            compare(v, floor) >= 0 &&
            meta.releases[v].some((f) => !f.yanked),
        )
        .sort(compare)
        .at(-1);
      if (!version) throw new Error("No eligible release");
    }
    const response = await readJson("https://api.osv.dev/v1/query", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ package: { name, ecosystem }, version }),
    });
    const hits = response.vulns ?? [];
    if (response.next_page_token) throw new Error("Advisory response truncated");
    if (
      hits.some(
        (v) =>
          v.id.startsWith("MAL-") || ["CRITICAL", "HIGH"].includes(v.database_specific?.severity),
      )
    )
      blocked = true;
    if (
      !blocked &&
      hits.some((v) => !["MODERATE", "MEDIUM", "LOW"].includes(v.database_specific?.severity))
    )
      throw new Error("Unrated dependency");
    checks.push({ name, version, ecosystem, checkedAt: now });
  }
  return { blocked, checks };
}
const scan = { virus: async (files) => antivirus(files), blocked: evaluateDependencies };
async function runCheck(rev, files, scanner = scan) {
  let dependencies = [];
  const probe = {
    ...scanner,
    blocked: async (deps) => {
      const response = await scanner.blocked(deps);
      if (typeof response === "boolean") return response;
      dependencies = response.checks;
      return response.blocked;
    },
  };
  const result = await Effect.runPromise(
    Effect.result(check(rev, files, probe).pipe(Effect.provide(NodeCrypto.layer))),
  );
  return result._tag === "Success"
    ? { ...result.success, dependencies }
    : { error: result.failure.issue, retry: result.failure.retry, dependencies };
}
async function checkPlan(plan, out, scanner = scan, obtain = fetchRevision) {
  const cache = temporary(),
    outcomes = [];
  try {
    for (const update of plan.updates) {
      const rev = { ...update.revision };
      if (update.remove || update.problem) {
        outcomes.push({ error: update.problem ?? issue("removed", "", "已下架。") });
        continue;
      }
      try {
        const dir = obtain(cache, rev, rev.commit);
        const files = fromGit(dir, rev, rev.commit);
        rev.date = git(dir, "show", "-s", "--format=%cs", rev.commit).toString().trim();
        if (rev.verified) {
          const pinned = fromGit(obtain(cache, rev, update.pinned), rev, update.pinned);
          rev.verified = { ...rev.verified, licenseDigest: licenseDigest(pinned) };
          const last =
            update.previousCommit === update.pinned
              ? pinned
              : fromGit(obtain(cache, rev, update.previousCommit), rev, update.previousCommit);
          if (
            last.size === files.size &&
            [...files].every(([name, data]) => last.has(name) && last.get(name).equals(data))
          ) {
            outcomes.push({ unchanged: true });
            continue;
          }
        }
        const result = await runCheck(rev, files, scanner);
        if (result.error) outcomes.push(result);
        else {
          for (const [key, bytes] of result.assets) {
            if (!keyOk.test(key)) throw new Error("Unexpected object");
            atomic(path.join(out, key), bytes);
          }
          outcomes.push({ item: result.item, dependencies: result.dependencies });
        }
      } catch (error) {
        outcomes.push({
          error: error.issue ?? issue("source", "", "无法取得固定提交的文件，保留已发布版本。"),
          retry: !error.issue,
        });
      }
    }
    save(path.join(out, "checked.json"), { run: plan.run, kind: plan.kind, outcomes });
  } finally {
    fs.rmSync(cache, { recursive: true, force: true });
  }
}
async function publishPlan(plan, out, options) {
  const checked = read(path.join(out, "checked.json"));
  if (
    plan.run !== options.run ||
    checked.run !== plan.run ||
    plan.kind !== checked.kind ||
    checked.outcomes.length !== plan.updates.length ||
    plan.priorRun !== options.previous.run
  )
    throw new Error("Stale run");
  const updates = [],
    outcomes = [];
  for (const [i, update] of plan.updates.entries()) {
    const outcome = checked.outcomes[i];
    if (outcome.unchanged && update.revision.verified) continue;
    updates.push(update);
    outcomes.push(outcome);
  }
  return publish({
    ...options,
    kind: plan.kind,
    updates,
    outcomes,
    official: plan.official,
    categories: plan.categories,
    read: async (key) => {
      if (!keyOk.test(key)) throw new Error("Unexpected key");
      const file = path.join(out, key);
      if (
        fs.realpathSync(file) !== path.join(fs.realpathSync(out), key) ||
        !fs.lstatSync(file).isFile()
      )
        throw new Error("Unexpected link");
      return fs.readFileSync(file);
    },
  });
}
async function get(url, headers = {}, allowMissing = false) {
  const response = await fetch(url, {
    headers,
    redirect: "error",
    signal: AbortSignal.timeout(30000),
  });
  if (allowMissing && response.status === 404) return null;
  if (!response.ok) throw new Error("Remote read failed (" + response.status + ")");
  return response.text();
}
async function github(route, request, token) {
  const raw = await request(
    "https://api.github.com/" + route,
    { Authorization: "Bearer " + token, Accept: "application/vnd.github+json" },
    true,
  );
  return raw === null ? null : JSON.parse(raw);
}
const remote = (kind) => storageOrigin + kind + "s/community/";
async function previous(kind, publicKey, request = get) {
  const raw = await request(remote(kind) + "index.json", {}, true);
  if (raw === null && process.env.INITIAL_PUBLICATION === "true") return empty(kind);
  if (!raw) throw new Error("Missing signed index");
  return parseCatalog(await verifyIndex(raw, publicKey, kind, "community"));
}
function oss(kind) {
  const base = "oss://vibeboss-community/" + kind + "s/community/";
  const options = {
    stdio: "pipe",
    timeout: 180000,
    env: {
      PATH: process.env.PATH,
      OSS_ACCESS_KEY_ID: process.env.OSS_ACCESS_KEY_ID,
      OSS_ACCESS_KEY_SECRET: process.env.OSS_ACCESS_KEY_SECRET,
      OSS_SESSION_TOKEN: process.env.OSS_SESSION_TOKEN,
    },
  };
  const run = (...args) => execFileSync("ossutil", [...args, "--region", "cn-hongkong"], options);
  return {
    put: async (key, bytes) => {
      const dir = temporary();
      try {
        const name = path.join(dir, path.basename(key));
        fs.writeFileSync(name, bytes);
        run("cp", name, base + key, "--force", "--no-progress");
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
    get: async (key) => {
      const dir = temporary();
      try {
        const name = path.join(dir, "object");
        run("cp", base + key, name, "--force", "--no-progress");
        return fs.readFileSync(name);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
    remove: async (key) => {
      if (!keyOk.test(key)) throw new Error("Invalid removal");
      run("rm", base + key, "--force");
    },
  };
}
async function projection(out, readOfficial, readFeed) {
  const projections = {};
  for (const kind of kinds) {
    const base = await readOfficial(kind),
      feed = await readFeed(kind);
    projections[kind] =
      kind === "skill"
        ? mergeSkills(base, feed)
        : { plugins: mergePlugins(base.plugins, feed, remote(kind)) };
  }
  for (const kind of kinds)
    save(path.join(out, "vibeboss-community", kind + "s.json"), projections[kind]);
}
async function official(kind, folder, scanner = scan) {
  const head = git(folder, "rev-parse", "HEAD").toString().trim();
  const prefix = kind + "s";
  const subdirs = git(folder, "ls-tree", "--name-only", head + ":" + prefix)
    .toString()
    .trim()
    .split("\n");
  const catalog = kind === "skill" ? read(path.join(folder, "catalog.json")) : null;
  for (const sub of subdirs) {
    const files = gitFiles(folder, head, prefix + "/" + sub);
    if (kind === "skill") {
      for (const name of files.keys())
        if (name.endsWith(".cmd"))
          files.set(name, fs.readFileSync(path.join(folder, prefix, sub, name)));
    }
    const allowed =
      kind === "plugin"
        ? (JSON.parse(files.get("plugin.json")).permissions.find((p) => p.kind === "network")
            ?.hosts ?? [])
        : (catalog.hosts?.[sub] ?? []);
    const result = await Effect.runPromise(
      Effect.result(
        inspect(
          files,
          allowed,
          {
            ...scanner,
            blocked: async (deps) => {
              const r = await scanner.blocked(deps);
              return typeof r === "boolean" ? r : r.blocked;
            },
          },
          catalog?.exceptions?.filter((e) => e.work === sub) ?? [],
        ),
      ),
    );
    if (result._tag === "Failure") {
      console.error(
        JSON.stringify({ code: result.failure.issue.code, path: result.failure.issue.path }),
      );
      throw new Error("Official source check failed");
    }
  }
}
async function main(
  env = process.env,
  { request = get, store = oss, now = new Date().toISOString() } = {},
) {
  const phase = env.COMMUNITY_PHASE,
    run = env.COMMUNITY_RUN,
    work = env.COMMUNITY_WORK ?? ".",
    daily = env.COMMUNITY_DAILY === "true";
  if (phase === "highlights-check") {
    try {
      return checkHighlights(JSON.parse(git(env.COMMUNITY_SOURCE, "show", "HEAD:highlights.json")));
    } catch {
      throw new HighlightsError("Missing or invalid highlights.json in the plugin repository");
    }
  }
  if (phase === "sign-official") {
    const kind = env.COMMUNITY_KIND;
    if (!kinds.includes(kind) || env.GITHUB_ACTIONS || env.COMMUNITY_SIGNING_KEY)
      throw new Error("Manual official publication only");
    const raw = fs.readFileSync(path.join(work, "index.json"), "utf8");
    const data = JSON.parse(raw);
    const items = kind === "plugin" ? data.plugins : data.skills;
    if (
      !Array.isArray(items) ||
      items.some((i) => !["official", "verified"].includes(i.label) || i.distribution)
    )
      throw new Error("Official index required");
    const signed = await signedIndex(
      kind,
      "official",
      raw,
      async (b) => crypto.sign(null, b, env.OFFICIAL_SIGNING_KEY),
      env.OFFICIAL_PUBLIC_KEY,
    );
    atomic(path.join(work, "index.signed.json"), signed);
    return;
  }
  if (phase === "official-check") return official(env.COMMUNITY_KIND, env.COMMUNITY_SOURCE);
  if (phase === "project")
    return projection(
      work,
      async (kind) =>
        JSON.parse(
          await verifyIndex(
            await get("https://vibeboss.io/data/" + kind + "s/index.json"),
            env.OFFICIAL_PUBLIC_KEY,
            kind,
            "official",
          ),
        ),
      (kind) => previous(kind, env.COMMUNITY_PUBLIC_KEY),
    );
  if (!run || !["discover", "check", "publish"].includes(phase))
    throw new Error("Missing phase or run");
  const sign = async (bytes) => crypto.sign(null, bytes, env.COMMUNITY_SIGNING_KEY);
  let highlights;
  for (const kind of kinds) {
    const dir = path.join(work, "checked", kind),
      file = path.join(work, "plan", kind + ".json");
    if (phase === "check") {
      const plan = read(file);
      if (plan.kind !== kind || plan.run !== run) throw new Error("Invalid plan");
      await checkPlan(plan, dir);
      continue;
    }
    const prior = await previous(kind, env.COMMUNITY_PUBLIC_KEY, request);
    if (phase === "discover") {
      const catalog = JSON.parse(
        await request(
          "https://raw.githubusercontent.com/AKin-lvyifang/vibeboss-skills/main/catalog.json",
        ),
      );
      const { stars, ...plan } = await discover({
        get: (route) => github(route, request, env.GH_TOKEN),
        previous: prior,
        now,
        catalog,
        daily,
      });
      if (stars) {
        try {
          const sha = env.COMMUNITY_CONTENT_SHA;
          if (!/^[a-f0-9]{40}$/u.test(sha)) throw new Error("Missing content revision");
          const raw = await request(
            "https://raw.githubusercontent.com/AKin-lvyifang/vibeboss-plugins/" +
              sha +
              "/highlights.json",
          );
          plan.highlights = { source: checkHighlights(JSON.parse(raw)), stars };
        } catch {
          console.warn(
            "Missing or invalid highlights.json at the workflow revision. Continuing both catalogs.",
          );
        }
      }
      if (!plan.complete)
        console.warn("Incomplete discovery. No removals based on missing search results.");
      save(file, { ...plan, run, kind, priorRun: prior.run });
      continue;
    }
    const plan = read(file);
    if (
      plan.kind !== kind ||
      env.GITHUB_REPOSITORY !== "AKin-lvyifang/vibeboss-plugins" ||
      env.GITHUB_REF !== "refs/heads/main"
    )
      throw new Error("Refused release");
    const policy = JSON.parse(await request("https://vibeboss.io/api/vb/community/policy"));
    await publishPlan(plan, dir, {
      previous: prior,
      run,
      now,
      publicKey: env.COMMUNITY_PUBLIC_KEY,
      policy,
      store: store(kind),
      sign,
    });
    if (kind === "skill") highlights = plan.highlights;
  }
  if (phase === "publish" && daily) {
    if (!highlights)
      throw new HighlightsError(
        "Both catalogs published. Missing or invalid highlights.json, previous copy retained",
      );
    try {
      const prior = await request(remote("skill") + "highlights.json", {}, true);
      await publishHighlights(highlights, prior, {
        now,
        sign,
        publicKey: env.COMMUNITY_PUBLIC_KEY,
        store: store("skill"),
      });
    } catch {
      throw new HighlightsError(
        "Both catalogs published. Check highlights.json validation, signature and upload",
      );
    }
  }
}
module.exports = {
  main,
  fromGit,
  evaluateDependencies,
  gitFiles,
  runCheck,
  checkPlan,
  publishPlan,
  projection,
  official,
  signedIndex,
  previous,
};
if (require.main === module)
  main().catch((error) => {
    console.error(
      error instanceof HighlightsError
        ? error.message
        : "Community job failed. Verify the phase, planned revision, public keys, and service access.",
    );
    process.exitCode = 1;
  });
