import { createVibeBossEnvironmentAtoms } from "@t3tools/client-runtime/state/vibeboss";

import { connectionAtomRuntime } from "../connection/runtime";

export const vibeBossEnvironment = createVibeBossEnvironmentAtoms(connectionAtomRuntime);

export type {
  VibeBossTodayState,
  VibeBossTodayModel,
  VibeBossTodayModels,
  VibeBossTodaySetModelInput,
  VibeBossTodayModelFallback,
  VibeBossTodayGroupSummary,
  VibeBossTodayGroupReading,
  VibeBossTodayGroupRow,
} from "@t3tools/contracts";
