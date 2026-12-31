import type { VibeBossProfile } from "@t3tools/contracts/vibebossMobileAccess";
import { useGT } from "gt-react";
import { Checkbox } from "../../ui/checkbox";
import { Input } from "../../ui/input";
import { VibeBossAvatar } from "../VibeBossAvatar";
import css from "./Community.module.css";

export function ReviewIdentity({
  profile,
  anonymous,
  alias,
  nickname,
  disabled,
  onAnonymous,
  onNickname,
}: {
  profile: VibeBossProfile | undefined;
  anonymous: boolean;
  alias: string | undefined;
  nickname: string;
  disabled: boolean;
  onAnonymous: (checked: boolean) => void;
  onNickname: (name: string) => void;
}) {
  const gt = useGT();
  const name = profile?.nickname || nickname.trim();
  // Only the server can assign the random alias, and switching identities assigns a new one.
  const mask = alias ?? gt`Anonymous user`;
  return (
    <div className={css.signature}>
      <div className={css.person} aria-live="polite">
        {anonymous ? (
          <VibeBossAvatar anonymous alias={alias ?? ""} size={36} />
        ) : (
          <VibeBossAvatar
            size={36}
            {...profile}
            nickname={name}
            avatarUrl={name ? profile?.avatarUrl : null}
          />
        )}
        {anonymous || profile?.nickname ? (
          <b dir="auto">{anonymous ? mask : name}</b>
        ) : (
          <label>
            {gt`Nickname`}
            <Input
              className="min-w-0"
              value={nickname}
              autoComplete="off"
              placeholder={gt`Enter a nickname`}
              disabled={disabled}
              onChange={(e) => onNickname(e.currentTarget.value)}
            />
          </label>
        )}
      </div>
      <label className={css.choice}>
        <Checkbox checked={anonymous} disabled={disabled} onCheckedChange={onAnonymous} />
        {gt`Post anonymously`}
      </label>
    </div>
  );
}
