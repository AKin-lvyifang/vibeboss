import type { CommunityReply } from "@t3tools/contracts/vibebossCommunity";
import { useGT } from "gt-react";

export function useCommunityError() {
  const gt = useGT();
  return (reply: Extract<CommunityReply, { type: "error" }>, offline?: string) => {
    if (reply.reason === "invalid" && reply.code) {
      return {
        NICKNAME_INVALID: gt`Use 1–20 characters without line breaks or control characters.`,
        NICKNAME_REQUIRED: gt`Enter a nickname or post anonymously.`,
        AVATAR_INVALID: gt`Could not open this image. Choose another image.`,
        BODY_TOO_LARGE: gt`Image too large. Choose an image of 5 MB or less.`,
      }[reply.code];
    }
    return {
      offline: offline ?? gt`Unable to connect to the community right now.`,
      login: gt`Sign in to VibeBoss and try again.`,
      conflict: gt`The content changed. Reopen it before submitting.`,
      invalid: gt`Check your input and try again.`,
      forbidden: gt`This connection does not have permission to perform this action.`,
      not_found: gt`This content is no longer available.`,
      rate_limit: gt`Too many requests. Try again later.`,
    }[reply.reason];
  };
}
