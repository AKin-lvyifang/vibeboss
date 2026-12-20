import { DEFAULT_UNIFIED_SETTINGS, type NetworkEgressMode } from "@t3tools/contracts/settings";
import { checkedProxy } from "@t3tools/shared/VibeBossProxyAddress";
import { useState } from "react";
import { useGT } from "gt-react";

import { DraftInput } from "../ui/draft-input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import {
  SettingResetButton,
  SettingsPageContainer,
  SettingsRow,
  SettingsSection,
} from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import { ClaudeEgressSettings } from "./VibeBossClaudeEgressSettings";
import { useScopedSettings, useUpdateScopedSettings } from "./useScopedSettings";

const MODES: ReadonlyArray<NetworkEgressMode> = ["system", "direct", "proxy"];

export function VibeBossNetworkSettingsPanel() {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const [invalidDraft, setInvalidDraft] = useState<string | null>(null);
  const mode = invalidDraft === null ? settings.networkEgressMode : "proxy";
  const saveCustom = (raw: string) => {
    let url: string;
    try {
      url = checkedProxy(raw.trim());
    } catch {
      setInvalidDraft(raw);
      return;
    }
    setInvalidDraft(null);
    updateSettings({ networkEgressMode: "proxy", networkEgressProxyUrl: url });
  };
  const modeLabel = (mode: NetworkEgressMode) =>
    mode === "system"
      ? gt({ context: "network egress option" })`Follow system`
      : mode === "direct"
        ? gt({ context: "network egress option: no proxy" })`Direct`
        : gt({ context: "network egress option" })`Custom proxy`;

  return (
    <SettingsPageContainer>
      <SettingsSection id="network-egress-section" hideTitle title={gt`Network egress`}>
        <SettingsRow
          serverScoped
          settingKeys={["networkEgressMode"]}
          {...searchableSetting("network-egress")}
          description={gt`Applies to KevinHarness requests and all agents. New sessions use changes immediately. Follow system uses this computer’s proxy settings, including PAC.`}
          resetAction={
            settings.networkEgressMode !== DEFAULT_UNIFIED_SETTINGS.networkEgressMode ? (
              <SettingResetButton
                ariaLabel={gt`Reset network egress to default`}
                onClick={() => {
                  setInvalidDraft(null);
                  updateSettings({ networkEgressMode: DEFAULT_UNIFIED_SETTINGS.networkEgressMode });
                }}
              />
            ) : null
          }
          control={
            <Select
              value={mode}
              onValueChange={(value) => {
                if (value === "proxy") saveCustom(settings.networkEgressProxyUrl);
                else if (value !== null) {
                  setInvalidDraft(null);
                  updateSettings({ networkEgressMode: value });
                }
              }}
            >
              <SelectTrigger size="sm" className="w-full sm:w-40" aria-label={gt`Network egress`}>
                <SelectValue>{modeLabel(mode)}</SelectValue>
              </SelectTrigger>
              <SelectPopup align="end" alignItemWithTrigger={false}>
                {MODES.map((mode) => (
                  <SelectItem key={mode} hideIndicator value={mode}>
                    {modeLabel(mode)}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          }
        />
        {mode === "proxy" ? (
          <SettingsRow
            serverScoped
            settingKeys={["networkEgressProxyUrl"]}
            {...searchableSetting("network-proxy-url")}
            control={
              <div className="flex flex-col gap-1">
                <DraftInput
                  size="sm"
                  className="w-full sm:w-72"
                  aria-invalid={invalidDraft !== null}
                  aria-describedby={invalidDraft !== null ? "proxy-address-error" : undefined}
                  value={invalidDraft ?? settings.networkEgressProxyUrl}
                  onCommit={saveCustom}
                  placeholder="http://127.0.0.1:7890"
                  spellCheck={false}
                  aria-label={gt`Proxy address`}
                />
                {invalidDraft !== null && (
                  <p id="proxy-address-error" role="alert" className="text-xs text-destructive">
                    {gt`Enter a valid proxy address. Your current connection is still in use.`}
                  </p>
                )}
              </div>
            }
          />
        ) : null}
      </SettingsSection>
      <ClaudeEgressSettings />
    </SettingsPageContainer>
  );
}
