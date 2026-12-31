// node scripts/vibeboss/community/mock-highlights.mjs reasons.json [catalog.json] [voices.json]
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { bytesToSign } from "@t3tools/shared/VibeBossCommunityCatalog";
import { verifyHighlights } from "@t3tools/shared/VibeBossCommunityHighlights";

const [reasonsPath, catalogPath, voicesPath] = process.argv.slice(2);
if (!reasonsPath) throw new Error("Expected reasons.json [catalog.json] [voices.json]");
const read = async (path) => JSON.parse(await NodeFSP.readFile(path, "utf8"));
const reasons = await read(reasonsPath);
const catalog = catalogPath ? await read(catalogPath) : { skills: [] };
const feedback = voicesPath ? await read(voicesPath) : {};
const items = Object.fromEntries(
  Object.entries(reasons).map(([id, reason]) => {
    const voices = (feedback[id] ?? []).map(({ source, date, url, zh, en }) => ({
      source,
      date,
      url,
      text: { zh, en },
    }));
    return [id, { reason, ...(voices.length >= 3 ? { voices: voices.slice(0, 5) } : {}) }];
  }),
);
const repos = {};
for (const { githubRepo, githubStars } of catalog.skills) {
  if (githubRepo && Number.isSafeInteger(githubStars))
    repos[githubRepo.toLowerCase()] = { stars: githubStars };
}
const { privateKey, publicKey } = NodeCrypto.generateKeyPairSync("ed25519");
const key = publicKey.export({ type: "spki", format: "der" }).toString("base64");
function sign(purpose, data) {
  const payload = JSON.stringify(data);
  const bytes = bytesToSign(purpose, "community", payload);
  const signature = NodeCrypto.sign(null, bytes, privateKey).toString("base64");
  return JSON.stringify({ payload, signature });
}
const updatedAt = new Date().toISOString();
const signed = sign("highlights", { format: 1, updatedAt, items, repos });
const sample = await verifyHighlights(signed, key);
const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "vb-highlights-"));
const file = NodePath.join(dir, "highlights.json");
await NodeFSP.writeFile(file, signed);

// The loopback override also routes both community indexes here. Keep official lists intact.
const feeds = new Map();
for (const kind of ["skill", "plugin"]) {
  feeds.set(
    "/" + kind + "s/community/index.json",
    sign(kind, {
      format: 1,
      kind,
      run: "local",
      checkedAt: updatedAt,
      items: [],
      results: [],
      bindings: [],
      garbage: [],
    }),
  );
}
const server = NodeHttp.createServer(async (req, res) => {
  const body =
    req.url === "/skills/community/highlights.json"
      ? await NodeFSP.readFile(file).catch(() => undefined)
      : feeds.get(req.url);
  res.writeHead(body ? 200 : 404, {
    "content-type": "application/json",
    "cache-control": "no-store",
  });
  res.end(body);
});
server.listen(0, "127.0.0.1", () => {
  console.log("Sample:", file);
  console.log(
    "Items:",
    Object.keys(sample.items).length,
    "Repositories:",
    Object.keys(sample.repos).length,
  );
  console.log(
    "export VIBEBOSS_COMMUNITY_CATALOG_URL=http://127.0.0.1:" + server.address().port + "/",
  );
  console.log("export VIBEBOSS_COMMUNITY_TEST_PUBLIC_KEY=" + key);
});
