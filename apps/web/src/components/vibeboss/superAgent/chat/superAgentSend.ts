import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { create } from "zustand";

/**
 * A message that waits for a computer to run the Super Agent. It outlives the conversation it was
 * written in, since another computer has a thread of its own.
 */
export const useSuperAgentSendStore = create<{
  readonly finding: boolean;
  readonly sendsFrom: EnvironmentId | null;
}>(() => ({ finding: false, sendsFrom: null }));
