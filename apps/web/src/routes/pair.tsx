import { createFileRoute, redirect, useRouter } from "@tanstack/react-router";

import {
  HostedPairingRouteSurface,
  PairingPendingSurface,
  PairingRouteSurface,
} from "../components/auth/PairingRouteSurface";
import { VibeBossWebPushPairTarget } from "../components/vibeboss/VibeBossWebPushPrompt";
import { takePairReturnPath } from "../vibebossWebPush.logic";

export const Route = createFileRoute("/pair")({
  beforeLoad: async ({ context }) => {
    const { authGateState } = context;
    if (authGateState.status === "hosted-pairing") {
      return {
        authGateState,
      };
    }

    if (
      authGateState.status === "authenticated" ||
      authGateState.status === "hosted-static" ||
      authGateState.status === "guest"
    ) {
      throw redirect({ to: "/", replace: true });
    }
    return {
      authGateState,
    };
  },
  component: PairRouteView,
  pendingComponent: PairRoutePendingView,
});

function PairRouteView() {
  const router = useRouter();
  const { authGateState } = Route.useRouteContext();

  if (!authGateState) {
    return null;
  }

  if (authGateState.status === "hosted-pairing") {
    return <HostedPairingRouteSurface />;
  }

  return (
    <>
      <VibeBossWebPushPairTarget />
      <PairingRouteSurface
        auth={authGateState.auth}
        onAuthenticated={() => {
          // Recreate the connection so WebSocket and cached scopes use the new pairing cookie.
          // VibeBoss: return to the thread link that sent the user here, once.
          router.history.replace(takePairReturnPath() ?? "/");
          router.history.flush();
          window.location.reload();
        }}
        {...(authGateState.errorMessage ? { initialErrorMessage: authGateState.errorMessage } : {})}
      />
    </>
  );
}

function PairRoutePendingView() {
  return <PairingPendingSurface />;
}
