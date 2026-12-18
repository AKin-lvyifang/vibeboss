import { afterEach, expect, it, vi } from "vite-plus/test";

// Keep config parsing independent of local env files and build credentials.
vi.mock("../../scripts/lib/public-config.ts", () => ({
  loadRepoEnv: () => ({
    APP_VARIANT: process.env.APP_VARIANT,
    T3CODE_RELAY_URL: "https://relay.example.org",
    EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY: "configured",
  }),
}));

afterEach(() => {
  vi.unstubAllEnvs();
});

async function loadConfig(variant: string | undefined) {
  vi.resetModules();
  vi.stubEnv("APP_VARIANT", variant);
  return (await import("./app.config.ts")).default;
}

it.each(["prod"])("rejects APP_VARIANT=%j before selecting production IDs", async (value) => {
  await expect(loadConfig(value)).rejects.toThrow(
    "APP_VARIANT must be development, preview, or production.",
  );
});

it.each([
  [undefined, "io.vibeboss.app", "vibeboss", "VibeBoss"],
  ["production", "io.vibeboss.app", "vibeboss", "VibeBoss"],
  ["development", "io.vibeboss.app.dev", "vibeboss-dev", "VibeBoss Dev"],
  ["preview", "io.vibeboss.app.preview", "vibeboss-preview", "VibeBoss Preview"],
])(
  "keeps a standalone pairing client for APP_VARIANT=%j",
  async (value, identifier, scheme, name) => {
    const config = await loadConfig(value);
    expect(config.ios?.bundleIdentifier).toBe(identifier);
    expect(config.android?.package).toBe(identifier);
    expect(config).toMatchObject({ name, scheme, updates: { enabled: false } });
    expect(config.ios?.appleTeamId).toBeUndefined();
    expect(config.updates?.url).toBeUndefined();
    expect(config.extra?.eas).toBeUndefined();
    expect(config.extra?.clerk).toBeUndefined();
    expect(config.extra?.relay).toBeUndefined();
  },
);
