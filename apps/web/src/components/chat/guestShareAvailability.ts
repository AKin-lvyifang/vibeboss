import { VIBEBOSS_HIDDEN_SETTING_ROWS } from "~/vibeboss";
import { canShareWithGuest } from "@t3tools/client-runtime/state/guest-share";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Atom from "effect/reactivity/Atom";

import { environmentPresentations } from "~/state/presentation";
import { serverEnvironment } from "~/state/server";

/**
 * Whether this environment offers "Share with guest": the user may create links there, and its
 * Guest links beta is on (Settings > Labs). The server refuses links while the beta is off.
 * Guests arrive through T3 Connect, so a policy that turns Connect off hides sharing too.
 */
export const canShareWithGuestAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get) => {
    if (VIBEBOSS_HIDDEN_SETTING_ROWS.has("guest-links")) return false;
    const serverConfig = get(environmentPresentations.serverConfigsAtom).get(environmentId);
    return canShareWithGuest(
      get(serverEnvironment.createGuestShare.permissionAtom(environmentId)),
      serverConfig,
    );
  }).pipe(Atom.withLabel(`guest-share:available:${environmentId}`)),
);
