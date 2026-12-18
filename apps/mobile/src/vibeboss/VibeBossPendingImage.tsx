import { useGT } from "gt-react-native";
import type { ComponentProps } from "react";

import { useFilePreviewGallery } from "../components/ui/FilePreviewGallery";
import type { ThreadImageRenderers } from "../features/threads/ThreadFeed";
import { composerImageGallery } from "../lib/composerImageGallery";
import { isFileBackedComposerAttachment } from "../lib/composerImages";
import { useLocalAttachmentPreview } from "../lib/localAttachmentPreview";
import type { QueuedThreadMessage } from "../state/thread-outbox-model";

type PendingImageProps = Omit<
  ComponentProps<ThreadImageRenderers["UploadedImage"]>,
  "attachmentId" | "name" | "mimeType"
> & {
  readonly attachment: QueuedThreadMessage["attachments"][number];
};

export function VibeBossPendingImage({
  LocalImage,
  UploadedImage,
  attachment,
  ...props
}: ThreadImageRenderers & PendingImageProps) {
  const gt = useGT();
  const withGallery = useFilePreviewGallery();
  const fileBacked = isFileBackedComposerAttachment(attachment);
  const preview = useLocalAttachmentPreview(fileBacked ? attachment : null);

  // Delivery assigns a new ID to the same bytes. Don't fetch the temporary
  // upload while the local preview is loading or available.
  if (attachment.uploadedAttachmentId && preview.error) {
    return (
      <UploadedImage
        {...props}
        attachmentId={attachment.uploadedAttachmentId}
        name={attachment.name}
        mimeType={attachment.mimeType}
      />
    );
  }
  const uri =
    props.handoff?.uri ??
    (fileBacked ? preview.uri : (attachment.dataUrl ?? attachment.previewUri));
  return (
    <LocalImage
      key={attachment.id}
      source={uri == null ? undefined : { uri }}
      className={props.className}
      maxWidth={props.maxWidth}
      height={props.height}
      accessibilityLabel={gt`Open ${{ name: attachment.name }}`}
      handoff={props.handoff}
      onLoad={(size) => {
        if (uri) props.onImageLoad?.({ uri, aspectRatio: size.width / size.height });
      }}
      onPress={() => {
        const source = composerImageGallery([attachment], props.environmentId)[0];
        if (source) props.onPressPreview(withGallery(source));
      }}
    />
  );
}
