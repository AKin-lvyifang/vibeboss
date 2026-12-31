import type { VibeBossProfile } from "@t3tools/contracts/vibebossMobileAccess";
import { UserRoundIcon } from "lucide-react";
import { useState } from "react";
import waves from "../../assets/community/avatar-waves.svg";
import checks from "../../assets/community/avatar-checks.svg";
import flower from "../../assets/community/avatar-flower.svg";
import rings from "../../assets/community/avatar-rings.svg";
import styles from "./VibeBossAvatar.module.css";

const glyphs = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const patterns = [waves, checks, flower, rings];

function anonymousPattern(alias: string) {
  let hash = 0;
  for (const char of alias) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return patterns[hash % patterns.length];
}

type AvatarProps = {
  size?: 28 | 36 | 48;
  rail?: boolean;
} & (
  | { anonymous: true; alias: string }
  | {
      anonymous?: false;
      nickname?: string | null | undefined;
      avatarUrl?: string | null | undefined;
      color?: VibeBossProfile["color"] | undefined;
    }
);

export function VibeBossAvatar(props: AvatarProps) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const size = props.size ?? 28;
  if (props.anonymous) {
    return (
      <span aria-hidden className={styles.face} data-size={size}>
        <img src={anonymousPattern(props.alias)} draggable={false} alt="" />
      </span>
    );
  }
  const { nickname, avatarUrl, color = 0 } = props;
  const first = glyphs.segment(nickname?.trim() ?? "").containing(0)?.segment;
  const picture = avatarUrl && avatarUrl !== failedUrl;
  return (
    <span
      aria-hidden
      className={styles.face}
      data-size={size}
      data-tone={!picture && (first || props.rail) ? color : undefined}
    >
      {picture ? (
        <img
          src={avatarUrl}
          alt=""
          draggable={false}
          referrerPolicy="no-referrer"
          onError={() => setFailedUrl(avatarUrl)}
        />
      ) : first ? (
        first.replace(/^[a-z]/u, (c) => c.toUpperCase())
      ) : (
        <UserRoundIcon />
      )}
    </span>
  );
}
