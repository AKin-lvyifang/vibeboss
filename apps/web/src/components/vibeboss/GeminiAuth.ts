import type { ProviderAuthMethod, ProviderInstanceConfig } from "@t3tools/contracts";
import { msg } from "gt-react";
import type { MessageResolver } from "../../i18n/messages";

function geminiConfig(instance: ProviderInstanceConfig | undefined) {
  const config = instance?.config;
  return instance?.driver === "acpRegistry" &&
    config !== null &&
    typeof config === "object" &&
    "agentId" in config &&
    config.agentId === "gemini" &&
    !("source" in config && config.source === "local")
    ? config
    : undefined;
}

export function geminiSignInHint(
  instance: ProviderInstanceConfig | undefined,
  methods: ReadonlyArray<ProviderAuthMethod> | undefined,
  selectedId: string,
  m: MessageResolver,
) {
  const config = geminiConfig(instance);
  if (!config || !methods?.length) return;
  const preferred =
    "authMethodId" in config && typeof config.authMethodId === "string"
      ? config.authMethodId.trim()
      : "";
  const selected = methods.find((method) => method.id === selectedId);
  switch (selected?.id ?? (preferred || methods[0]?.id)) {
    case "oauth-personal":
      return m(
        msg(
          "Google sign-in requires a Gemini Code Assist Standard or Enterprise license. For personal accounts, use Antigravity.",
        ),
      );
    case "gemini-api-key":
      return m(
        msg(
          "Gemini API key requires a paid key. Set GEMINI_API_KEY under Environment in Gemini CLI settings.",
        ),
      );
    case "vertex-ai":
      return m(
        msg(
          "Vertex AI requires a Vertex AI key in GOOGLE_API_KEY or a Google Cloud project, location and Application Default Credentials on the host.",
        ),
      );
    case "gateway":
      return m(
        msg(
          "Set GOOGLE_GEMINI_BASE_URL to your gateway URL under Environment in Gemini CLI settings.",
        ),
      );
  }
}

export function geminiCredentialError(
  instance: ProviderInstanceConfig | undefined,
  error: string | null,
  m: MessageResolver,
) {
  if (!error || !geminiConfig(instance)) return;
  // A resumed Gemini API key session without a key can also fall back to Google ADC.
  if (error.includes("Could not load the default credentials")) {
    return m(
      msg(
        "Google default credentials are missing. In Settings → Providers → Gemini CLI, check Vertex AI or choose Gemini API key. For a licensed work account, choose Log in with Google. For a personal account, use Antigravity.",
      ),
    );
  }
  if (error.includes("Gemini API key is missing or not configured")) {
    return m(
      msg(
        "Gemini CLI could not find an API key. Add GEMINI_API_KEY under Environment in Gemini CLI settings, then sign in with Gemini API key.",
      ),
    );
  }
}
