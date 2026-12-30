// oxlint-disable effecttsgo/node-builtin-import -- Ed25519 keys and signatures use Node's native implementation.
import * as NodeCrypto from "node:crypto";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { syncPeer } from "@t3tools/contracts/vibebossSync";
import { isPrivateNetworkHost } from "@t3tools/shared/hostClassification";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Secrets from "../auth/ServerSecretStore.ts";
import { failure } from "./SyncFiles.ts";
import { json, id } from "./SyncStore.ts";
import type { Inventory } from "./SyncModel.ts";

type Proof = Extract<typeof syncPeer.check.request.Type, { action: "prove" }>;
const decode = Schema.decodeUnknownEffect(syncPeer.check.reply);
const Address = Schema.Struct({
  environmentId: EnvironmentId,
  linkedAt: Schema.String,
  publicKey: Schema.String,
  origin: Schema.NullOr(Schema.String),
});
const decodeAddress = Schema.decodeUnknownEffect(Schema.fromJsonString(Address));
const bytes = (proof: Proof) =>
  Buffer.from(
    json(["vibeboss-sync-origin-v1", proof.environmentId, proof.origin, proof.challenge]),
  );
type RequestProof = (proof: Proof) => Effect.Effect<unknown, never>;
const usable = (origin: string) => {
  const url = URL.parse(origin);
  return (
    url?.protocol === "https:" &&
    url.origin === origin &&
    url.hostname.includes(".") &&
    !url.port &&
    !isPrivateNetworkHost(url.hostname) &&
    !url.hostname.endsWith(".internal")
  );
};

export const makeIdentity = Effect.fn("Sync.identity")(function* (local: EnvironmentId) {
  const secrets = yield* Secrets.ServerSecretStore,
    sql = yield* SqlClient.SqlClient;
  const keyName = "vibeboss-sync-signing-key";
  const saved = yield* secrets.get(keyName);
  const privateKey = yield* Effect.try({
    try: () =>
      saved._tag === "Some"
        ? NodeCrypto.createPrivateKey({
            key: Buffer.from(saved.value),
            format: "der",
            type: "pkcs8",
          })
        : NodeCrypto.generateKeyPairSync("ed25519").privateKey,
    catch: () => failure("read_failed"),
  });
  if (saved._tag === "None")
    yield* secrets.create(keyName, privateKey.export({ format: "der", type: "pkcs8" }));
  const publicKey = NodeCrypto.createPublicKey(privateKey)
    .export({ format: "der", type: "spki" })
    .toString("base64");
  const known = new Map<EnvironmentId, typeof Address.Type>();
  for (const row of yield* sql<{
    value: string;
  }>`SELECT value FROM vibeboss_sync_group WHERE key LIKE 'origin:%'`) {
    const address = yield* decodeAddress(row.value);
    known.set(address.environmentId, address);
  }
  const sign = (proof: Proof, origin: string | null) => {
    if (proof.environmentId !== local || origin !== proof.origin)
      return Effect.fail(failure("identity_mismatch"));
    return Effect.succeed({
      ...proof,
      signature: NodeCrypto.sign(null, bytes(proof), privateKey).toString("base64"),
    });
  };
  const verified = Effect.fn("Sync.verifyOrigin")(
    function* (address: typeof Address.Type, request: RequestProof) {
      const { origin, environmentId } = address;
      if (!origin || !usable(origin)) return false;
      const proof: Proof = { action: "prove", origin, environmentId, challenge: id() };
      const result = yield* decode(yield* request(proof));
      if (
        result.action !== "prove" ||
        result.environmentId !== environmentId ||
        result.origin !== origin ||
        result.challenge !== proof.challenge
      )
        return false;
      return yield* Effect.try({
        try: () => {
          const key = NodeCrypto.createPublicKey({
            key: Buffer.from(address.publicKey, "base64"),
            format: "der",
            type: "spki",
          });
          return (
            key.asymmetricKeyType === "ed25519" &&
            NodeCrypto.verify(null, bytes(proof), key, Buffer.from(result.signature, "base64"))
          );
        },
        catch: () => failure("identity_mismatch"),
      });
    },
    Effect.orElseSucceed(() => false),
  );
  // Only a response to our own authenticated call may pin a peer key. An inbound
  // caller's self-reported ID cannot redirect an existing outgoing credential.
  const learn = Effect.fn("Sync.learnOrigin")(function* (
    remote: Inventory,
    linkedAt: string,
    request: RequestProof,
  ) {
    const { environmentId, publicOrigin: origin, publicKey: remoteKey } = remote;
    const previous = known.get(environmentId);
    if (previous?.linkedAt === linkedAt && previous.publicKey !== remoteKey)
      return yield* failure("identity_mismatch");
    const next = { environmentId, linkedAt, publicKey: remoteKey, origin };
    if (previous && json(previous) === json(next)) return;
    if (origin && !(yield* verified(next, request))) return;
    yield* sql`INSERT OR REPLACE INTO vibeboss_sync_group(key,value) VALUES(${"origin:" + environmentId},${json(next)})`;
    known.set(environmentId, next);
  });
  const resolve = Effect.fn("Sync.resolveOrigin")(function* (
    env: EnvironmentId,
    linkedAt: string,
    request: RequestProof,
  ) {
    const address = known.get(env);
    if (!address?.origin || linkedAt !== address.linkedAt) return;
    if (!(yield* verified(address, request))) return;
    return address.origin;
  });
  return { publicKey, sign, learn, resolve };
});
