import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as FeatureFlags from "./FeatureFlags.ts";

it.effect("resolves T3CODE_FEATURE_FLAGS lists", () =>
  Effect.gen(function* () {
    const cases: ReadonlyArray<
      readonly [string | undefined, Partial<FeatureFlags.FeatureFlagValues>]
    > = [
      [undefined, {}],
      ["github_app_client_id=", { githubAppClientId: Option.none() }],
      [" secret_providers , typo_flag ", { secretProviders: true }],
      ["home_widgets", { homeWidgets: true }],
      [
        "secret_providers=0,github_app_client_id=Iv23=x",
        { githubAppClientId: Option.some("Iv23=x") },
      ],
      // One bad value restores the defaults.
      ["github_app_client_id=Iv23,secret_providers=maybe", {}],
      ["github_app_client_id=,secret_providers=maybe", { githubAppClientId: Option.none() }],
    ];
    for (const [list, expected] of cases) {
      assert.deepStrictEqual(yield* FeatureFlags.resolve(list), {
        secretProviders: false,
        homeWidgets: false,
        githubAppClientId: Option.some("Iv23lizWMNSW2E0qsFdM"),
        ...expected,
      });
    }
  }),
);
