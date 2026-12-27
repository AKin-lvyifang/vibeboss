import type { EnvironmentId } from "@t3tools/contracts";
import { type ComponentProps, useState } from "react";
import { AuthorizedClientsHeaderAction, PairingClientsList } from "./AuthorizedClientsSettings";
import { endpointDefaultPreferenceKey } from "./ConnectionsSettings.logic";
import { useMobileAccess } from "./VibeBossMobileAccessProvider";
import { VibeBossMobileAccess } from "./VibeBossMobileAccess";

type PairingOptions = Pick<
  ComponentProps<typeof AuthorizedClientsHeaderAction>,
  "delegatableScopes" | "onPairingLinkCreated"
> & {
  visible: boolean;
  environmentId: EnvironmentId | null;
  canRead: boolean;
  list: ComponentProps<typeof PairingClientsList>;
};

export function useVibeBossMobilePairing({
  visible,
  environmentId,
  canRead,
  delegatableScopes,
  onPairingLinkCreated,
  list,
}: PairingOptions) {
  const access = useMobileAccess(visible);
  const [mobilePairingId, setMobilePairingId] = useState<string | null>(null);
  const endpoint = visible ? access.endpoint : null;
  const clients = endpoint
    ? {
        ...list,
        endpoints: [endpoint, ...list.endpoints],
        defaultEndpointKey: endpointDefaultPreferenceKey(endpoint),
      }
    : list;
  const latest = list.pairingLinks.find((link) => link.id === list.sharedPairingLinkId);
  const showMobile = visible && access.available && environmentId !== null;
  const mobileClients =
    showMobile && canRead
      ? list.clientSessions.filter(
          ({ client, method, current }) =>
            client.deviceType === "mobile" ||
            client.deviceType === "tablet" ||
            // Safari on iPad or in desktop mode identifies itself as a Mac.
            (method === "browser-session-cookie" && !current && client.deviceType !== "bot"),
        )
      : [];
  const mobileLinks =
    endpoint && canRead ? list.pairingLinks.filter((link) => link.id === mobilePairingId) : [];

  return {
    authorizedClients: <PairingClientsList {...clients} />,
    latestLink:
      latest && latest.id !== mobilePairingId ? (
        <PairingClientsList {...clients} pairingLinks={[latest]} clientSessions={[]} />
      ) : undefined,
    mobileSection: showMobile ? (
      <VibeBossMobileAccess
        access={access}
        pairing={
          canRead && list.canRevoke ? (
            <AuthorizedClientsHeaderAction
              mobileOnly
              environmentId={environmentId}
              delegatableScopes={delegatableScopes}
              onPairingLinkCreated={(created) => {
                setMobilePairingId(created.id);
                onPairingLinkCreated(created);
              }}
              clientSessions={null}
              isRevokingOtherClients={false}
              onRevokeOtherClients={() => {}}
            />
          ) : null
        }
      >
        {mobileLinks.length || mobileClients.length ? (
          <PairingClientsList
            {...clients}
            servedByEnvironment={false}
            endpointUrl={null}
            endpoints={endpoint ? [endpoint] : []}
            pairingLinks={mobileLinks}
            clientSessions={mobileClients}
          />
        ) : null}
      </VibeBossMobileAccess>
    ) : null,
  };
}
