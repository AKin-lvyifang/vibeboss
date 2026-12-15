import { T, useGT } from "gt-react";
import { VIBEBOSS_MOBILE_DOWNLOAD_URL } from "~/vibeboss";

import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "../ui/popover";
import { QRCodeSvg } from "../ui/qr-code";
import { SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

export function MobileAppSettingsRow() {
  const searchableSetting = useSearchableSetting();
  const gt = useGT();
  if (!VIBEBOSS_MOBILE_DOWNLOAD_URL) return null;
  return (
    <SettingsRow
      {...searchableSetting("mobile-app")}
      control={
        <Popover>
          <PopoverTrigger render={<Button size="sm" variant="outline" />}>
            <T>Download</T>
          </PopoverTrigger>
          <PopoverPopup align="end">
            <div className="flex flex-col items-center gap-3">
              <PopoverTitle>{gt`Download VibeBoss for mobile`}</PopoverTitle>
              <div className="rounded-lg bg-white p-1.5">
                <QRCodeSvg
                  value={VIBEBOSS_MOBILE_DOWNLOAD_URL}
                  size={128}
                  level="M"
                  marginSize={1}
                  title={gt`Download link`}
                />
              </div>
              <Button
                size="sm"
                variant="outline"
                render={
                  <a
                    href={VIBEBOSS_MOBILE_DOWNLOAD_URL}
                    target="_blank"
                    rel="noreferrer noopener"
                  />
                }
              >
                <T>Open link</T>
              </Button>
            </div>
          </PopoverPopup>
        </Popover>
      }
    />
  );
}
