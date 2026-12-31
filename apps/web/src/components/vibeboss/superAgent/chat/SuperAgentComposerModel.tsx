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

/** The Super Agent's own model, the one its settings show, beside the send button. */
export function SuperAgentComposerModel() {
  return <SuperAgentComposerModelView config={useSuperAgentConfig()} />;
}
