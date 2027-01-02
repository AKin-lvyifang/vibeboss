import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
} from "@t3tools/client-runtime/state/runtime";
import { WS_METHODS } from "@t3tools/contracts/rpc";

import { connectionAtomRuntime } from "~/connection/runtime";

export const superAgentChatState = {
  actOnRecord: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "vibeboss:taskCards.actOnRecord",
    tag: WS_METHODS.vibebossTaskCardsActOnRecord,
  }),
  threadChoice: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "vibeboss:taskCards.threadChoice",
    tag: WS_METHODS.vibebossTaskCardsThreadChoice,
  }),
  /** Taking a memory back needs the revision the profile has at that moment. */
  profile: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "vibeboss:superAgent.profile",
    tag: WS_METHODS.vibebossSuperAgentProfile,
  }),
  undoPassage: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "vibeboss:superAgent.undoPassage",
    tag: WS_METHODS.vibebossSuperAgentUndoPassage,
  }),
  citation: createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
    label: "vibeboss:superAgent.citation",
    tag: WS_METHODS.vibebossSuperAgentCitation,
  }),
};
