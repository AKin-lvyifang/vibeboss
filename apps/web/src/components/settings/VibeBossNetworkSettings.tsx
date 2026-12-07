import { DEFAULT_UNIFIED_SETTINGS, type NetworkEgressMode } from "@t3tools/contracts/settings";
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
          description={gt`Applies to text generators, memory tidying, and agents started afterwards. Follow system uses this machine's proxy when it has one, otherwise connects directly.`}
          resetAction={
            settings.networkEgressMode !== DEFAULT_UNIFIED_SETTINGS.networkEgressMode ? (
              <SettingResetButton
                ariaLabel={gt`Reset network egress to default`}
                onClick={() =>
                  updateSettings({ networkEgressMode: DEFAULT_UNIFIED_SETTINGS.networkEgressMode })
                }
              />
            ) : null
          }
          control={
            <Select
              value={settings.networkEgressMode}
              onValueChange={(value) => {
                if (value !== null) updateSettings({ networkEgressMode: value });
              }}
            >
              <SelectTrigger size="sm" className="w-full sm:w-40" aria-label={gt`Network egress`}>
                <SelectValue>{modeLabel(settings.networkEgressMode)}</SelectValue>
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
        {settings.networkEgressMode === "proxy" ? (
          <SettingsRow
            serverScoped
            settingKeys={["networkEgressProxyUrl"]}
            {...searchableSetting("network-proxy-url")}
            control={
              <DraftInput
                size="sm"
                className="w-full sm:w-72"
                value={settings.networkEgressProxyUrl}
                onCommit={(next) => updateSettings({ networkEgressProxyUrl: next.trim() })}
                placeholder="http://127.0.0.1:7890"
                spellCheck={false}
                aria-label={gt`Proxy address`}
              />
            }
          />
        ) : null}
      </SettingsSection>
      <ClaudeEgressSettings />
    </SettingsPageContainer>
  );
}
