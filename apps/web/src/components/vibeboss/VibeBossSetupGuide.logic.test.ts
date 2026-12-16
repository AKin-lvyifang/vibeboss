import {
  DEFAULT_SERVER_SETTINGS,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  buildSetupGuide,
  findSetupGuideEntry,
  isAvailableUnconfirmed,
  presetGuideKey,
} from "./VibeBossSetupGuide.logic";

function provider(id: string, driver: string, overrides: Partial<ServerProvider> = {}) {
  return {
    instanceId: ProviderInstanceId.make(id),
    driver: ProviderDriverKind.make(driver),
    displayName: id,
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-12-16T00:00:00.000Z",
    models: [],
    slashCommands: [],
    skills: [],
    ...overrides,
  } satisfies ServerProvider;
}

const missing = { installed: false, status: "error", auth: { status: "unknown" } } as const;
const presets = [
  { id: "doubao", name: "Doubao Work" },
  { id: "trae", name: "TRAE CLI" },
  { id: "workbuddy", name: "WorkBuddy" },
];

describe("buildSetupGuide", () => {
  it("splits agents into installed and not installed, adding presets nobody added yet", () => {
    const settings = {
      ...DEFAULT_SERVER_SETTINGS,
      providerInstances: {
        [ProviderInstanceId.make("doubao")]: {
          driver: ProviderDriverKind.make("acpRegistry"),
          config: { source: "local", commandPath: "doubao" },
        },
      },
    };
    const guide = buildSetupGuide({
      providers: [
        provider("codex", "codex", missing),
        provider("claudeAgent", "claudeAgent", { auth: { status: "unauthenticated" } }),
        provider("antigravity", "antigravity"),
        provider("doubao", "acpRegistry", missing),
        // Not first-class and not installed: left out, so the list stays short.
        provider("cursor", "cursor", missing),
        provider("devReplay", "replay"),
      ],
      settings,
      nameOf: (entry) => entry.displayName ?? entry.driver,
      isAllowed: () => true,
      presets,
      // The computer has WorkBuddy's CLI but nobody added it: listed as installed, ready to add.
      presetInstalled: (id) => id === "workbuddy",
    });

    expect(guide.installed.map((entry) => [entry.key, entry.state])).toEqual([
      ["antigravity", "ready"],
      ["claudeAgent", "signIn"],
      [presetGuideKey("workbuddy"), "add"],
    ]);
    expect(guide.notInstalled.map((entry) => entry.key)).toEqual([
      "codex",
      "doubao",
      presetGuideKey("trae"),
    ]);
    expect(guide.readyCount).toBe(1);
  });

  it("finds a preset again once Settings added it as an instance", () => {
    const guide = buildSetupGuide({
      providers: [provider("trae_1", "acpRegistry", missing)],
      settings: {
        ...DEFAULT_SERVER_SETTINGS,
        providerInstances: {
          [ProviderInstanceId.make("trae_1")]: {
            driver: ProviderDriverKind.make("acpRegistry"),
            config: { source: "local", commandPath: "~/.local/bin/traecli" },
          },
        },
      },
      nameOf: (entry) => entry.instanceId,
      isAllowed: () => true,
      presets,
    });
    const entries = [...guide.installed, ...guide.notInstalled];
    expect(findSetupGuideEntry(entries, presetGuideKey("trae"))?.key).toBe("trae_1");
  });

  it("calls a started ACP agent available, not ready, while its sign-in is unknown", () => {
    const unknown = { auth: { status: "unknown" } } as const;
    const guide = buildSetupGuide({
      providers: [
        provider("codex", "codex", unknown),
        provider("doubao", "acpRegistry", unknown),
        provider("trae", "acpRegistry"),
      ],
      settings: {
        ...DEFAULT_SERVER_SETTINGS,
        providerInstances: {
          [ProviderInstanceId.make("doubao")]: {
            driver: ProviderDriverKind.make("acpRegistry"),
            config: { source: "local", commandPath: "doubao" },
          },
          [ProviderInstanceId.make("trae")]: {
            driver: ProviderDriverKind.make("acpRegistry"),
            config: { source: "local", commandPath: "~/.local/bin/traecli" },
          },
        },
      },
      nameOf: (entry) => entry.instanceId,
      isAllowed: () => true,
      presets: [],
    });
    expect(
      guide.installed.map((entry) => [entry.key, entry.state, isAvailableUnconfirmed(entry)]),
    ).toEqual([
      ["codex", "ready", false],
      ["doubao", "ready", true],
      ["trae", "ready", false],
    ]);
  });
});
