import { describe, expect, it } from "vite-plus/test";

import { resolveWizardNavigation, withPrivateCodexLogin } from "./AddProviderInstanceDialog.logic";

describe("withPrivateCodexLogin", () => {
  it("gives an added Codex instance its own login home", () => {
    expect(withPrivateCodexLogin("codex_api", { setupMode: "existing" })).toEqual({
      setupMode: "existing",
      shadowHomePath: "~/.codex-t3/codex_api",
    });
  });

  it("keeps a home the user chose", () => {
    const config = { setupMode: "existing", homePath: "~/work-codex" };
    expect(withPrivateCodexLogin("codex_api", config)).toBe(config);
  });
});

describe("resolveWizardNavigation", () => {
  const invalidId = { instanceIdError: "Instance ID is required." };

  // regression: #2813 the wizard advanced past an invalid instance id
  it("blocks Next from Identity to Config while the instance id is invalid", () => {
    expect(resolveWizardNavigation(1, 2, 3, invalidId)).toEqual({
      kind: "blocked",
      step: 1,
      error: "Instance ID is required.",
    });
  });
});
