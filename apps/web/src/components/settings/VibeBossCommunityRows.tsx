import { ArrowUpRightIcon, CheckIcon, CopyIcon } from "lucide-react";
import { T } from "gt-react";
import type { ReactNode } from "react";

import akinAvatar from "../../assets/community/akin-avatar.webp";
import bilibiliIcon from "../../assets/community/bilibili.svg";
import obsidianIcon from "../../assets/community/obsidian.svg";
import qqIcon from "../../assets/community/qq.svg";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { cn } from "../../lib/utils";
import { SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

const QQ_GROUP_NUMBER = "1057016490";
const BILIBILI_URL = "https://space.bilibili.com/7494594";
const AUTHOR_URL = "https://echoink.cn/about";
const ECHOINK_URL = "https://echoink.cn/";

const ROW_CLASS = "relative hover:bg-accent/50";
// Stretches the link or button over its row, so a click anywhere in the row works.
const TITLE_CLASS =
  "flex cursor-pointer items-center gap-2.5 pr-8 text-left outline-none after:absolute after:inset-0 after:rounded-xl focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-ring";
// Not the row's `control`: a narrow row wraps that under the title.
const ACTION_CLASS =
  "pointer-events-none absolute inset-y-0 right-3 flex items-center gap-1.5 text-xs text-muted-foreground sm:right-4";
const ACTION_ICON_CLASS = "size-4 text-muted-foreground";

function CommunityIcon({ src, className }: { src: string; className?: string }) {
  return <img alt="" className={cn("size-5 shrink-0", className)} src={src} />;
}

function CommunityLinkRow({
  icon,
  href,
  children,
}: {
  icon: ReactNode;
  href: string;
  children: ReactNode;
}) {
  return (
    <SettingsRow
      className={ROW_CLASS}
      title={
        <>
          <a className={TITLE_CLASS} href={href} target="_blank" rel="noreferrer noopener">
            {icon}
            {children}
          </a>
          <span className={ACTION_CLASS}>
            <ArrowUpRightIcon className={ACTION_ICON_CLASS} />
          </span>
        </>
      }
    />
  );
}

export function VibeBossCommunityRows() {
  const setting = useSearchableSetting();
  const qqGroup = setting("qq-group");
  const { copyToClipboard, isCopied } = useCopyToClipboard({ timeout: 1500 });

  return (
    <>
      <SettingsRow
        id={qqGroup.id}
        className={ROW_CLASS}
        title={
          <>
            <button
              type="button"
              className={TITLE_CLASS}
              onClick={() => copyToClipboard(QQ_GROUP_NUMBER, undefined)}
            >
              <CommunityIcon src={qqIcon} />
              <span>
                {qqGroup.title}{" "}
                <span className="font-normal text-muted-foreground">{QQ_GROUP_NUMBER}</span>
              </span>
            </button>
            <span role="status" className={ACTION_CLASS}>
              <span className="sr-only @min-[32rem]/settings-row:not-sr-only">
                {isCopied ? <T>Copied</T> : <T>Copy number</T>}
              </span>
              {isCopied ? (
                <CheckIcon className={ACTION_ICON_CLASS} />
              ) : (
                <CopyIcon className={ACTION_ICON_CLASS} />
              )}
            </span>
          </>
        }
      />
      <CommunityLinkRow href={BILIBILI_URL} icon={<CommunityIcon src={bilibiliIcon} />}>
        <T>Akin on Bilibili</T>
      </CommunityLinkRow>
      <CommunityLinkRow
        href={AUTHOR_URL}
        icon={<CommunityIcon src={akinAvatar} className="rounded-full" />}
      >
        <T>Akin's homepage</T>
      </CommunityLinkRow>
      <CommunityLinkRow href={ECHOINK_URL} icon={<CommunityIcon src={obsidianIcon} />}>
        <T>EchoInk, an Obsidian plugin</T>
      </CommunityLinkRow>
    </>
  );
}
