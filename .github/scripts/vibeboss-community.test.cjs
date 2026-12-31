const assert = require("node:assert/strict");
const test = require("node:test");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const crypto = require("node:crypto");
const fromScripts = require("node:module").createRequire(
  path.resolve(__dirname, "../../scripts/package.json"),
);
const sharp = fromScripts("sharp");
const {
  main,
  runCheck,
  checkPlan,
  publishPlan,
  gitFiles,
  projection,
} = require("./vibeboss-community.cjs");
const { empty, signedIndex } = fromScripts("./vibeboss/community/publication.ts");
const { verifyHighlights } = fromScripts("@t3tools/shared/VibeBossCommunityHighlights");
const { discover } = fromScripts("./vibeboss/community/discover.ts");
const { parseCatalog, verifyIndex } = fromScripts("@t3tools/shared/VibeBossCommunityCatalog");

const now = "2026-12-31T00:00:00Z",
  repo = "demo/note",
  date = now.slice(0, 10);
const rev = {
  kind: "skill",
  repo,
  ownerId: 9,
  repoId: 33,
  commit: "a".repeat(40),
  date,
  version: "1.0.0",
};
const license = fs.readFileSync(path.resolve(__dirname, "../../LICENSE"));
const sample =
  "X5O!P%@AP[4" + String.raw`\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*`;
const scan = {
  virus: async (files) => [...files].find(([, b]) => b.toString() === sample)?.[0] ?? null,
  blocked: async (list) => list.some((p) => p.name === "blocked-fixture"),
};
const txt = (x) => Buffer.from(typeof x === "string" ? x : JSON.stringify(x));
const skill = (version = rev.version) =>
  new Map([
    ["SKILL.md", txt("---\nname: note\ndescription: 归档会议要点。\n---\n整理选定的会议记录。")],
    ["scripts/note.js", txt("// local only " + version + "\nfunction note() { return 1 }")],
    [
      "market/listing.json",
      txt({
        id: "demo.note",
        name: { zh: "会议笔记", en: "Meeting notes" },
        summary: { zh: "整理会议记录。", en: "Organize meeting notes." },
        version,
        category: "office",
        hosts: ["example.org"],
      }),
    ],
    ["market/about.md", txt("归档会议笔记。")],
    ["market/about.en.md", txt("Archive meeting notes.")],
    ["LICENSE", license],
  ]);
const silent = { virus: async () => null, blocked: async () => false };
const bi = (s) => ({ zh: s, en: s });

test("daily highlights publish independently of both byte-compatible indexes, with verified star fallback", async (t) => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "vb-highlights-test-"));
  t.after(() => fs.rmSync(work, { recursive: true, force: true }));
  const keys = crypto.generateKeyPairSync("ed25519");
  const publicKey = keys.publicKey.export({ type: "spki", format: "der" }).toString("base64");
  const sign = async (bytes) => crypto.sign(null, bytes, keys.privateKey);
  const env = {
    COMMUNITY_PUBLIC_KEY: publicKey,
    COMMUNITY_SIGNING_KEY: keys.privateKey,
    COMMUNITY_WORK: work,
    COMMUNITY_DAILY: "true",
    COMMUNITY_CONTENT_SHA: "b".repeat(40),
    GITHUB_REPOSITORY: "AKin-lvyifang/vibeboss-plugins",
    GITHUB_REF: "refs/heads/main",
  };
  const objects = new Map(),
    writes = [];
  const store = (kind) => ({
    put: async (key, bytes) => {
      writes.push(kind + "/" + key);
      objects.set(kind + "/" + key, bytes);
    },
    remove: async (key) => objects.delete(kind + "/" + key),
  });
  const index = (kind, data) =>
    signedIndex(kind, "community", JSON.stringify(data), sign, publicKey);
  const removed = "a".repeat(64) + ".webp";
  for (const kind of ["skill", "plugin"]) {
    objects.set(kind + "/index.json", await index(kind, empty(kind)));
  }
  const voices = Array.from({ length: 6 }, (_, i) => ({
    source: "Example",
    date,
    url: "https://example.org/" + i,
    text: bi("Example " + i),
  }));
  const good = JSON.stringify({
    format: 1,
    items: {
      "skill:lark": { reason: bi("Meetings"), voices },
      "plugin:vibeboss.board": { reason: bi("Planning"), voices: voices.slice(0, 2) },
    },
  });
  let source = good,
    stars = 12;
  const request = async (url, _headers, allowMissing) => {
    if (url.endsWith("/vibeboss-skills/main/catalog.json"))
      return JSON.stringify({
        groups: [],
        skills: [
          {
            id: "lark",
            label: "verified",
            via: "lark-cli",
            source: "https://github.com/LarkSuite/CLI",
          },
        ],
      });
    if (url.includes("/search/repositories?"))
      return JSON.stringify({ items: [], total_count: 0, incomplete_results: false });
    if (url.toLowerCase().endsWith("/repos/larksuite/cli")) {
      if (stars === null) throw new Error("GitHub unavailable");
      return JSON.stringify({
        id: 42,
        owner: { id: 3 },
        full_name: "LarkSuite/CLI",
        stargazers_count: stars,
        private: false,
        topics: [],
        default_branch: "main",
      });
    }
    if (url.includes("raw.githubusercontent.com/") && url.endsWith("/highlights.json")) {
      assert.ok(
        url.endsWith("/vibeboss-plugins/" + env.COMMUNITY_CONTENT_SHA + "/highlights.json"),
      );
      if (source === null) throw new Error("404");
      return source;
    }
    if (url.endsWith("/community/policy")) return JSON.stringify({ revision: 1, entries: [] });
    const match = /\/(skill|plugin)s\/community\/(index|highlights)\.json$/u.exec(url);
    assert.ok(match, url);
    const bytes = objects.get(match[1] + "/" + match[2] + ".json");
    if (!bytes && allowMissing) return null;
    return Buffer.from(bytes).toString();
  };
  const readHighlights = () =>
    verifyHighlights(Buffer.from(objects.get("skill/highlights.json")).toString(), publicKey);
  const run = async (id, fail = false) => {
    writes.length = 0;
    for (const phase of ["discover", "check", "publish"]) {
      const call = main(
        { ...env, COMMUNITY_RUN: id, COMMUNITY_PHASE: phase },
        { request, store, now },
      );
      if (fail && phase === "publish") await assert.rejects(call, /highlights/u);
      else await call;
    }
    for (const kind of ["skill", "plugin"]) {
      // The legacy publisher emits schema field order, which differs from the empty seed.
      const payload = JSON.stringify({
        kind,
        format: 1,
        run: id,
        checkedAt: now,
        items: [],
        results: [],
        bindings: [],
        garbage: [],
      });
      const signature = (await sign(txt("vibeboss/community/" + kind + "/1\n" + payload))).toString(
        "base64",
      );
      assert.equal(
        Buffer.from(objects.get(kind + "/index.json")).toString(),
        JSON.stringify({ payload, signature }),
      );
    }
  };
  stars = null;
  await run("first");
  assert.deepEqual((await readHighlights()).repos, {});
  stars = 12;
  await run("second");
  assert.deepEqual(writes, ["skill/index.json", "plugin/index.json", "skill/highlights.json"]);
  const result = await readHighlights();
  assert.equal(result.updatedAt, now);
  assert.deepEqual(result.repos, { "larksuite/cli": { stars: 12 } });
  assert.deepEqual(result.items["skill:lark"].voices, voices.slice(0, 5));
  assert.deepEqual(result.items["plugin:vibeboss.board"], { reason: bi("Planning") });
  stars = null;
  await run("third");
  assert.deepEqual((await readHighlights()).repos, result.repos);
  stars = 0;
  await run("fourth");
  assert.equal((await readHighlights()).repos["larksuite/cli"].stars, 0);
  const prior = objects.get("skill/highlights.json");
  objects.set("skill/" + removed, txt("unused"));
  objects.set("skill/index.json", await index("skill", { ...empty("skill"), garbage: [removed] }));
  source = null;
  await run("missing", true);
  assert.equal(objects.has("skill/" + removed), false);
  assert.equal(objects.get("skill/highlights.json"), prior);
  source = JSON.stringify({ format: 1, items: { "skill:lark": { reason: { en: "Only" } } } });
  await run("invalid", true);
  assert.equal(objects.get("skill/highlights.json"), prior);
  source = JSON.stringify({ format: 1, items: {} });
  await run("empty", true);
  assert.equal(objects.get("skill/highlights.json"), prior);
  env.COMMUNITY_DAILY = "false";
  await run("hourly");
  assert.deepEqual(writes, ["skill/index.json", "plugin/index.json"]);
  source = good;
  env.COMMUNITY_DAILY = "true";
  const unsigned = txt(
    JSON.stringify({ ...JSON.parse(Buffer.from(prior).toString()), signature: "invalid" }),
  );
  objects.set("skill/highlights.json", unsigned);
  await run("bad-signature", true);
  assert.equal(objects.get("skill/highlights.json"), unsigned);
});
async function plugin(runtime = "quickjs") {
  const files = skill();
  files.delete("scripts/note.js");
  files.delete("market/listing.json");
  files.set(
    "plugin.json",
    txt({
      format: 1,
      api: 1,
      id: "demo.note",
      name: bi("会议小助手"),
      summary: bi("记录会议要点"),
      example: bi("记笔记"),
      version: rev.version,
      runtime,
      category: "office",
      places: ["tool"],
      permissions:
        runtime === "process"
          ? [{ kind: "program", programs: ["node"], reason: bi("运行本地示例") }]
          : [],
      tools: [
        {
          name: "note",
          from: ["agent"],
          description: bi("记笔记"),
          uses: [],
          inputSchema: { type: "object", properties: {}, additionalProperties: false },
        },
      ],
    }),
  );
  files.set(
    "tools.js",
    txt(
      'throw new Error("scanner must never execute this file");function run(){return {text:"ok"}}',
    ),
  );
  files.set("panel.html", txt("<html>Notes</html>"));
  const image = await sharp({
    create: { width: 128, height: 128, channels: 3, background: "#3399dd" },
  })
    .png()
    .toBuffer();
  files.set("market/icon.png", image);
  files.set("market/screenshots/01.png", image);
  return files;
}
test("normal scripted skill, isolated and process plugins are packaged without running them", async () => {
  for (const [kind, files] of [
    ["skill", skill()],
    ["plugin", await plugin()],
    ["plugin", await plugin("process")],
  ]) {
    const result = await runCheck({ ...rev, kind }, files, scan);
    assert.ok(result.item, JSON.stringify(result.error));
    assert.equal(result.item.entry.label, "community");
    assert.equal(result.item.entry.author, "demo");
    assert.deepEqual(result.item.entry.detail, {
      zh: "归档会议笔记。",
      en: "Archive meeting notes.",
    });
    if (kind === "skill") {
      assert.deepEqual(result.item.entry.name, { zh: "会议笔记", en: "Meeting notes" });
      assert.deepEqual(
        result.item.entry.summary,
        JSON.parse(files.get("market/listing.json")).summary,
      );
    }
    if (kind === "plugin") assert.match(result.item.entry.screenshots[0].url, /\.webp$/u);
  }
});
test("community submissions report all missing translations before packaging", async () => {
  const listing = "market/listing.json";
  const english = "market/about.en.md";
  for (const [edit, missing] of [
    [(data) => delete data.name.en, [listing, "name.en"]],
    [(data) => delete data.summary, [listing, "summary.zh", "summary.en"]],
    [(_, files) => files.delete(english), [english]],
    [
      (data, files) => {
        data.name = { zh: "", en: "   " };
        data.summary = { zh: " \n" };
        files.set("market/about.md", txt(""));
        files.set(english, txt(" \t "));
      },
      [listing, "name.zh", "name.en", "summary.zh", "summary.en", "market/about.md", english],
    ],
  ]) {
    const files = skill();
    const data = JSON.parse(files.get(listing));
    edit(data, files);
    files.set(listing, txt(data));
    const { error } = await runCheck(rev, files, scan);
    assert.equal(error?.code, "missing");
    assert.equal(error.path, missing[0]);
    for (const part of missing) assert.ok(error.hint.includes(part), error.hint);
  }
  const files = await plugin();
  files.delete(english);
  const { error } = await runCheck({ ...rev, kind: "plugin" }, files, scan);
  assert.equal(error?.path, english);
  assert.ok(error.hint.includes(english));
});
test("plugin translations identify every missing locale, including tool and permission indices", async () => {
  const files = await plugin("process");
  const manifest = JSON.parse(files.get("plugin.json"));
  const checkManifest = async (value) => {
    files.set("plugin.json", txt(value));
    return (await runCheck({ ...rev, kind: "plugin" }, files, scan)).error;
  };
  for (const [field, pair] of [
    ["name", manifest.name],
    ["summary", manifest.summary],
    ["example", manifest.example],
    ["tools[0].description", manifest.tools[0].description],
    ["permissions[0].reason", manifest.permissions[0].reason],
  ]) {
    for (const locale of ["zh", "en"]) {
      const saved = pair[locale];
      delete pair[locale];
      const error = await checkManifest(manifest);
      assert.equal(error?.path, "plugin.json");
      assert.ok(error.hint.includes(field + "." + locale), error.hint);
      pair[locale] = saved;
    }
  }
  files.delete("market/about.en.md");
  manifest.summary.zh = "";
  manifest.tools.push({ ...manifest.tools[0], name: "load", description: { en: "  " } });
  delete manifest.permissions[0].reason;
  const missing = await checkManifest(manifest);
  for (const part of [
    "plugin.json",
    "summary.zh",
    "tools[1].description.zh",
    "tools[1].description.en",
    "permissions[0].reason.zh",
    "permissions[0].reason.en",
    "market/about.en.md",
  ])
    assert.ok(missing.hint.includes(part), missing.hint);
  const malformed = await checkManifest("{");
  assert.equal(malformed.code, "format");
  assert.match(malformed.hint, /plugin\.json.*JSON/u);
});
for (const [code, file, contents] of [
  ["virus", "scripts/note.js", sample],
  ["opaque", "assets/source.zip", "fixture"],
  ["opaque", "scripts/x.min.js", "compressed fixture"],
  ["execute", "scripts/a.js", "// eval("],
  ["account", "scripts/a.js", "// .ssh/"],
  ["system", "scripts/a.js", "// LaunchAgents/"],
  ["host", "scripts/a.js", "// self_update"],
  ["dependency", "package.json", { dependencies: { "blocked-fixture": "1.0.0" } }],
  ["host_unlisted", "scripts/a.js", "// https://undeclared.invalid"],
  ["secret", "scripts/a.js", "// password = 'sample-only'"],
  ["path", "../other", "fixture"],
  [
    "impersonation",
    "market/listing.json",
    {
      id: "demo.note",
      category: "office",
      version: "1.0.0",
      name: bi("官方"),
      summary: bi("笔记"),
    },
  ],
  ["license", "LICENSE", "reserved"],
  ["video", "market/screenshots/x.mov", "fixture"],
  ["image", "market/icon.png", "fixture"],
])
  test("static refusal: " + code + " " + file, async () => {
    const files = skill();
    files.set(file, txt(contents));
    const result = await runCheck(rev, files, scan);
    assert.equal(result.error?.code, code);
  });
test("an unavailable scanner cannot approve, verified descriptions follow the original and license changes cannot pass", async () => {
  const failure = await runCheck(rev, skill(), {
    ...silent,
    virus: async () => {
      throw new Error("offline");
    },
  });
  assert.equal(failure.retry, true);
  const v = {
    ...rev,
    version: rev.commit,
    verified: {
      id: "note",
      folder: "note",
      category: "office",
      tags: [],
      path: "skills/note",
      hosts: [],
      licenseDigest: crypto.createHash("sha256").update(license.toString().trim()).digest("hex"),
    },
  };
  const files = skill();
  files.delete("market/about.md");
  files.delete("market/about.en.md");
  files.delete("market/listing.json");
  const ok = await runCheck(v, files, scan);
  assert.deepEqual(ok.item.entry.name, bi("note"));
  assert.deepEqual(ok.item.entry.summary, bi("归档会议要点。"));
  assert.deepEqual(ok.item.entry.detail, bi(""));
  files.set("LICENSE", Buffer.concat([license, txt("license change")]));
  assert.equal((await runCheck(v, files, scan)).error.code, "license");
});
test("Git objects, discovery, atomic publication, transfer, retag, offline and delisting", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vb-publication-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const git = (...args) =>
    execFileSync("git", args, {
      cwd: dir,
      env: {
        PATH: process.env.PATH,
        HOME: dir,
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: os.devNull,
      },
    })
      .toString()
      .trim();
  git("init", "-q", "-b", "main");
  const make = (version, valid) => {
    for (const [name, data] of skill(version)) {
      if (!valid && name === "LICENSE") continue;
      fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
      fs.writeFileSync(path.join(dir, name), data);
    }
    git("add", "LICENSE", "SKILL.md", "scripts", "market");
    git(
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=fixture@example.invalid",
      "commit",
      "-qm",
      version,
    );
    git("tag", "v" + version);
    return git("rev-parse", "HEAD");
  };
  fs.writeFileSync(path.join(dir, "LICENSE"), "missing");
  let owner = 9,
    topics = ["vibeboss-skill"],
    version = "1.0.0",
    commit = make(version, false),
    fail = false,
    offline = false;
  const get = async (route) => {
    if (offline) throw new Error("offline");
    if (route.startsWith("search/"))
      return { total_count: 1, incomplete_results: false, items: [{ id: 33 }] };
    if (route.startsWith("repositories/"))
      return {
        id: 33,
        owner: { id: owner },
        full_name: repo,
        topics,
        private: false,
        default_branch: "main",
      };
    return [{ name: "v" + version, commit: { sha: commit } }];
  };
  const blobs = new Map(),
    store = {
      put: async (k, v) => {
        if (fail && k === "index.json") throw new Error("network");
        blobs.set(k, v);
      },
      get: async (k) => blobs.get(k),
      remove: async (k) => blobs.delete(k),
    };
  const keys = crypto.generateKeyPairSync("ed25519"),
    publicKey = keys.publicKey.export({ type: "spki", format: "der" }).toString("base64");
  let previous = empty("skill"),
    round = 0;
  const step = async (policy = { revision: 1, entries: [] }) => {
    const run = String(++round),
      catalog = { groups: [{ id: "office", skills: ["base"] }], skills: [] };
    const plan = {
      ...(await discover({ get, previous, now, catalog, daily: false })),
      run,
      priorRun: previous.run,
      kind: "skill",
    };
    const tmp = path.join(dir, "out");
    await checkPlan(plan, tmp, scan, () => dir);
    previous = await publishPlan(plan, tmp, {
      run,
      previous,
      now,
      policy,
      store,
      sign: async (b) => crypto.sign(null, b, keys.privateKey),
      publicKey,
    });
    assert.deepEqual(
      parseCatalog(
        await verifyIndex(
          Buffer.from(blobs.get("index.json")).toString(),
          publicKey,
          "skill",
          "community",
        ),
      ),
      previous,
    );
    return previous;
  };
  assert.equal((await step()).results[0].issues[0].code, "license");
  version = "1.0.1";
  commit = make(version, true);
  assert.equal((await step()).items[0].version, version);
  const good = blobs.get("index.json"),
    old = previous.items[0].files[0];
  await assert.rejects(
    verifyIndex(
      Buffer.from(good).toString().replace("demo.note", "demo.edit"),
      publicKey,
      "skill",
      "community",
    ),
  );
  await assert.rejects(verifyIndex(Buffer.from(good).toString(), publicKey, "plugin", "community"));
  commit = git("rev-parse", "v1.0.0");
  assert.equal((await step()).results[0].issues[0].code, "retag");
  owner = 22;
  assert.equal((await step()).items[0].version, version);
  owner = 9;
  offline = true;
  assert.equal((await step()).items[0].version, version);
  offline = false;
  const last = blobs.get("index.json");
  version = "1.0.2";
  commit = make(version, true);
  fail = true;
  await assert.rejects(step(), /network/u);
  assert.equal(blobs.get("index.json"), last);
  assert.ok(blobs.has(old));
  fail = false;
  assert.equal((await step()).items[0].version, version);
  assert.ok(!blobs.has(old));
  const projectionDir = path.join(dir, "state");
  await projection(
    projectionDir,
    async (kind) =>
      kind === "skill"
        ? { groups: [{ id: "office", skills: ["base"] }], skills: [] }
        : { plugins: [] },
    async (kind) => (kind === "skill" ? previous : empty(kind)),
  );
  assert.equal(
    JSON.parse(fs.readFileSync(path.join(projectionDir, "vibeboss-community/skills.json")))
      .skills[0].id,
    "demo.note",
  );
  assert.equal(
    (
      await step({
        revision: 2,
        entries: [{ item: "skill:demo.note", version: "*", action: "delist", reason: "example" }],
      })
    ).items.length,
    0,
  );
  assert.equal((await step()).items.length, 1);
  topics = [];
  assert.equal((await step()).items.length, 0);
  assert.equal(blobs.size, 1);
  fs.symlinkSync("SKILL.md", path.join(dir, "alias"));
  git("add", "alias");
  git(
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=fixture@example.invalid",
    "commit",
    "-qm",
    "link",
  );
  assert.throws(() => gitFiles(dir, git("rev-parse", "HEAD")), /path/u);
});

test("legitimate HTML functions, local docs and fixed public dependencies remain readable", async () => {
  const { sourceIssue } = fromScripts("@t3tools/shared/VibeBossCommunityRules");
  for (const [file, body, hosts] of [
    ["assets/demo.html", "<script>(function(){return 1})()</script>", []],
    [
      "scripts/doc.py",
      'MAIN_NS = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"',
      [],
    ],
    ["templates/mail.html", '<a href="https://[doc-url-1]">Link</a>', []],
    ["examples/comment.py", "# https://example.com/example", []],
    ["templates/table.html", "const bytes = Uint8Array.from(atob(data), c=>c.charCodeAt(0))", []],
    ["scripts/demo.py", 'url="http://localhost:{port}"', ["localhost"]],
    ["templates/long.html", "<ol>" + "<li>item</li>".repeat(400) + "</ol>", []],
    [
      "assets/demo.html",
      '<script src="https://unpkg.com/library@1.2.3/demo.js"></script>',
      ["unpkg.com"],
    ],
  ])
    assert.equal(sourceIssue(file, body, hosts), undefined, file);
  assert.equal(
    sourceIssue("demo.html", '<script src="https://unpkg.com/library@latest/demo.js"></script>', [
      "unpkg.com",
    ]).code,
    "execute",
  );
  assert.equal(
    sourceIssue("demo.html", '<script src="https://unpkg.com/library@1.0.0/demo.js"></script>', [])
      .code,
    "host_unlisted",
  );
});
test("reviewed bytes grant only the approved exception, never to a community work", async () => {
  const files = skill(),
    file = "scripts/sample.tar.gz";
  const payload = txt("reviewed inert fixture");
  files.set(file, payload);
  const exception = {
    file,
    work: "note",
    rule: "archive",
    sha256: crypto.createHash("sha256").update(payload).digest("hex"),
    reason: bi("Reviewed archive"),
  };
  const v = {
    ...rev,
    version: rev.commit,
    verified: {
      id: "note",
      folder: "note",
      path: "skills/note",
      category: "office",
      tags: [],
      hosts: [],
      exceptions: [exception],
      licenseDigest: crypto.createHash("sha256").update(license.toString().trim()).digest("hex"),
    },
  };
  assert.equal((await runCheck(rev, files, scan)).error.code, "opaque");
  assert.deepEqual((await runCheck(v, files, scan)).item.entry.safetyNotes, [exception.reason]);
  files.set(file, txt("changed"));
  assert.equal((await runCheck(v, files, scan)).error.code, "changed");
  files.set(file, payload);
  files.set("scripts/other.tar.gz", payload);
  assert.equal((await runCheck(v, files, scan)).error.code, "opaque");
});
test("ranges check the newest eligible release and record the date without installing it", async () => {
  const { evaluateDependencies } = require("./vibeboss-community.cjs");
  const deps = [{ name: "data-package", ecosystem: "PyPI", version: ">=1.9.2" }];
  const sample = (severity) => async (url) => ({
    ok: true,
    json: async () =>
      url.includes("pypi.org")
        ? {
            releases: {
              "1.9.2": [{}],
              "1.10.0": [{}],
              "2.0.0": [{ yanked: true }],
              "2.1.1rc0": [{}],
            },
          }
        : { vulns: [{ id: "fixture", database_specific: { severity } }] },
  });
  const passed = await evaluateDependencies(deps, sample("MODERATE"), date);
  assert.equal(passed.blocked, false);
  assert.deepEqual(passed.checks, [{ ...deps[0], version: "1.10.0", checkedAt: date }]);
  assert.equal((await evaluateDependencies(deps, sample("HIGH"), date)).blocked, true);
});
test("daily verification uses the pinned owner, ignores unrelated commits, preserves old versions and cannot publish official entries", async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "vb-original-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const dir = path.join(tmp, "repo");
  fs.mkdirSync(dir);
  const git = (...args) =>
    execFileSync(
      "git",
      ["-c", "user.name=Fixture", "-c", "user.email=test@example.invalid", ...args],
      {
        cwd: dir,
        env: {
          PATH: process.env.PATH,
          HOME: tmp,
          GIT_CONFIG_GLOBAL: os.devNull,
          GIT_CONFIG_NOSYSTEM: "1",
        },
      },
    )
      .toString()
      .trim();
  git("init", "-q", "-b", "main");
  const folder = "skills/note";
  fs.mkdirSync(path.join(dir, folder), { recursive: true });
  const write = (name, bytes) => fs.writeFileSync(path.join(dir, name), bytes);
  const commit = () => {
    git("add", ".");
    git("commit", "-qm", "fixture");
    return git("rev-parse", "HEAD");
  };
  write("LICENSE", license);
  write(folder + "/SKILL.md", skill().get("SKILL.md"));
  const pinned = commit();
  const curated = {
    name: { zh: "会议记录", en: "Meeting notes" },
    author: "Example Studio",
    tags: [{ zh: "会议", en: "Meetings" }],
    needs: [{ zh: "录音稿", en: "Transcript" }],
    examples: [{ zh: "整理决议", en: "Summarize decisions" }],
    agents: ["claude", "agy"],
  };
  const catalog = {
    repositories: { [repo]: { repoId: 33, ownerId: 9 } },
    groups: [{ id: "office", skills: ["note", "protected"] }],
    skills: [
      {
        id: "note",
        folder: "note",
        label: "verified",
        ...curated,
        from: { repo, commit: pinned, path: folder },
      },
      { id: "protected", label: "official" },
    ],
  };
  let owner = 9,
    current = pinned,
    previous = empty("skill"),
    n = 0;
  const get = async (route) =>
    route.startsWith("search/")
      ? { total_count: 0, incomplete_results: false, items: [] }
      : route.includes("commits?")
        ? [{ sha: current }]
        : {
            id: 33,
            full_name: repo,
            owner: { id: owner },
            stargazers_count: 77,
            private: false,
            default_branch: "main",
            topics: [],
          };
  const keys = crypto.generateKeyPairSync("ed25519"),
    publicKey = keys.publicKey.export({ type: "spki", format: "der" }).toString("base64");
  const data = new Map(),
    store = {
      get: async (k) => data.get(k),
      put: async (k, v) => data.set(k, v),
      remove: async (k) => data.delete(k),
    };
  const step = async (tamper = false) => {
    const run = String(++n),
      plan = {
        ...(await discover({ get, previous, daily: true, now, catalog })),
        run,
        kind: "skill",
        priorRun: previous.run,
      },
      out = path.join(tmp, "out");
    assert.equal(
      plan.updates.some((u) => u.revision.verified?.id === "protected"),
      false,
    );
    await checkPlan(plan, out, scan, () => dir);
    if (tamper) {
      const file = path.join(out, "checked.json"),
        checked = JSON.parse(fs.readFileSync(file));
      checked.outcomes[0].item.entry.label = "official";
      fs.writeFileSync(file, JSON.stringify(checked));
    }
    previous = await publishPlan(plan, out, {
      run,
      previous,
      now,
      policy: { entries: [], revision: n },
      store,
      publicKey,
      sign: async (bytes) => crypto.sign(null, bytes, keys.privateKey),
    });
    return previous;
  };
  assert.equal((await discover({ get, previous, daily: false, now, catalog })).updates.length, 0);
  write("README.md", "unrelated");
  current = commit();
  assert.equal((await step()).items.length, 0);
  write(
    folder + "/SKILL.md",
    "---\nname: note\ndescription: Original source text\n---\nRead the note.",
  );
  current = commit();
  const updated = (await step()).items[0];
  assert.deepEqual(
    Object.fromEntries(Object.keys(curated).map((key) => [key, updated.entry[key]])),
    curated,
  );
  assert.equal(updated.category, "office");
  assert.deepEqual(updated.entry.summary, bi("Original source text"));
  assert.equal(updated.commit, current);
  const unchanged = await discover({ get, previous, daily: true, now, catalog });
  assert.equal(unchanged.updates.length, 0);
  assert.deepEqual(unchanged.stars, { [repo]: 77 });
  write(folder + "/reference.md", "update");
  current = commit();
  assert.equal((await step(true)).results[0].issues[0].code, "identity");
  assert.equal(previous.items[0].commit, updated.commit);
  write("LICENSE", "private");
  current = commit();
  assert.equal((await step()).results[0].issues[0].code, "license");
  owner = 100;
  assert.equal((await step()).results[0].issues[0].code, "owner");
  assert.equal(previous.items[0].commit, updated.commit);
});
