import type {
  CommunityRelease,
  CommunityPublisher,
} from "@t3tools/source-control-core/server/driver";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { GitHubRest, type GitHubRestInput } from "./GitHubRest.ts";
const login = "请在「设置 → 版本控制与 issue」登录 GitHub，然后重新发布。";
const repo = Schema.Struct({
  id: Schema.Int,
  owner: Schema.Struct({ id: Schema.Int }),
  private: Schema.Boolean,
  full_name: Schema.String,
  default_branch: Schema.String,
  topics: Schema.Array(Schema.String),
});
const sha = Schema.Struct({ sha: Schema.String.check(Schema.isPattern(/^[a-f0-9]{40}$/u)) });
const account = Schema.Struct({
  id: Schema.Int,
  login: Schema.String.check(Schema.isPattern(/^[\w-]+$/u)),
});
const ref = Schema.Struct({ object: sha });
const topics = Schema.Struct({ names: Schema.Array(Schema.String) });
const tags = Schema.Array(Schema.Struct({ name: Schema.String, commit: sha }));
const failed =
  "GitHub 操作未完成。请核对你的公开仓库创建、内容写入与主题管理权限，并检查仓库和版本是否已存在。";
export const make = Effect.gen(function* () {
  const api = yield* GitHubRest;
  const request = <S extends Schema.Top & { readonly DecodingServices: never }>(
    shape: S,
    path: string,
    method: GitHubRestInput["method"] = "GET",
    body?: unknown,
  ) =>
    api.rest({ operation: "VibeBoss.community", host: "github.com", path, method, body }).pipe(
      Effect.mapError((e) => (e._tag === "GitHubApiAuthenticationError" ? login : failed)),
      Effect.flatMap((result) =>
        Schema.decodeEffect(Schema.fromJsonString(shape))(result.body).pipe(
          Effect.mapError(() => failed),
        ),
      ),
    );
  const viewer = request(account, "user").pipe(Effect.mapError(() => login));
  const publish = Effect.fn("Community.publish")(function* (input: CommunityRelease) {
    const identity = yield* viewer;
    if (identity.id !== input.ownerId || identity.login !== input.login)
      return yield* Effect.fail("GitHub 账号已切换，请重新确认。");
    const topic = "vibeboss-" + input.kind;
    const name = identity.login + "/" + input.repository;
    const path = "repos/" + name;
    const existing = input.repoId !== undefined;
    if (input.remove && !existing) return yield* Effect.fail("下架需要原仓库编号。");
    const info = existing
      ? yield* request(repo, path)
      : yield* request(repo, "user/repos", "POST", {
          name: input.repository,
          private: false,
          auto_init: true,
        });
    if (
      info.owner.id !== identity.id ||
      info.private ||
      info.full_name.toLowerCase() !== name.toLowerCase() ||
      (existing && info.id !== input.repoId)
    )
      return yield* Effect.fail("仓库编号、归属或可见范围已变化，请重新确认。");
    const names = info.topics.filter((t) => t !== topic);
    if (input.remove) {
      const updated = yield* request(topics, path + "/topics", "PUT", { names });
      if (updated.names.includes(topic)) return yield* Effect.fail(failed);
      return { repoId: info.id, commit: "" };
    }
    const tag = "v" + input.version;
    const branch = encodeURIComponent(info.default_branch);
    const head = (yield* request(ref, path + "/git/ref/heads/" + branch)).object.sha;
    if (existing) {
      const prior = yield* request(tags, path + "/tags?per_page=100");
      if (prior.some((t) => t.name === tag)) return yield* Effect.fail("版本已存在，请升版。");
      if (!prior.some((t) => t.commit.sha === head && /^v\d+\.\d+\.\d+$/u.test(t.name)))
        return yield* Effect.fail("仓库有额外修改，未覆盖原文件。请先核对默认分支。");
    }
    const tree = yield* Effect.forEach(
      [...input.files],
      Effect.fnUntraced(function* ([file, bytes]) {
        const blob = yield* request(sha, path + "/git/blobs", "POST", {
          content: Buffer.from(bytes).toString("base64"),
          encoding: "base64",
        });
        return { path: file, mode: "100644", type: "blob", sha: blob.sha };
      }),
      { concurrency: 3 },
    );
    const root = yield* request(sha, path + "/git/trees", "POST", { tree });
    const commit = yield* request(sha, path + "/git/commits", "POST", {
      message: "Publish " + tag,
      tree: root.sha,
      parents: [head],
    });
    const published = yield* request(ref, path + "/git/refs/heads/" + branch, "PATCH", {
      sha: commit.sha,
      force: false,
    });
    if (published.object.sha !== commit.sha) return yield* Effect.fail(failed);
    const tagged = yield* request(ref, path + "/git/refs", "POST", {
      ref: "refs/tags/" + tag,
      sha: commit.sha,
    });
    if (tagged.object.sha !== commit.sha) return yield* Effect.fail(failed);
    const updated = yield* request(topics, path + "/topics", "PUT", { names: [...names, topic] });
    if (!updated.names.includes(topic)) return yield* Effect.fail(failed);
    return { repoId: info.id, commit: commit.sha };
  });
  return { viewer, publish } satisfies CommunityPublisher;
});
