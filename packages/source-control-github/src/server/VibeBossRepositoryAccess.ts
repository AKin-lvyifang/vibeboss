import * as Cache from "effect/Cache";
import * as Data from "effect/Data";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as RequestResolver from "effect/RequestResolver";
import * as GraphQLClient from "effect/graphql/GraphQLClient";
import * as GraphQLResolver from "effect/graphql/GraphQLResolver";

import * as GitHubGraphQlClient from "./gitHubGraphQlClient.ts";
import * as GitHubRequestPolicy from "./GitHubRequestPolicy.ts";
import { VibeBossRepositoryAccessGraphQLGroup } from "./VibeBossRepositoryAccess.graphql.ts";

class Repository extends Data.Class<{
  readonly host: string;
  readonly owner: string;
  readonly name: string;
  readonly fingerprint: string;
}> {}

export const make = Effect.gen(function* () {
  const policy = yield* GitHubRequestPolicy.GitHubRequestPolicy;
  const client = yield* GraphQLClient.make(
    VibeBossRepositoryAccessGraphQLGroup.middleware(GitHubGraphQlClient.GitHubGraphQlAuth),
  ).pipe(Effect.provide(GitHubGraphQlClient.layer));
  const resolver = GraphQLResolver.aliased(client.RepositoryWriteAccess, {
    batchKey: GitHubGraphQlClient.batchKey,
  }).pipe(RequestResolver.batchN(50));

  const cache = yield* Cache.makeWith(
    ({ host, owner, name }: Repository) =>
      GraphQLResolver.request({ owner, name }, resolver).pipe(
        GitHubGraphQlClient.call({ host, operation: "repositoryWriteAccess", allowReserve: false }),
        Effect.timeout("5 seconds"),
        Effect.map(({ repository }) => {
          switch (repository?.viewerPermission) {
            case "ADMIN":
            case "MAINTAIN":
            case "WRITE":
              return true;
            case "READ":
            case "TRIAGE":
            case "MODERATE":
            case "TRIAGE_PLUS":
              return false;
            default:
              return null;
          }
        }),
        Effect.orElseSucceed(() => null),
      ),
    {
      capacity: 512,
      timeToLive: (exit) =>
        Exit.isSuccess(exit) && exit.value !== null ? Duration.minutes(5) : Duration.seconds(15),
    },
  );

  const read = Effect.fn("GitHub.repositoryWriteAccess")(
    function* (host: string, repository: string, byRepository: boolean) {
      const [owner, name, extra] = repository.toLowerCase().split("/");
      if (!owner || !name || extra !== undefined) return null;
      // Issues read as the host's account, PRs as the account chosen for this repository.
      const credential = yield* policy.credential(host, byRepository ? { repository } : undefined);
      const { fingerprint, token } = credential;
      return yield* Cache.get(cache, new Repository({ host, owner, name, fingerprint })).pipe(
        Effect.provideService(GitHubRequestPolicy.PinnedGitHubCredential, {
          host,
          token,
          credentialFingerprint: fingerprint,
        }),
      );
    },
    // Bound credential lookup too, leaving time for the cache to record a slow GitHub response.
    Effect.timeout("5100 millis"),
    Effect.orElseSucceed(() => null),
  );
  return {
    issues: (host: string, repository: string) => read(host, repository, false),
    pullRequests: (host: string, repository: string) => read(host, repository, true),
  };
});
