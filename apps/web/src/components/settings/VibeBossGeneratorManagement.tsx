import type { ProviderDriverKind } from "@t3tools/contracts";
import { T, useGT, Var } from "gt-react";
import { CircleHelpIcon, MoreVertical, PlusIcon } from "lucide-react";
import type { ReactNode } from "react";

import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { Switch } from "../ui/switch";
import { SettingsRow } from "./settingsLayout";

export function VibeBossGeneratorAddButton({ onClick }: { readonly onClick: () => void }) {
  return (
    <Button size="xs" variant="outline" onClick={onClick}>
      <PlusIcon className="size-3" aria-hidden />
      <T>Add generator</T>
    </Button>
  );
}

/** The "?" beside a generator section title: what it is for, and how it differs from agent providers. */
export function VibeBossGeneratorHelp(props: {
  readonly label: string;
  readonly children: ReactNode;
}) {
  return (
    <Popover>
      <PopoverTrigger
        openOnHover
        delay={150}
        render={<Button size="icon-xs" variant="ghost-muted" aria-label={props.label} />}
      >
        <CircleHelpIcon />
      </PopoverTrigger>
      <PopoverPopup align="start" width="sm" padding="compact">
        <div className="space-y-1.5 text-xs text-muted-foreground">{props.children}</div>
      </PopoverPopup>
    </Popover>
  );
}

export function VibeBossTextGeneratorHelp() {
  const gt = useGT();
  return (
    <VibeBossGeneratorHelp label={gt`What text generators are for`}>
      <p>
        <T>
          A model API that VibeBoss calls directly to write short text: thread titles, commit
          messages, and organizing memory.
        </T>
      </p>
      <p>
        <T>
          Unlike agent providers above, it only answers once. It does not read your project or
          change files, so a cheap API key is enough.
        </T>
      </p>
    </VibeBossGeneratorHelp>
  );
}

export function VibeBossImageGeneratorHelp() {
  const gt = useGT();
  return (
    <VibeBossGeneratorHelp label={gt`What image generators are for`}>
      <p>
        <T>A model API that agents call when they need a picture, such as a cover or an icon.</T>
      </p>
      <p>
        <T>
          Unlike agent providers above, it does not work on tasks. It only turns a description into
          an image.
        </T>
      </p>
    </VibeBossGeneratorHelp>
  );
}

/** Shown where a feature needs a text generator and none is set up yet. */
export function VibeBossNoTextGenerator(props: { readonly onOpenSettings: () => void }) {
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
      <span>
        <T>No text generator is set up yet. Add one in Settings.</T>
      </span>
      <Button size="xs" variant="outline" onClick={props.onOpenSettings}>
        <T>Go to Settings</T>
      </Button>
    </div>
  );
}

export function VibeBossGeneratorRow(props: {
  readonly name: string;
  readonly driverKind: ProviderDriverKind;
  readonly badge?: ReactNode;
  readonly description: ReactNode;
  readonly readOnly: boolean;
  readonly enabled: boolean;
  readonly leadingControl?: ReactNode;
  readonly beforeEdit?: ReactNode;
  readonly afterEdit?: ReactNode;
  readonly separateRemove?: boolean;
  readonly onEdit: () => void;
  readonly onRemove: () => void;
  readonly onEnabledChange: (enabled: boolean) => void;
}) {
  const gt = useGT();
  const { name } = props;
  return (
    <SettingsRow
      title={
        <span className="inline-flex items-center gap-2.5">
          <ProviderInstanceIcon
            driverKind={props.driverKind}
            displayName={name}
            badgeContent="none"
          />
          {name}
          {props.badge}
        </span>
      }
      description={<span className="block ps-7.5">{props.description}</span>}
      control={
        props.readOnly ? null : (
          <div className="flex items-center gap-2">
            {props.leadingControl}
            <Menu>
              <MenuTrigger
                render={
                  <Button
                    size="icon-sm"
                    variant="ghost-muted"
                    aria-label={gt`More actions for ${{ name }}`}
                  />
                }
              >
                <MoreVertical />
              </MenuTrigger>
              <MenuPopup align="end">
                {props.beforeEdit}
                <MenuItem onClick={props.onEdit}>
                  <T>Edit</T>
                </MenuItem>
                {props.afterEdit}
                {props.separateRemove ? <MenuSeparator /> : null}
                <MenuItem variant="destructive" onClick={props.onRemove}>
                  <T>Remove</T>
                </MenuItem>
              </MenuPopup>
            </Menu>
            <Switch
              checked={props.enabled}
              onCheckedChange={props.onEnabledChange}
              aria-label={gt`Enable ${{ name }}`}
            />
          </div>
        )
      }
    />
  );
}

export function VibeBossGeneratorRemoval(props: {
  readonly name: string | null;
  readonly children: ReactNode;
  readonly onClose: () => void;
  readonly onRemove: () => void;
}) {
  return (
    <AlertDialog
      open={props.name !== null}
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      <AlertDialogPopup>
        <AlertDialogHeader>
          <AlertDialogTitle>
            <T>
              Remove <Var>{props.name ?? ""}</Var>?
            </T>
          </AlertDialogTitle>
          <AlertDialogDescription>{props.children}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogClose render={<Button variant="outline" />}>
            <T>Cancel</T>
          </AlertDialogClose>
          <Button variant="destructive" onClick={props.onRemove}>
            <T>Remove</T>
          </Button>
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}
