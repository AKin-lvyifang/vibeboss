import { T, useGT } from "gt-react";

import type { GoogleAccess } from "../../vibebossGoogleTextGenerator";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Toggle, ToggleGroup } from "../ui/toggle-group";

/** Google's choices in the text generator wizard; they make up its base URL. */
export function VibeBossGoogleTextGeneratorFields({
  access,
  onChange,
}: {
  readonly access: GoogleAccess;
  readonly onChange: (change: Partial<GoogleAccess>) => void;
}) {
  const gt = useGT();
  return (
    <div className="grid gap-4">
      <div className="grid gap-1.5">
        <span className="text-sm font-medium">
          <T>API</T>
        </span>
        <ToggleGroup
          value={[access.api]}
          onValueChange={(value) => {
            const api = value[0];
            if (api === "gemini" || api === "agentPlatform") onChange({ api });
          }}
          aria-label={gt`Google API`}
        >
          <Toggle value="gemini">Gemini API</Toggle>
          <Toggle value="agentPlatform">Agent Platform</Toggle>
        </ToggleGroup>
      </div>
      {access.api === "agentPlatform" ? (
        <div className="grid grid-cols-[minmax(0,1fr)_10rem] gap-2">
          <div className="grid gap-1.5">
            <Label htmlFor="text-generator-google-project">
              <T>Project ID (optional)</T>
            </Label>
            <Input
              id="text-generator-google-project"
              placeholder={gt`Leave empty for an express key`}
              value={access.project}
              onChange={(event) => onChange({ project: event.target.value })}
              spellCheck={false}
            />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="text-generator-google-region">
              <T>Region</T>
            </Label>
            <Input
              id="text-generator-google-region"
              placeholder="global"
              value={access.region}
              onChange={(event) => onChange({ region: event.target.value })}
              disabled={access.project.trim() === ""}
              spellCheck={false}
            />
          </div>
        </div>
      ) : null}
    </div>
  );
}
