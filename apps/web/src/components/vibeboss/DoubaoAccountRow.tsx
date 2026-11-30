import type { EnvironmentId, ProviderInstanceConfig, VibeBossTodayLogin } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { useState } from "react";

import { ensureLocalApi } from "../../localApi";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { vibeBossEnvironment } from "../../state/vibeboss";
import { acpLocalPresetForCommand } from "../settings/acpLocalPresets";
import { SettingsRow } from "../settings/settingsLayout";
import { Button } from "../ui/button";
import { TodayLoginDialog } from "./TodayLoginDialog";

/** Doubao Work's ACP server advertises no sign-in, so VibeBoss runs its QR login instead. */
export function isDoubaoInstance(instance: Pick<ProviderInstanceConfig, "driver" | "config">) {
  const config = instance.config as Readonly<Record<string, unknown>> | undefined;
  return (
    instance.driver === "acpRegistry" &&
    config?.source === "local" &&
    typeof config.commandPath === "string" &&
    acpLocalPresetForCommand(config.commandPath)?.id === "doubao"
  );
}

/** The provider settings Account row for Doubao Work: shows its sign-in, opens the QR login, signs out. */
export function DoubaoAccountRow(props: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
}) {
  const gt = useGT();
  const query = useEnvironmentQuery(
    vibeBossEnvironment.todayLoginStatus({ environmentId: props.environmentId, input: {} }),
  );
  const start = useAtomCommand(vibeBossEnvironment.startTodayLogin);
  const logout = useAtomCommand(vibeBossEnvironment.logoutToday);
  const [signingOut, setSigningOut] = useState(false);
  const [login, setLogin] = useState<VibeBossTodayLogin | null>(null);

  const signedIn = query.data?.signedIn ?? (query.error ? false : null);

  const openLogin = async () => {
    const result = await start({ environmentId: props.environmentId, input: {} });
    if (result._tag === "Success") setLogin(result.value);
  };

  const signOut = async () => {
    const confirmed = await ensureLocalApi().dialogs.confirm(
      gt("Sign out of Doubao Work? Today stops reading Lark until you sign in again."),
    );
    if (!confirmed) return;
    setSigningOut(true);
    await logout({ environmentId: props.environmentId, input: {} });
    setSigningOut(false);
    query.refresh();
  };

  return (
    <>
      <SettingsRow
        title={gt("Account")}
        description={
          <span role="status">
            {signedIn === null
              ? gt("Checking your account…")
              : signedIn
                ? gt("Signed in.")
                : gt("Sign in on {environment}.", { environment: props.environmentLabel })}
          </span>
        }
        control={
          // `doubao auth login` exits at once while signed in, so switching is sign out, then in.
          signedIn ? (
            <Button size="sm" variant="ghost" disabled={signingOut} onClick={() => void signOut()}>
              {gt("Sign out")}
            </Button>
          ) : (
            <Button
              size="sm"
              variant="outline"
              disabled={signedIn === null}
              onClick={() => void openLogin()}
            >
              {gt("Sign in")}
            </Button>
          )
        }
      />
      {login !== null ? (
        <TodayLoginDialog
          environmentId={props.environmentId}
          initial={login}
          onRefresh={() => void openLogin()}
          onClose={() => setLogin(null)}
          onSignedIn={query.refresh}
        />
      ) : null}
    </>
  );
}
