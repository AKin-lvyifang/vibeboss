import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { DEEPSEEK_CHECKING } from "@t3tools/shared/vendorCliInstall";
import { describe, expect, it } from "vite-plus/test";

import { getProviderSummary } from "./providerStatus.ts";

const provider: ServerProvider = {
  instanceId: ProviderInstanceId.make("codex"),
  driver: ProviderDriverKind.make("codex"),
  enabled: true,
  installed: true,
  version: "1.0.0",
  status: "ready",
  auth: { status: "authenticated", label: "ChatGPT" },
  checkedAt: "2026-08-23T00:00:00.000Z",
  models: [],
  slashCommands: [],
  skills: [],
};

describe("getProviderSummary", () => {
  it("distinguishes a pending DeepSeek check from an unprepared registry agent", () => {
    const row = {
      ...provider,
      driver: ProviderDriverKind.make("acpRegistry"),
      installed: false,
      status: "warning" as const,
      auth: { status: "unknown" as const },
    };
    expect(getProviderSummary({ ...row, message: DEEPSEEK_CHECKING }).headline).toBe(
      "Checking provider status",
    );
    expect(getProviderSummary(row).headline).toBe("Not installed");
  });

  it("does not hide a provider error behind a previous authenticated state", () => {
    expect(
      getProviderSummary({
        ...provider,
        status: "error",
        message: "The provider process failed to start.",
      }),
    ).toEqual({
      headline: "Unavailable",
      detail: "The provider process failed to start.",
    });
  });

  it("keeps authentication failures actionable when their provider status is error", () => {
    expect(
      getProviderSummary({
        ...provider,
        status: "error",
        auth: { status: "unauthenticated" },
        message: "Run codex login.",
      }),
    ).toEqual({
      headline: "Not signed in",
      detail: "Run codex login.",
    });
  });
});
