import { createFileRoute } from "@tanstack/react-router";
import { VibeBossNetworkSettingsPanel } from "../components/settings/VibeBossNetworkSettings";

export const Route = createFileRoute("/_chat/settings/network")({
  component: VibeBossNetworkSettingsPanel,
});
