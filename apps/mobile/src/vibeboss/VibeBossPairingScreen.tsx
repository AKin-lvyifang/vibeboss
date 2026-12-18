import { useGT } from "gt-react-native";
import type { ComponentProps } from "react";

import { Button } from "../components/ui/Button";
import { SettingsScreen } from "../features/settings/components/SettingsScreen";

export function VibeBossPairingScreen({
  initial,
  ...props
}: ComponentProps<typeof SettingsScreen> & { readonly initial?: boolean }) {
  const gt = useGT();
  return initial ? (
    <SettingsScreen workspaceRoot title={gt`Connect computer`}>
      {props.children}
    </SettingsScreen>
  ) : (
    <SettingsScreen {...props} />
  );
}

export function VibeBossConnectButton({
  initial,
  ...props
}: Pick<ComponentProps<typeof Button>, "disabled" | "loading" | "onPress"> & {
  readonly initial?: boolean;
}) {
  const gt = useGT();
  if (!initial) return null;
  return <Button label={gt`Connect computer`} tone="contrast" fullWidth {...props} />;
}
