import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";

import { VibeBossKnowledgeControl } from "~/components/chat/VibeBossKnowledgeControl";

import { SuperAgentDriverIcon, SuperAgentModelSelects } from "../settings/SuperAgentModelSelects";
import { type SuperAgentConfig, useSuperAgentConfig } from "../settings/useSuperAgentConfig";
import css from "./superAgentChat.module.css";

export function SuperAgentComposerModelView({ config }: { readonly config: SuperAgentConfig }) {
  return (
    <div className={css.model}>
      <SuperAgentDriverIcon config={config} />
      <SuperAgentModelSelects
        config={config}
        field="model"
        className={`${css.modelPick} ${css.modelName}`}
      />
      <SuperAgentModelSelects config={config} field="effort" className={css.modelPick!} />
    </div>
  );
}

/** The Super Agent's own model, the one its settings show, and its knowledge beside send. */
export function SuperAgentComposerControls(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}) {
  return (
    <div className={css.controls}>
      <SuperAgentComposerModelView config={useSuperAgentConfig()} />
      <VibeBossKnowledgeControl {...props} projectId={null} size="sm" hidden={false} iconOnly />
    </div>
  );
}
