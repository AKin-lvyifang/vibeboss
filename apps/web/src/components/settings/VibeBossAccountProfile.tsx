import type { DesktopCommunityCommand } from "@t3tools/contracts/vibebossCommunity";
import type { VibeBossProfile } from "@t3tools/contracts/vibebossMobileAccess";
import { useGT } from "gt-react";
import { CameraIcon, CircleAlertIcon, ImageUpIcon, RotateCcwIcon } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";
import { encodeCanvasOnThisThread } from "../../lib/imageCanvas";
import { readFileAsDataUrl } from "../../lib/imageCompression";
import { loadAppIconSource, type AppIconSource } from "../../vibebossAppIcon";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { VibeBossAvatar } from "../vibeboss/VibeBossAvatar";
import { useCommunityError } from "../vibeboss/useCommunityError";
import { VibeBossAvatarCrop } from "./VibeBossAvatarCrop";
import css from "./VibeBossAccountProfile.module.css";

type Change = Extract<DesktopCommunityCommand, { type: "profile" }>;
const formats = ["image/png", "image/jpeg", "image/webp"];

async function saveProfile(change: Change | HTMLCanvasElement) {
  const submit = window.desktopBridge?.community;
  if (!submit) return;
  if (!(change instanceof HTMLCanvasElement)) return submit(change);
  const blob = await encodeCanvasOnThisThread(change, "srgb", 1, "image/png");
  if (blob)
    return submit({
      type: "profile",
      action: "avatar",
      png: new Uint8Array(await blob.arrayBuffer()),
    });
}

export function VibeBossAccountProfile({
  profile,
  email,
  status,
  busy,
  children,
}: {
  profile: VibeBossProfile | undefined;
  email: string | undefined;
  status: string;
  busy: boolean;
  children: ReactNode;
}) {
  const gt = useGT();
  const message = useCommunityError();
  const fileInput = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState<string | null>(null);
  const [source, setSource] = useState<AppIconSource>();
  const [working, setWorking] = useState(false);
  const [error, setError] = useState("");
  const disabled = busy || working;
  const choose = () => fileInput.current?.click();
  const select = async (file: File) => {
    if (!formats.includes(file.type)) {
      setError(gt`Unsupported image format. Choose a JPG, PNG or WebP image.`);
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      setError(message({ type: "error", reason: "invalid", code: "BODY_TOO_LARGE" }));
      return;
    }
    setWorking(true);
    try {
      const image = await loadAppIconSource(await readFileAsDataUrl(file));
      setError("");
      setSource(image);
    } catch {
      setError(message({ type: "error", reason: "invalid", code: "AVATAR_INVALID" }));
    }
    setWorking(false);
  };
  const save = async (change: Change | HTMLCanvasElement) => {
    if (disabled) return;
    const failure =
      change instanceof HTMLCanvasElement
        ? gt`Could not upload your avatar. Try again.`
        : change.action === "nickname"
          ? gt`Could not save your nickname. Try again.`
          : gt`Could not restore the default avatar. Try again.`;
    setWorking(true);
    setError("");
    const reply = await saveProfile(change).catch(() => null);
    setWorking(false);
    if (reply?.type !== "profile") {
      setError(reply?.type === "error" ? message(reply, failure) : failure);
      return;
    }
    if (change instanceof HTMLCanvasElement) setSource(undefined);
    else if (change.action === "nickname") setDraft(null);
  };
  const photo = (
    <button
      aria-label={gt`Change avatar`}
      className={css.avatar}
      type="button"
      disabled={disabled}
      onClick={profile?.avatarUrl ? undefined : choose}
    >
      <VibeBossAvatar size={48} {...profile} nickname={draft ?? profile?.nickname} />
      <span>
        <CameraIcon className="size-3.5" />
      </span>
    </button>
  );
  const meta = (
    <div role="status" className={css.meta}>
      {email ? <span>{email}</span> : null}
      <span>{status}</span>
    </div>
  );
  const cancel = () => {
    setDraft(null);
    setError("");
  };
  return (
    <div className="@container">
      <div className={css.profile}>
        <div className={css.photo}>
          <input
            hidden
            type="file"
            ref={fileInput}
            accept={formats.join(",")}
            onChange={(e) => {
              const file = e.currentTarget.files?.[0];
              e.currentTarget.value = "";
              if (file) void select(file);
            }}
          />
          {profile?.avatarUrl ? (
            <Menu>
              <MenuTrigger render={photo} />
              <MenuPopup align="start">
                <MenuItem onClick={choose}>
                  <ImageUpIcon />
                  {gt`Choose a local image`}
                </MenuItem>
                <MenuItem onClick={() => void save({ type: "profile", action: "reset" })}>
                  <RotateCcwIcon />
                  {gt`Restore default avatar`}
                </MenuItem>
              </MenuPopup>
            </Menu>
          ) : (
            photo
          )}
        </div>
        {draft !== null ? (
          <form
            className={css.edit}
            onSubmit={(e) => {
              e.preventDefault();
              if (!draft.trim()) {
                setError(gt`Enter a nickname.`);
                return;
              }
              void save({ type: "profile", action: "nickname", nickname: draft.trim() });
            }}
          >
            <label>
              {gt`Nickname`}
              <Input
                autoComplete="off"
                autoFocus
                className="min-w-0"
                placeholder={gt`Enter a nickname`}
                value={draft}
                disabled={disabled}
                onFocus={(e) => e.currentTarget.select()}
                onKeyDown={(e) => {
                  if (e.key === "Escape" && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    cancel();
                  }
                }}
                onChange={(e) => {
                  setDraft(e.currentTarget.value);
                  setError("");
                }}
              />
            </label>
            <div className={css.actions}>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={disabled}
                onClick={cancel}
              >{gt`Cancel`}</Button>
              <Button size="sm" type="submit" disabled={disabled}>{gt`Save`}</Button>
            </div>
            {meta}
          </form>
        ) : (
          <>
            <div className="grid min-w-0 gap-1 wrap-anywhere">
              <h3 dir="auto" className="text-sm font-medium">
                {profile?.nickname || gt`No nickname set`}
              </h3>
              {meta}
            </div>
            <Button
              size="sm"
              variant="outline"
              disabled={disabled}
              onClick={() => {
                setDraft(profile?.nickname ?? "");
                setError("");
              }}
            >
              {profile?.nickname ? gt`Edit nickname` : gt`Set nickname`}
            </Button>
          </>
        )}
        {error && !source ? (
          <p role="alert" className="col-span-full mt-2 flex gap-1.5 text-sm text-destructive">
            <CircleAlertIcon className="mt-0.5 size-4 shrink-0" />
            {error}
          </p>
        ) : null}
        {children}
      </div>
      {source ? (
        <VibeBossAvatarCrop
          key={source.url}
          source={source}
          disabled={disabled}
          error={error}
          choose={choose}
          close={() => {
            setSource(undefined);
            setError("");
          }}
          save={(canvas) => void save(canvas)}
        />
      ) : null}
    </div>
  );
}
