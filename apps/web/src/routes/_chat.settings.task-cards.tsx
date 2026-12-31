import { createFileRoute } from "@tanstack/react-router";

import { TaskCardSettings } from "../components/vibeboss/superAgent/settings/TaskCardSettings";

export const Route = createFileRoute("/_chat/settings/task-cards")({
  component: TaskCardSettings,
});
