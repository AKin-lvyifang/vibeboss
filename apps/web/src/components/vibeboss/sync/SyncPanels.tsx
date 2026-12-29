import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useGT, useLocale } from "gt-react";
import {
  ArchiveRestoreIcon,
  ArrowRightIcon,
  CircleAlertIcon,
  BrainIcon,
  FolderIcon,
  HistoryIcon,
  PauseIcon,
  SearchIcon,
  Trash2Icon,
} from "lucide-react";
import { type ReactNode, useState } from "react";

import { formatBytes } from "../../../lib/formatBytes";
import { Button } from "../../ui/button";
import { Checkbox } from "../../ui/checkbox";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../../ui/input-group";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../../ui/select";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../ui/tooltip";
import { VibeBossAside } from "../VibeBossShared";
import { SyncEmpty, SyncMachineIcon, SyncNote } from "./SyncParts";
import {
  chosenSkills,
  deviceLabel,
  joinProblem,
  pairTitles,
  projectIn,
  selectSkills,
  startingDevices,
  type SyncPair,
  type SyncProject,
  type SyncSkill,
  unpairedProjects,
} from "./syncState";
import { issueText, listNames } from "./syncText";
import type { LoadedSync } from "./useSync";

interface PanelProps {
  readonly sync: LoadedSync;
  readonly onClose: () => void;
}

function Footer(props: {
  readonly onClose: () => void;
  readonly disabled?: boolean;
  readonly destructive?: boolean;
  readonly onConfirm: () => void;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  return (
    <div className="flex w-full items-center justify-end gap-2">
      <Button size="sm" variant="ghost" onClick={props.onClose}>
        {gt`Cancel`}
      </Button>
      <Button
        size="sm"
        variant={props.destructive ? "destructive" : "default"}
        disabled={props.disabled}
        onClick={props.onConfirm}
      >
        {props.children}
      </Button>
    </div>
  );
}

function TitleSelect(props: {
  readonly label: string;
  readonly value: string;
  readonly options: ReadonlyArray<string>;
  readonly onChange: (value: string) => void;
}) {
  return (
    <Select
      value={props.value}
      onValueChange={(value) => {
        if (typeof value === "string") props.onChange(value);
      }}
    >
      <SelectTrigger size="sm" className="w-full min-w-0" aria-label={props.label}>
        <SelectValue />
      </SelectTrigger>
      <SelectPopup>
        {props.options.map((title) => (
          <SelectItem key={title} value={title}>
            {title}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}

export function StartPanel({ sync, onClose }: PanelProps) {
  const gt = useGT();
  const locale = useLocale();
  const { state, catalog } = sync;
  const again = state.lastMerge !== null;
  const starting = startingDevices(state);
  const absent = state.devices.flatMap((device) => {
    const problem = joinProblem(device);
    return problem === null ? [] : [{ device, problem }];
  });
  const [titles, setTitles] = useState<Readonly<Record<string, string>>>({});
  const renamed = again
    ? []
    : state.pairs.flatMap((pair) => {
        const options = pairTitles(pair, catalog);
        return pair.enabled && options.length > 1
          ? [{ pair, options, title: titles[pair.pairId] ?? pair.title }]
          : [];
      });
  const start = async () => {
    const started = await sync.setEnabled(
      true,
      renamed.map(({ pair, title }) => ({ pairId: pair.pairId, title })),
    );
    if (started) onClose();
  };
  return (
    <VibeBossAside
      title={again ? gt`Turn sync back on` : gt`Turn on auto sync`}
      onClose={onClose}
      footer={
        <Footer onClose={onClose} disabled={sync.locked} onConfirm={() => void start()}>
          {again ? gt`Turn back on` : gt`Confirm and turn on`}
        </Footer>
      }
    >
      {state.devices.length > 2 && starting.length > 1 ? (
        <p className="text-muted-foreground text-xs leading-relaxed">
          {gt`${{
            names: listNames(
              locale,
              starting.map((device) => device.label),
            ),
          }} will sync both ways.`}
        </p>
      ) : null}
      {absent.length === 0 ? null : (
        <SyncNote
          icon={CircleAlertIcon}
          title={gt`${{
            names: listNames(
              locale,
              absent.map(({ device }) => device.label),
            ),
          }} will not join`}
          warn
        >
          {absent.map(({ device, problem }) => (
            <span key={device.environmentId} className="block">
              {issueText(gt, state, catalog, problem)}
            </span>
          ))}
          {gt`Once that is solved, choose “Connect sync” on its line.`}
        </SyncNote>
      )}
      <SyncNote icon={ArchiveRestoreIcon} title={gt`Back up first, then merge`}>
        {gt`After an automatic backup, files only one environment has are kept. When the same file differs, the newer version is kept.`}
      </SyncNote>
      <SyncNote icon={Trash2Icon} title={gt`Edits and deletions sync in real time`} warn>
        {gt`After the merge, environments stay 1:1 through the tunnel. When any environment deletes a file, the others delete it right away.`}
      </SyncNote>
      <SyncNote icon={HistoryIcon} title={gt`The same file edited at once`}>
        {gt`The last edit is kept. The version it replaced can be recovered in “Sync history”.`}
      </SyncNote>
      <p className="text-muted-foreground text-xs leading-relaxed">
        {gt`Key files, .env files and dependencies are not synced. Keys written in the text of a document still are, so check first.`}
      </p>
      {renamed.length === 0 ? null : (
        <div>
          <h3 className="font-medium text-sm">{gt`Use one project name`}</h3>
          <p className="mt-1 mb-2 text-muted-foreground text-xs leading-relaxed">
            {gt`Only the project name in VibeBoss changes. Folder names on disk stay the same.`}
          </p>
          {renamed.map(({ pair, options, title }) => (
            <div
              key={pair.pairId}
              className="grid grid-cols-[minmax(0,1fr)_1rem_minmax(0,1fr)] items-center gap-2 py-1.5"
            >
              <div className="min-w-0 wrap-anywhere text-xs">
                {options.map((option) => (
                  <p key={option} dir="auto">
                    {option}
                  </p>
                ))}
              </div>
              <ArrowRightIcon aria-hidden className="size-3.5 text-muted-foreground" />
              <TitleSelect
                label={gt`One project name for ${{ name: pair.title }}`}
                value={title}
                options={options}
                onChange={(next) => setTitles({ ...titles, [pair.pairId]: next })}
              />
            </div>
          ))}
        </div>
      )}
    </VibeBossAside>
  );
}

export function StopPanel({ sync, onClose }: PanelProps) {
  const gt = useGT();
  const stop = async () => {
    if (await sync.setEnabled(false)) onClose();
  };
  return (
    <VibeBossAside
      title={gt`Turn off auto sync`}
      onClose={onClose}
      footer={
        <Footer onClose={onClose} disabled={sync.locked} onConfirm={() => void stop()}>
          {gt`Turn off sync`}
        </Footer>
      }
    >
      <SyncNote icon={PauseIcon} title={gt`Every environment keeps its files`}>
        {gt`All environments stop syncing. Full access and delegated tasks are not affected, and the sync history can still be viewed.`}
      </SyncNote>
    </VibeBossAside>
  );
}

export function SkillsPanel({ sync, onClose }: PanelProps) {
  const gt = useGT();
  const { state } = sync;
  const skills = sync.catalog?.skills ?? [];
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<ReadonlySet<string>>(
    () => new Set(chosenSkills(state.selection, skills).map((skill) => skill.skillId)),
  );
  const needle = query.trim().toLowerCase();
  const shown = skills.filter((skill) =>
    `${skill.name}${skill.description}`.toLowerCase().includes(needle),
  );
  const choosable = shown.filter((skill) => !skill.overLimit);
  const shownPicked = choosable.filter((skill) => picked.has(skill.skillId)).length;
  const all = choosable.length > 0 && shownPicked === choosable.length;
  const setAll = (targets: ReadonlyArray<SyncSkill>, on: boolean) => {
    const next = new Set(picked);
    for (const skill of targets) {
      if (on) next.add(skill.skillId);
      else next.delete(skill.skillId);
    }
    setPicked(next);
  };
  const sameName = (skill: SyncSkill) =>
    skills.filter((other) => other.name === skill.name).length > 1;
  const save = async () => {
    if (await sync.setContent(selectSkills(state.selection, skills, picked))) onClose();
  };
  return (
    <VibeBossAside
      title={gt`Choose skills`}
      onClose={onClose}
      footer={
        <Footer
          onClose={onClose}
          disabled={sync.locked || sync.catalog === null}
          onConfirm={() => void save()}
        >
          {gt`Save`}
        </Footer>
      }
    >
      <InputGroup>
        <InputGroupAddon>
          <SearchIcon />
        </InputGroupAddon>
        <InputGroupInput
          aria-label={gt`Search skills`}
          placeholder={gt`Search skills`}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      </InputGroup>
      {shown.length === 0 ? (
        <SyncEmpty icon={SearchIcon} title={gt`No matching skills`} />
      ) : (
        <div className="-mt-2">
          <div className="flex min-h-9 items-center justify-between gap-2">
            <label className="flex min-h-9 cursor-pointer items-center gap-2.5 text-sm">
              <Checkbox
                checked={all}
                indeterminate={!all && shownPicked > 0}
                disabled={choosable.length === 0}
                onCheckedChange={() => setAll(choosable, !all)}
              />
              {gt`Select all`}
            </label>
            <span className="text-muted-foreground text-xs" role="status">
              {gt`${{ count: picked.size }} selected`}
            </span>
          </div>
          {shown.map((skill) => (
            <label
              key={skill.skillId}
              className="flex min-h-11 cursor-pointer items-center gap-2.5 border-border/50 border-t py-2 has-data-disabled:cursor-default"
            >
              <Checkbox
                checked={!skill.overLimit && picked.has(skill.skillId)}
                disabled={skill.overLimit}
                onCheckedChange={(on) => setAll([skill], on)}
              />
              <span className="min-w-0 flex-1">
                <span className="flex min-w-0 items-baseline justify-between gap-3">
                  <span
                    className={
                      skill.overLimit
                        ? "min-w-0 truncate text-muted-foreground text-sm"
                        : "min-w-0 truncate text-sm"
                    }
                  >
                    {skill.name}
                    {sameName(skill) ? (
                      <span className="text-muted-foreground text-xs"> · {skill.agent}</span>
                    ) : null}
                  </span>
                  {skill.overLimit ? null : (
                    <Tooltip>
                      <TooltipTrigger
                        render={
                          <span className="min-w-0 max-w-3/5 shrink-0 truncate text-muted-foreground text-xs" />
                        }
                      >
                        {skill.description}
                      </TooltipTrigger>
                      <TooltipPopup side="left">{skill.description}</TooltipPopup>
                    </Tooltip>
                  )}
                </span>
                {skill.overLimit ? (
                  <span className="block text-warning-foreground text-xs">
                    {gt`${{ size: formatBytes(skill.sizeBytes) }}, over 10 MB, cannot be synced`}
                  </span>
                ) : null}
              </span>
            </label>
          ))}
        </div>
      )}
    </VibeBossAside>
  );
}

function Field(props: {
  readonly label: string;
  readonly environmentId?: EnvironmentId;
  readonly children: ReactNode;
}) {
  return (
    <div>
      <div className="mb-1.5 flex items-center gap-1.5 text-muted-foreground text-xs">
        {props.environmentId === undefined ? null : (
          <SyncMachineIcon environmentId={props.environmentId} />
        )}
        <span className="min-w-0 truncate">{props.label}</span>
      </div>
      {props.children}
    </div>
  );
}

export function PairPanel({ sync, onClose, pair }: PanelProps & { readonly pair: SyncPair }) {
  const gt = useGT();
  const { state, catalog } = sync;
  const options = pairTitles(pair, catalog);
  const [title, setTitle] = useState(pair.title);
  const [projects, setProjects] = useState(pair.projects);
  const enough = projects.length > 1;
  const candidates = catalog === null ? [] : unpairedProjects(state, catalog);
  const save = async () => {
    const saved = await sync.saveProject({
      pairId: pair.pairId,
      title,
      enabled: pair.enabled,
      projects,
    });
    if (saved) onClose();
  };
  return (
    <VibeBossAside
      title={gt`Project pairing`}
      onClose={onClose}
      footer={
        <Footer onClose={onClose} disabled={sync.locked || !enough} onConfirm={() => void save()}>
          {gt`Save`}
        </Footer>
      }
    >
      <Field label={gt`Project name`}>
        {options.length > 1 ? (
          <TitleSelect
            label={gt`Project name`}
            value={title}
            options={options}
            onChange={setTitle}
          />
        ) : (
          <p className="wrap-anywhere text-sm" dir="auto">
            {title}
          </p>
        )}
        <p className="mt-2 text-muted-foreground text-xs leading-relaxed">
          {gt`One project name only affects VibeBoss. Folder names on disk stay the same.`}
        </p>
      </Field>
      <div>
        <h3 className="mb-1 font-medium text-sm">{gt`Environments`}</h3>
        {state.devices.map((device) => {
          const original = pair.projects.find((ref) => ref.environmentId === device.environmentId);
          const current = projects.find((ref) => ref.environmentId === device.environmentId);
          const project = original === undefined ? undefined : projectIn(catalog, original);
          const others = candidates.filter(
            (candidate) => candidate.environmentId === device.environmentId,
          );
          const set = (ref: SyncPair["projects"][number] | undefined) =>
            setProjects([
              ...projects.filter((other) => other.environmentId !== device.environmentId),
              ...(ref === undefined ? [] : [ref]),
            ]);
          if (original === undefined) {
            return (
              <div
                key={device.environmentId}
                className="border-border/50 border-t py-2.5 first-of-type:border-t-0"
              >
                <Field label={device.label} environmentId={device.environmentId}>
                  <ProjectSelect
                    label={gt`Choose a project on ${{ device: device.label }}`}
                    value={current?.projectId ?? null}
                    projects={others}
                    onChange={(next) =>
                      set(
                        next === null
                          ? undefined
                          : { environmentId: next.environmentId, projectId: next.projectId },
                      )
                    }
                  />
                </Field>
              </div>
            );
          }
          return (
            <label
              key={device.environmentId}
              className="flex min-h-12 cursor-pointer items-center gap-2.5 border-border/50 border-t py-2 first-of-type:border-t-0"
            >
              <Checkbox
                checked={current !== undefined}
                onCheckedChange={(on) => set(on ? original : undefined)}
              />
              <SyncMachineIcon environmentId={device.environmentId} />
              <span className="min-w-0 flex-1 text-sm">
                <span className="block truncate">
                  {device.label}
                  {device.environmentId === state.environmentId ? (
                    <span className="text-muted-foreground text-xs">
                      {" "}
                      {gt({ context: "marks the computer this page runs on" })`This device`}
                    </span>
                  ) : null}
                </span>
                <span className="block wrap-anywhere text-muted-foreground text-xs">
                  {project?.displayPath ?? pair.title}
                  {state.enabled && !device.included ? ` · ${gt`Disconnected from sync`}` : null}
                </span>
              </span>
            </label>
          );
        })}
      </div>
      {enough ? null : (
        <p role="alert" className="text-destructive text-xs">
          {gt`Choose at least two environments.`}
        </p>
      )}
      <p className="text-muted-foreground text-xs leading-relaxed">
        {gt`After sync is disconnected, the chosen environments keep their files and this pairing.`}
      </p>
    </VibeBossAside>
  );
}

function ProjectSelect(props: {
  readonly label: string;
  readonly value: string | null;
  readonly projects: ReadonlyArray<SyncProject>;
  readonly onChange: (project: SyncProject | null) => void;
}) {
  const gt = useGT();
  const none = "";
  return (
    <Select
      value={props.value ?? none}
      disabled={props.projects.length === 0}
      onValueChange={(value) =>
        props.onChange(props.projects.find((project) => project.projectId === value) ?? null)
      }
    >
      <SelectTrigger size="sm" className="w-full min-w-0" aria-label={props.label}>
        <SelectValue>
          {(value) => {
            const project = props.projects.find((candidate) => candidate.projectId === value);
            return project === undefined ? (
              <span className="text-muted-foreground">
                {props.projects.length === 0 ? gt`No project to pair` : gt`Choose a project`}
              </span>
            ) : (
              project.title
            );
          }}
        </SelectValue>
      </SelectTrigger>
      <SelectPopup>
        <SelectItem value={none}>{gt`Do not pair`}</SelectItem>
        {props.projects.map((project) => (
          <SelectItem key={project.projectId} value={project.projectId}>
            <span className="block truncate">{project.title}</span>
            <span className="block truncate text-muted-foreground text-xs">
              {project.displayPath}
            </span>
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}

export function NewPairPanel({
  sync,
  onClose,
  source,
}: PanelProps & { readonly source: SyncProject }) {
  const gt = useGT();
  const { state, catalog } = sync;
  const [chosen, setChosen] = useState<ReadonlyArray<SyncProject>>([]);
  const [title, setTitle] = useState(source.title);
  const candidates = catalog === null ? [] : unpairedProjects(state, catalog);
  const others = state.devices.filter((device) => device.environmentId !== source.environmentId);
  const options = [...new Set([source.title, ...chosen.map((project) => project.title)])];
  const save = async () => {
    const saved = await sync.saveProject({
      title: options.includes(title) ? title : source.title,
      enabled: true,
      projects: [source, ...chosen].map(({ environmentId, projectId }) => ({
        environmentId,
        projectId,
      })),
    });
    if (saved) onClose();
  };
  return (
    <VibeBossAside
      title={gt`Pair manually`}
      onClose={onClose}
      footer={
        <Footer
          onClose={onClose}
          disabled={sync.locked || chosen.length === 0}
          onConfirm={() => void save()}
        >
          {state.enabled ? gt`Pair and sync` : gt`Confirm pairing`}
        </Footer>
      }
    >
      <Field label={deviceLabel(state, source.environmentId)} environmentId={source.environmentId}>
        <div className="flex items-start gap-2 text-sm">
          <FolderIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
          <span className="min-w-0 wrap-anywhere">
            <span dir="auto">{source.title}</span>
            <span className="block text-muted-foreground text-xs">{source.displayPath}</span>
          </span>
        </div>
      </Field>
      {others.map((device) => (
        <Field key={device.environmentId} label={device.label} environmentId={device.environmentId}>
          <ProjectSelect
            label={gt`Choose a project on ${{ device: device.label }}`}
            value={
              chosen.find((project) => project.environmentId === device.environmentId)?.projectId ??
              null
            }
            projects={candidates.filter(
              (project) => project.environmentId === device.environmentId,
            )}
            onChange={(project) =>
              setChosen([
                ...chosen.filter((other) => other.environmentId !== device.environmentId),
                ...(project === null ? [] : [project]),
              ])
            }
          />
        </Field>
      ))}
      {options.length > 1 ? (
        <Field label={gt`One project name`}>
          <TitleSelect
            label={gt`One project name`}
            value={options.includes(title) ? title : source.title}
            options={options}
            onChange={setTitle}
          />
          <p className="mt-2 text-muted-foreground text-xs leading-relaxed">
            {gt`Only the project name in VibeBoss changes. Folder names on disk stay the same.`}
          </p>
        </Field>
      ) : null}
      <SyncNote icon={BrainIcon} title={gt`Only project memory is synced`}>
        {state.enabled
          ? gt`Pairing backs up and merges first. After that, edits and deletions sync both ways.`
          : gt`Once auto sync is on, the memory of these projects is backed up and merged first.`}
      </SyncNote>
    </VibeBossAside>
  );
}
