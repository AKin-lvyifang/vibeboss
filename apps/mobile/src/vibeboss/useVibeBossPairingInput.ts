import type { PasteEventPayload } from "expo-paste-input";
import { useState } from "react";

import { buildPairingUrl, parsePairingUrl } from "../features/connection/pairing";

interface PairingFields {
  readonly host: string;
  readonly code: string;
  readonly pastedLink?: string;
}

function completedAddress({ host, code }: PairingFields) {
  const parsed = parsePairingUrl(host);
  return parsed.code ? parsed : { host, code };
}

export function useVibeBossPairingInput(
  initialUrl: string,
  preferredHost: string | null | undefined,
  onEdit: () => void,
) {
  const [fields, setFields] = useState<PairingFields>(() => {
    const { host, code } = parsePairingUrl(initialUrl);
    return { host: preferredHost ?? host, code };
  });

  function finishEditing({ nativeEvent }: { nativeEvent: { text: string } }) {
    setFields(({ code }) => completedAddress({ host: nativeEvent.text, code }));
  }

  return {
    setFields,
    address: {
      value: fields.host,
      onChangeText(host: string) {
        setFields(({ code, pastedLink }) =>
          pastedLink === host.trim() ? completedAddress({ host, code }) : { host, code },
        );
        onEdit();
      },
      onEndEditing: finishEditing,
      onSubmitEditing: finishEditing,
    },
    code: {
      value: fields.code,
      onChangeText(code: string) {
        const pairing = parsePairingUrl(code);
        setFields(({ host }) => (pairing.code ? pairing : { host, code }));
        onEdit();
      },
    },
    onPaste(payload: PasteEventPayload) {
      if (payload.type !== "text") return;
      // Native paste and text changes can arrive in either order. Only split
      // when the whole field matches the pasted link, never a typed prefix.
      const pastedLink = payload.value.trim();
      setFields((current) =>
        current.host.trim() === pastedLink ? completedAddress(current) : { ...current, pastedLink },
      );
    },
    submissionUrl() {
      // The Connect button can be tapped without blurring the address field.
      const next = completedAddress(fields);
      setFields(next);
      return buildPairingUrl(next.host, next.code);
    },
  };
}
