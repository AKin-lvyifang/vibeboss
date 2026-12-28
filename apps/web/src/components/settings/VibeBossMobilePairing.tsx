import {
  endpointDefaultPreferenceKey,
  type AccessClientSession,
} from "@t3tools/client-runtime/environment-access";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useState, type ComponentProps } from "react";
import { MobileAccessClients, type PairingLinkSharing } from "./AccessClientsSettings";
import { CreatePairingLink } from "./AuthorizedClientsSettings";
import { VibeBossMobileAccess } from "./VibeBossMobileAccess";
import { useMobileAccess } from "./VibeBossMobileAccessProvider";

export function isVibeBossMobileClient({ client, method, current }: AccessClientSession) {
  return (
    client.deviceType === "mobile" ||
    client.deviceType === "tablet" ||
    // Safari on iPad or in desktop mode identifies itself as a Mac.
    (method === "browser-session-cookie" && !current && client.deviceType !== "bot")
  );
}

type PairingOptions = Pick<
  ComponentProps<typeof CreatePairingLink>,
  "delegatableScopes" | "onPairingLinkCreated"
> & {
  visible: boolean;
  canRead: boolean;
  canWrite: boolean;
  environmentId: EnvironmentId | null;
  sharing: PairingLinkSharing;
};

export function useVibeBossMobilePairing({
  visible,
  canRead,
  canWrite,
  environmentId,
  delegatableScopes,
  onPairingLinkCreated,
  sharing,
}: PairingOptions) {
  const access = useMobileAccess(visible);
  const [mobileLinkId, setMobileLinkId] = useState<string | null>(null);
  const endpoint = visible ? access.endpoint : null;
  const clients = endpoint
    ? {
        ...sharing,
        endpoints: [endpoint, ...sharing.endpoints],
        defaultEndpointKey: endpointDefaultPreferenceKey(endpoint),
        newestLinkId: sharing.newestLinkId === mobileLinkId ? null : sharing.newestLinkId,
      }
    : sharing;
  return {
    sharing: clients,
    mobileSection:
      visible && access.available && environmentId !== null ? (
        <VibeBossMobileAccess
          access={access}
          pairing={
            canRead && canWrite ? (
              <CreatePairingLink
                mobileOnly
                environmentId={environmentId}
                delegatableScopes={delegatableScopes}
                onPairingLinkCreated={(created, watched) => {
                  if (watched) setMobileLinkId(created.id);
                  onPairingLinkCreated(created, watched);
                }}
              />
            ) : null
          }
        >
          {canRead ? (
            <MobileAccessClients
              environmentId={environmentId}
              mobileLinkId={endpoint ? mobileLinkId : null}
              isMobileSession={isVibeBossMobileClient}
              sharing={{
                ...clients,
                newestLinkId: mobileLinkId,
                servedByEnvironment: false,
                endpointUrl: null,
                endpoints: endpoint ? [endpoint] : [],
              }}
            />
          ) : null}
        </VibeBossMobileAccess>
      ) : null,
  };
}
