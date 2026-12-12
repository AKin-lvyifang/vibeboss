import { type M, mFallback, msg } from "gt-i18n";

const messages = {
  policy: msg("Updates are turned off on this machine."),
  noFeed: msg("Automatic updates are not available because no update feed is configured."),
  unpackaged: msg("Automatic updates are only available in packaged production builds."),
  environment: msg("Automatic updates are disabled for this app."),
  linux: msg("Automatic updates on Linux require the AppImage or the .deb package."),
};

// Old renderers receive plain English. Menus and new renderers translate at display time.
export const desktopUpdateReason = (key: keyof typeof messages) => mFallback(messages[key]);
const known = new Map(Object.values(messages).map((message) => [mFallback(message), message]));

export function localizeDesktopUpdateReason(detail: string, resolve: M) {
  const message = known.get(detail);
  return message === undefined ? detail : resolve(message);
}
