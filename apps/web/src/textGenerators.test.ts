import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  googleBaseUrl,
  nextTextGeneratorId,
  parseGoogleBaseUrl,
  textGeneratorBrand,
  textGeneratorDisplayName,
} from "./textGenerators";

describe("nextTextGeneratorId", () => {
  it("skips ids that would make a selection name another target", () => {
    const settings = {
      providerInstances: {
        [ProviderInstanceId.make("openai")]: { driver: ProviderDriverKind.make("codex") },
      },
      textGenerators: {
        [ProviderInstanceId.make("openai-2")]: {
          kind: "openaiCompatible" as const,
          baseUrl: "https://api.openai.com/v1",
          apiKey: "",
          enabled: true,
        },
      },
    };
    const providers = [{ instanceId: ProviderInstanceId.make("openai-3") }];

    expect(nextTextGeneratorId("openai", settings, providers)).toBe("openai-4");
    // A driver's default instance id is taken even before it has a snapshot or config.
    expect(nextTextGeneratorId("antigravity", settings, [])).toBe("antigravity-2");
    expect(nextTextGeneratorId("openrouter", settings, providers)).toBe("openrouter");
  });
});

describe("Google base URLs", () => {
  it("encodes each way of reaching Google and reads it back", () => {
    const cases = [
      {
        access: { api: "gemini", project: "", region: "global" },
        url: "https://generativelanguage.googleapis.com/v1beta",
      },
      {
        access: { api: "agentPlatform", project: "", region: "global" },
        url: "https://aiplatform.googleapis.com/v1",
      },
      {
        access: { api: "agentPlatform", project: "my-proj", region: "global" },
        url: "https://aiplatform.googleapis.com/v1/projects/my-proj/locations/global",
      },
      {
        access: { api: "agentPlatform", project: "my-proj", region: "europe-west4" },
        url: "https://europe-west4-aiplatform.googleapis.com/v1/projects/my-proj/locations/europe-west4",
      },
    ] as const;
    for (const { access, url } of cases) {
      expect(googleBaseUrl(access)).toBe(url);
      expect(parseGoogleBaseUrl(url)).toEqual(access);
    }
    // A blank region with a project falls back to the global endpoint.
    expect(googleBaseUrl({ api: "agentPlatform", project: " p ", region: " " })).toBe(
      "https://aiplatform.googleapis.com/v1/projects/p/locations/global",
    );
  });

  it("names and brands Google generators", () => {
    const config = (baseUrl: string) => ({
      kind: "google" as const,
      baseUrl,
      apiKey: "",
      enabled: true,
    });
    expect(
      textGeneratorDisplayName(config("https://generativelanguage.googleapis.com/v1beta")),
    ).toBe("Google");
    expect(textGeneratorDisplayName(config("https://aiplatform.googleapis.com/v1"))).toBe(
      "Google Agent Platform",
    );
    expect(textGeneratorBrand(config("https://aiplatform.googleapis.com/v1"))).toBe("google");
  });
});
