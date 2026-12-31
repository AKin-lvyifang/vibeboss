import { isSuperAgent } from "@t3tools/contracts/vibebossSuperAgent";
import { SUPER_AGENT_DISPATCH_REFUSAL } from "./SuperAgentText.ts";

const dispatch = new Set([
  "delegate_task",
  "t3_thread_launch",
  "create_threads",
  "t3_thread_send",
  "t3_thread_send_attachments",
  "run_scheduled_task_now",
  "schedule_task",
]);
export function mayRestrict(name: string) {
  return dispatch.has(name) || name === "t3_workflow" || name.startsWith("vibeboss_rules_");
}
export function denial(threadId: string | undefined, name: string, params?: unknown) {
  if (!threadId || !isSuperAgent({ threadId })) return;
  if (dispatch.has(name)) return SUPER_AGENT_DISPATCH_REFUSAL;
  if (
    name === "t3_workflow" &&
    params &&
    typeof params === "object" &&
    "action" in params &&
    (params.action === "start" || params.action === "resume")
  )
    return SUPER_AGENT_DISPATCH_REFUSAL;
  if (name.startsWith("vibeboss_rules_")) return "Super Agent 不读写主控规则。";
}
