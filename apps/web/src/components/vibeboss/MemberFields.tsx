import { isReasoningSelect } from "@t3tools/client-runtime/model-traits";
import type { ServerProvider, ServerProviderModel } from "@t3tools/contracts/server";
import { memberSpeedChoice, memberSpeedChoices } from "@t3tools/contracts/vibeboss";
import { resolveSelectableModel } from "@t3tools/shared/model";
import { useGT } from "gt-react";
import { PencilIcon } from "lucide-react";
import { useState } from "react";

import { FastBolt } from "../chat/EffortGlyph";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import {
  Menu,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuTrigger,
} from "../ui/menu";
import {
  Select,
  SelectButton,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../ui/select";

// Base UI treats an empty string as a real value; this one means "let the agent pick".
const DEFAULT = "__default";

/** The model a member points at: stored as a slug, but older configs hold display names. */
export function memberModel(
  provider: ServerProvider | undefined,
  value: string,
): ServerProviderModel | undefined {
  if (provider === undefined) return undefined;
  const slug = resolveSelectableModel(provider.driver, value, provider.models);
  return provider.models.find((model) => model.slug === slug);
}

/** The model's own effort levels, the same ones the chat's traits picker shows. */
export function effortLevels(model: ServerProviderModel | undefined) {
  return model?.capabilities?.optionDescriptors?.find(isReasoningSelect)?.options ?? [];
}

function SimpleSelect(props: {
  label: string;
  value: string;
  display: string;
  options: ReadonlyArray<{ id: string; label: string }>;
  disabled?: boolean;
  onChange: (value: string) => void;
}) {
  const gt = useGT();
  return (
    <Select
      value={props.value === "" ? DEFAULT : props.value}
      disabled={props.disabled ?? false}
      onValueChange={(next) => {
        if (typeof next === "string") props.onChange(next === DEFAULT ? "" : next);
      }}
    >
      <SelectTrigger size="sm" aria-label={props.label} className="w-full min-w-0">
        <SelectValue>{() => <span className="truncate">{props.display}</span>}</SelectValue>
      </SelectTrigger>
      <SelectPopup>
        <SelectItem value={DEFAULT}>
          <span className="text-muted-foreground">{gt`Default`}</span>
        </SelectItem>
        {props.options.map((option) => (
          <SelectItem key={option.id} value={option.id}>
            {option.label}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}

export function ModelSelect(props: {
  /** The member it belongs to, for its accessible name. */
  name?: string;
  provider: ServerProvider | undefined;
  value: string;
  disabled?: boolean;
  onChange: (slug: string) => void;
}) {
  const gt = useGT();
  const model = memberModel(props.provider, props.value);
  const options = (props.provider?.models ?? [])
    .filter((item) => !item.isLegacy || item.slug === model?.slug)
    .map((item) => ({ id: item.slug, label: item.name }));
  return (
    <SimpleSelect
      label={props.name === undefined ? gt`Model` : gt`${{ name: props.name }} model`}
      value={model?.slug ?? ""}
      display={model?.name ?? (props.value === "" ? gt`Default` : props.value)}
      options={options}
      disabled={props.disabled ?? false}
      onChange={props.onChange}
    />
  );
}

export function EffortSelect(props: {
  model: ServerProviderModel | undefined;
  value: string;
  onChange: (effort: string) => void;
}) {
  const gt = useGT();
  // Our "Default" already means the agent's own default level; don't list it twice.
  const levels = effortLevels(props.model).filter(
    (option) => option.id.toLowerCase() !== "default",
  );
  const typed = props.value.toLowerCase();
  const level = levels.find(
    (option) => option.id.toLowerCase() === typed || option.label.toLowerCase() === typed,
  );
  return (
    <SimpleSelect
      label={gt({ context: "reasoning effort level of a model" })`Effort`}
      value={level?.id ?? ""}
      display={level?.label ?? (props.value === "" ? gt`Default` : props.value)}
      options={levels}
      disabled={levels.length === 0}
      onChange={props.onChange}
    />
  );
}

/** Effort and speed in one menu, like the chat's picker: levels on top, standard or fast below. */
export function MemberLevelSelect(props: {
  /** The member it belongs to, for its accessible name. */
  name?: string;
  model: ServerProviderModel | undefined;
  effort: string;
  speed: string | undefined;
  onChange: (next: { effort: string; speed: string | undefined }) => void;
}) {
  const gt = useGT();
  const levels = effortLevels(props.model).filter(
    (option) => option.id.toLowerCase() !== "default",
  );
  const typed = props.effort.toLowerCase();
  const level = levels.find(
    (option) => option.id.toLowerCase() === typed || option.label.toLowerCase() === typed,
  );
  const descriptors = props.model?.capabilities?.optionDescriptors;
  const speeds = memberSpeedChoices(descriptors);
  const speed = memberSpeedChoice(descriptors, props.speed);
  const speedLabel = (label: string) =>
    label === "Fast" ? gt({ context: "response speed" })`Fast` : label;
  const effortValue = level?.id ?? DEFAULT;
  const levelLabel = level?.label ?? (props.effort === "" ? gt`Default` : props.effort);

  return (
    <Menu>
      <MenuTrigger
        disabled={levels.length === 0 && speeds.length === 0}
        render={
          <SelectButton
            size="sm"
            aria-label={
              props.name === undefined
                ? gt({ context: "reasoning effort level of a model" })`Effort`
                : gt({
                    context: "reasoning effort level of a model",
                  })`${{ name: props.name }} effort`
            }
            className="w-full min-w-0"
          />
        }
      >
        <span className="flex min-w-0 items-center gap-1">
          <span className="truncate">{levelLabel}</span>
          {speed === undefined ? null : <FastBolt ultra={speed.label === "Ultrafast"} />}
        </span>
      </MenuTrigger>
      <MenuPopup align="start">
        {levels.length > 0 ? (
          <MenuRadioGroup
            value={effortValue}
            onValueChange={(next: string) =>
              props.onChange({ effort: next === DEFAULT ? "" : next, speed: speed?.id })
            }
          >
            <MenuRadioItem value={DEFAULT} closeOnClick>
              <span className="text-muted-foreground">{gt`Default`}</span>
            </MenuRadioItem>
            {levels.map((option) => (
              <MenuRadioItem key={option.id} value={option.id} closeOnClick>
                {option.label}
              </MenuRadioItem>
            ))}
          </MenuRadioGroup>
        ) : null}
        {levels.length > 0 && speeds.length > 0 ? <MenuSeparator /> : null}
        {speeds.length > 0 ? (
          <MenuRadioGroup
            value={speed?.id ?? DEFAULT}
            onValueChange={(next: string) =>
              props.onChange({
                effort: level?.id ?? props.effort,
                speed: next === DEFAULT ? undefined : next,
              })
            }
          >
            <MenuRadioItem value={DEFAULT} closeOnClick>
              {gt({ context: "response speed" })`Standard`}
            </MenuRadioItem>
            {speeds.map((choice) => (
              <MenuRadioItem key={choice.id} value={choice.id} closeOnClick>
                <span className="flex items-center gap-1.5">
                  <FastBolt ultra={choice.label === "Ultrafast"} />
                  {speedLabel(choice.label)}
                </span>
              </MenuRadioItem>
            ))}
          </MenuRadioGroup>
        ) : null}
      </MenuPopup>
    </Menu>
  );
}

/** Reads as plain text; the pencil turns it into a field. */
export function NoteField(props: { value: string; onChange: (note: string) => void }) {
  const gt = useGT();
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(props.value);

  if (editing) {
    const commit = () => {
      setEditing(false);
      if (text !== props.value) props.onChange(text);
    };
    return (
      <Input
        size="sm"
        autoFocus
        aria-label={gt({ context: "team member remark" })`Note`}
        value={text}
        onChange={(event) => setText(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === "Enter") commit();
          if (event.key === "Escape") {
            setText(props.value);
            setEditing(false);
          }
        }}
      />
    );
  }

  return (
    <div className="group/note flex min-w-0 items-center gap-1">
      <span className="min-w-0 flex-1 truncate text-muted-foreground">{props.value}</span>
      <Button
        size="icon-xs"
        variant="ghost-muted"
        aria-label={gt`Edit note`}
        onClick={() => {
          setText(props.value);
          setEditing(true);
        }}
      >
        <PencilIcon />
      </Button>
    </div>
  );
}
