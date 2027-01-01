import { HUD_THEME_CSS } from "./hudTheme.ts";

// Only the clipped surface is painted. The window outside it must stay transparent.
const HUD_CSS = `
* { box-sizing: border-box; }
html, body { margin: 0; background: transparent; overflow: hidden; -webkit-user-select: none; user-select: none; cursor: default; }
body { font: 13px/1.5 -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif; color: #fff; -webkit-font-smoothing: antialiased; }
button { font: inherit; color: inherit; border: 0; background: none; padding: 0; }
#hud { --muted: rgb(255 255 255 / 58%); --line: rgb(255 255 255 / 11%); --hover: rgb(255 255 255 / 8%); --warn: #fe9a00; --ok: #2fd69b; --err: #ff6467; --pri: #7aa2ff; position: absolute; top: 0; left: 50%; width: 0; }
.warn { color: var(--warn); } .ok { color: var(--ok); } .err { color: var(--err); } .dim, .agent { color: var(--muted); }

.blob { position: absolute; top: 0; background: #000; overflow: hidden; }
#hud[data-motion="none"] :is(.avatar.nod, .enter, .leave, .icon.spin svg) { animation: none; }
.stage { position: absolute; top: 0; left: 0; width: 0; }
.ear { position: absolute; top: 0; height: var(--bar); max-width: var(--ear-max); display: flex; align-items: center; gap: 6px; padding: 0 12px; font-size: 12px; white-space: nowrap; }
.ear > * { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
.ear > .avatar { flex: none; }
.ear:empty { display: none; }
.ear.end { justify-content: flex-end; }
.ear .icon, .ear .icon svg { width: 14px; height: 14px; }
/* The face sits low in the avatar, so the text drops a little to meet it. */
.ear > :not(.avatar) { position: relative; top: 2px; }
.ear b { font-weight: 500; }
.avatar { position: relative; top: -1px; width: 22px; height: 22px; border-radius: 22%; }
.avatar.circle { border-radius: 50%; }
.avatar.nod { animation: nod 1.8s ease-in-out 3; transform-origin: 50% 90%; }
@keyframes nod { 0%, 60%, 100% { transform: rotate(0); } 70% { transform: rotate(-12deg); } 85% { transform: rotate(10deg); } }

.panel { position: absolute; top: var(--bar); left: calc(var(--panel) / -2); width: var(--panel); padding: 2px 8px 8px; max-height: 560px; overflow-y: auto; transform-origin: 50% 0; }
/* The growing shape reveals the content; the fade only softens the swap between views. */
.enter { animation: arrive 0.22s ease-out both; }
.leave { animation: depart 0.18s ease-in both; pointer-events: none; }
@keyframes arrive { from { opacity: 0; } }
@keyframes depart { to { opacity: 0; } }
.tabs { display: flex; align-items: center; flex-wrap: wrap; gap: 5px; justify-content: space-between; padding: 6px 8px; position: sticky; top: -2px; background: #000; z-index: 1; }
.customize { font-size: 12px; color: var(--pri); padding: 4px 7px; border-radius: var(--corner, 10px); }
.customize:hover, .seg button:not(.on):hover { background: var(--hover); }
button, .row:not(.static) { cursor: pointer; }
button:focus-visible { outline: 2px solid var(--pri); }
.options { flex-wrap: wrap; max-width: calc(100% - 26px); }
.seg { display: inline-flex; flex-wrap: wrap; background: var(--line); border-radius: 14px; padding: 2px; }
.seg button { padding: 2px 14px; border-radius: 12px; color: var(--muted); }
.seg button.on { background: rgb(255 255 255 / 18%); color: #fff; }
.seg .count { margin-left: 5px; color: var(--warn); font-variant-numeric: tabular-nums; }
.empty { padding: 18px 8px; color: var(--muted); text-align: center; }
.group { display: flex; align-items: center; justify-content: space-between; padding: 8px 8px 2px; color: var(--muted); }
.account { display: inline-flex; align-items: center; gap: 8px; color: #fff; font-weight: 500; }
.row { display: flex; align-items: center; gap: 10px; padding: 7px 8px; border-radius: 10px; }
.row:not(.static):hover { background: var(--hover); }
.row.wrap { flex-wrap: wrap; }
.row.child { padding: 3px 8px 3px 34px; }
.grow { flex: 1; min-width: 0; }
.line, .sub { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.title { font-weight: 500; }
.sub, .agent { font-size: 12px; }
.sub { color: var(--muted); }
.spread { display: flex; justify-content: space-between; gap: 12px; }
code { font: 12px ui-monospace, SFMono-Regular, Menlo, monospace; padding: 1px 5px; border-radius: 4px; background: rgb(255 255 255 / 14%); color: #fff; }
.options { display: flex; gap: 6px; margin-left: 26px; }
.options .pill { max-width: 100%; overflow: hidden; text-overflow: ellipsis; display: block; }
.pill { display: inline-flex; align-items: center; height: 26px; padding: 0 10px; border-radius: 13px; background: var(--line); font-size: 12px; font-weight: 500; white-space: nowrap; flex: none; }
.pill:hover { background: rgb(255 255 255 / 20%); }
.pill.primary { background: #fff; color: #000; }
.pill.primary:hover { background: #e4e4e7; }
.bar { height: 3px; border-radius: 2px; background: var(--line); overflow: hidden; margin-top: 5px; }
.bar i { display: block; height: 100%; background: var(--pri); }
.bar i.low { background: var(--warn); }
.memcard { display: flex; justify-content: flex-end; margin: 2px 8px 4px 34px; }
.mem { margin: 0 8px 6px 34px; padding: 8px 10px; border-radius: 10px; background: rgb(255 255 255 / 6%); }
.mem .tx { line-height: 1.55; display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; cursor: pointer; white-space: pre-wrap; }
.mem:not(.done) { cursor: pointer; }
.mem .ft { display: flex; align-items: center; gap: 6px; margin-top: 6px; }
.mem .dst { display: flex; align-items: center; gap: 5px; color: var(--muted); font-size: 12px; min-width: 0; flex: 1; }
.mem .dst span:last-child { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.mem .dst .icon, .mem .dst .icon svg { width: 13px; height: 13px; }
.mem.done { display: flex; align-items: center; gap: 8px; color: var(--muted); font-size: 12px; padding: 6px 10px; }
.mem.done .el { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: rgb(255 255 255 / 80%); }
.mem.done .icon, .mem.done .icon svg { width: 14px; height: 14px; }
.mem .link { color: #fff; white-space: nowrap; }
.mem .link:hover { text-decoration: underline; }
.mem .df { font-size: 12px; line-height: 1.6; white-space: pre-wrap; }
.mem .df .m { color: #ff9a9a; } .mem .df .p { color: #5fe0a8; margin-top: 2px; }
.mem .df mark { background: rgb(255 255 255 / 16%); color: inherit; border-radius: 3px; padding: 0 2px; }
.icon { display: inline-flex; flex: none; width: 16px; height: 16px; }
.icon svg, .icon img { width: 16px; height: 16px; }
.icon.spin svg { animation: spin 1s linear infinite; }
@keyframes spin { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) { .avatar.nod, .enter, .leave, .icon.spin svg { animation: none; } }
`;

export const HUD_HTML = `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">
<title>VibeBoss</title><style>${HUD_CSS}${HUD_THEME_CSS}</style></head><body><div id="hud"></div></body></html>`;
