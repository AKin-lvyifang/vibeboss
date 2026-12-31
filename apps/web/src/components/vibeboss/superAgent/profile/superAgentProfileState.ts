import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
} from "@t3tools/client-runtime/state/runtime";
import { WS_METHODS } from "@t3tools/contracts/rpc";

import { connectionAtomRuntime } from "~/connection/runtime";

export const superAgentProfileState = {
  profile: createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
    label: "vibeboss:superAgent.profile",
    tag: WS_METHODS.vibebossSuperAgentProfile,
    staleTimeMs: 0,
  }),
  // Commands rather than queries: reading the history needs the personal memory's permission.
  history: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "vibeboss:superAgent.profileHistory",
    tag: WS_METHODS.vibebossSuperAgentProfileHistory,
  }),
  configure: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "vibeboss:superAgent.configure",
    tag: WS_METHODS.vibebossSuperAgentConfigure,
  }),
  savePassage: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "vibeboss:superAgent.savePassage",
    tag: WS_METHODS.vibebossSuperAgentSavePassage,
  }),
  undoPassage: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "vibeboss:superAgent.undoPassage",
    tag: WS_METHODS.vibebossSuperAgentUndoPassage,
  }),
};
