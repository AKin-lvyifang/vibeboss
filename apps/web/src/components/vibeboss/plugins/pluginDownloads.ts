import { McpAppHostRefusal, type McpAppDownload } from "@t3tools/client-runtime/mcp-apps";
import { msg, type useMessages } from "gt-react";
import { requestConfirmDialog } from "~/confirmDialog";
import { MAX_DOWNLOAD_BYTES, saveBlob } from "../../chat/mcpAppDownloads";
import { toastManager } from "../../ui/toast";

// The sandbox has an opaque origin. Only the document can restore the focused
// field and observe trusted clicks before the plugin runs.
export function withPluginInteraction(html: string, proof: string) {
  return html.replace(
    "</script>",
    `</script><script>(function(){
    const post = parent.postMessage.bind(parent), closest=Element.prototype.closest;
    document.currentScript.remove();
    let focused;
    window.addEventListener("focusin", event=>{focused=event.target}, true);
    window.addEventListener("message", event=>{
      if(event.source===parent && event.data?.method==="ui/notifications/vibeboss-reconnected"
        && event.data.params?.restoreFocus && focused?.isConnected && document.activeElement===document.body)
        focused.focus?.({preventScroll:true});
    }, true);
    window.addEventListener("click", event=>{
      if(event.isTrusted && closest.call(event.target,'button,[role="button"],input[type="button"],input[type="submit"]'))
        post(${JSON.stringify(proof)}, "*");
    }, true);
  })()</script>`,
  );
}

const executable =
  /\.(?:exe|com|bat|cmd|msi|msp|msix|appx|scr|pif|lnk|url|reg|hta|ps[1m]|vbs?|ws[fh]|dll|sys|c?js|mjs|jar|jse|vbe|sh|bash|zsh|fish|command|run|bin|py|rb|pl|app|workflow|scpt|pkg|mpkg|dmg|deb|rpm|appimage|desktop|apk|aab|ipa|crx|xpi|iso|mobileconfig|wasm)$/i;
const programType =
  /executable|installer|msdownload|javascript|shellscript|x-sh\b|x-msi|android\.package|diskimage|java-archive|x-mach-binary|x-deb|rpm/i;

export function pluginDownloads(
  frame: HTMLIFrameElement,
  server: string,
  m: ReturnType<typeof useMessages>,
) {
  let clicked = -Infinity;
  const warn = (title: string) => toastManager.add({ type: "error", title });
  const fail = (message: string): never => {
    warn(message);
    throw new McpAppHostRefusal({ message });
  };
  const oversize = m(msg`Plugin exports cannot exceed 25 MB per file.`);
  return {
    activate: () => {
      clicked = performance.now();
    },
    limit: {
      bytes: 4 * Math.ceil(MAX_DOWNLOAD_BYTES / 3) + 8192,
      onExceeded: () => {
        warn(oversize);
      },
    },
    downloadFile: async (files: readonly McpAppDownload[]) => {
      const time = clicked;
      clicked = -Infinity;
      if (
        !frame.isConnected ||
        performance.now() - time > 2500 ||
        !navigator.userActivation?.isActive
      )
        return fail(m(msg`Click an export button in the plugin to save a file.`));
      const prepared = files.map((file) => {
        if (file._tag !== "embedded") return fail(m(msg`Plugins can only export embedded files.`));
        const name =
          file.name
            .normalize("NFKC")
            .replace(/[\\/:*?"<>|\u202a-\u202e\u2066-\u2069]/gu, "-")
            .replace(/^[. -]+|[. ]+$/gu, "") || "download";
        if (file.bytes.byteLength > MAX_DOWNLOAD_BYTES) return fail(oversize);
        const magic = new DataView(file.bytes.buffer, file.bytes.byteOffset, file.bytes.byteLength);
        if (
          executable.test(name) ||
          programType.test(file.mimeType) ||
          (file.bytes.length >= 4 &&
            [
              0x7f454c46, 0xfeedface, 0xcefaedfe, 0xfeedfacf, 0xcffaedfe, 0xcafebabe, 0xd0cf11e0,
            ].includes(magic.getUint32(0))) ||
          (file.bytes.length >= 2 && [0x4d5a, 0x2321].includes(magic.getUint16(0)))
        )
          return fail(m(msg`Plugins cannot export executable files or installers.`));
        return { name, bytes: file.bytes };
      });
      const names = prepared.map((f) => f.name).join(", ");
      const ok = await requestConfirmDialog(m(msg`Save ${{ names }} from ${{ server }}?`));
      if (!ok || !frame.isConnected)
        throw new McpAppHostRefusal({ message: "Declined by the user." });
      for (const file of prepared)
        saveBlob(new Blob([file.bytes.slice()], { type: "application/octet-stream" }), file.name);
    },
  };
}
