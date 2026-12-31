// The menu bar is its own sandboxed document. Keep decoration on the clipped shape,
// never on the 560 × 640 transparent window or its click-through area.
export const HUD_THEME_CSS = `
#hud:not([data-style="classic"]) {
  --ink: var(--hud-text, #eff4fc);
  --paper: var(--hud-canvas, #1d2735);
  --card: var(--hud-surface, #263449);
  --pri: var(--hud-accent, #9bc5ff);
  --on-pri: var(--hud-accentForeground, #132e52);
  --muted: color-mix(in srgb, var(--ink) 76%, var(--paper));
  --line: color-mix(in srgb, var(--ink) 18%, var(--paper));
  --hover: color-mix(in srgb, var(--pri) 10%, var(--paper));
  --edge: color-mix(in srgb, var(--ink) 82%, var(--paper));
  --warn: #ffbd5b;
  --err: #ff9999;
  --ok: #54deb3;
  --corner: 9px;
  --selected: color-mix(in srgb, var(--pri) 18%, var(--paper));
  --rule: 1px solid var(--line);
  color: var(--ink);
  color-scheme: dark;
}
#hud:not([data-style="classic"])[data-mode="light"] {
  --warn: #914400;
  --err: #af2525;
  --ok: #087454;
  color-scheme: light;
}
#hud:not([data-style="classic"]) .blob {
  background: var(--texture, none) var(--paper);
  box-shadow: var(--frame, inset 0 0 0 1px var(--line));
}
#hud:not([data-style="classic"]) .panel {
  scrollbar-width: thin;
  scrollbar-color: color-mix(in srgb, var(--ink) 28%, transparent) transparent;
  padding-bottom: 12px;
}
#hud:not([data-style="classic"]) .tabs {
  border-bottom: var(--rule);
  margin: 0 7px 4px;
  padding: 5px 0 8px;
  background: var(--paper);
}
#hud:not([data-style="classic"]) .seg {
  border-radius: var(--corner);
  background: transparent;
  padding: 0;
  gap: 5px;
}
#hud:not([data-style="classic"]) .seg button {
  min-height: 27px;
  border-radius: var(--corner);
  padding: 2px 11px;
}
#hud:not([data-style="classic"]) .seg button.on {
  background: var(--selected);
  color: var(--ink);
  font-weight: 600;
  box-shadow: var(--selected-edge, none);
}
#hud:not([data-style="classic"]) .group {
  font-size: 12px;
  font-weight: 600;
  color: var(--pri);
}
#hud:not([data-style="classic"]) :is(.account, .mem.done .el, code) { color: var(--ink); }
#hud:not([data-style="classic"]) code { background: var(--hover); }
#hud:not([data-style="classic"]) .row { border-radius: var(--corner); }
#hud:not([data-style="classic"]) .mem {
  background: var(--card);
  border-radius: var(--corner);
  border: 1px solid var(--line);
}
#hud:not([data-style="classic"]) .mem:not(.done) {
  position: relative;
  margin-top: 3px;
  margin-bottom: 8px;
  padding: 10px 12px;
  box-shadow: var(--card-shadow, none);
}
#hud:not([data-style="classic"]) .mem.done { padding-block: 5px; }
#hud:not([data-style="classic"]) .mem .link { color: var(--pri); }
#hud:not([data-style="classic"]) .mem .df .m { color: var(--err); }
#hud:not([data-style="classic"]) .mem .df .p { color: var(--ok); }
#hud:not([data-style="classic"]) .mem .df mark { background: var(--selected); }
#hud:not([data-style="classic"]) .pill {
  border-radius: var(--corner);
  background: var(--hover);
  color: var(--ink);
  box-shadow: inset 0 0 0 1px var(--line);
}
#hud:not([data-style="classic"]) .pill.primary {
  background: var(--pri);
  color: var(--on-pri);
  box-shadow: var(--button-shadow, none);
}
#hud:not([data-style="classic"]) .pill:hover { filter: brightness(0.92); }
#hud:not([data-style="classic"]) .pill:active { transform: translateY(1px); }
#hud:not([data-style="classic"]) .bar { height: 4px; border-radius: var(--corner); }
#hud:not([data-style="classic"]) .icon.spin svg { animation: none; color: var(--pri); }

#hud[data-style="sketchbook"] {
  --marker: color-mix(in srgb, #f8c243 36%, transparent);
  --texture: radial-gradient(circle, color-mix(in srgb, var(--pri) 16%, transparent) 0.85px, transparent 1px) center / 15px 15px;
  --frame: inset 0 0 0 1.6px var(--edge), inset -2px -3px var(--edge);
  --corner: 9px 5px 11px 6px / 5px 9px 6px 10px;
  --rule: 1px dashed var(--edge);
  --selected: linear-gradient(177deg, transparent 16%, var(--marker) 18% 83%, transparent 85%);
  --selected-edge: inset 0 0 0 1.2px var(--edge);
  --card-shadow: 2px 2px var(--edge);
  --button-shadow: 1px 1.5px var(--edge);
}
#hud[data-style="sketchbook"][data-mode="light"] { --marker: #ffdf87d9; }
#hud[data-style="sketchbook"] .ear b {
  background: linear-gradient(177deg, transparent 51%, var(--marker) 52% 89%, transparent 91%);
  font-weight: 600;
}
#hud[data-style="sketchbook"] .group {
  font: 600 14px/1.35 "Kaiti SC", "STKaiti", KaiTi, "Bradley Hand", -apple-system, sans-serif;
}
#hud[data-style="sketchbook"] .mem:not(.done) { border: 1.4px solid var(--edge); }
#hud[data-style="sketchbook"] .mem:not(.done)::before {
  content: ""; position: absolute; top: -4px; left: 18px; width: 43px; height: 8px;
  background: repeating-linear-gradient(52deg,#fff3 0 2px,transparent 2px 5px), #f6be44aa;
  transform: rotate(-4deg); pointer-events: none;
}
#hud[data-style="sketchbook"] .title { font-weight: 600; }
#hud[data-style="sketchbook"] .bar i {
  background: repeating-linear-gradient(-50deg, transparent 0 5px, #ffffff50 5px 6px), var(--pri);
}
#hud[data-style="sketchbook"] .bar i.low { background-color: var(--warn); }

#hud[data-style="mecha"] {
  --rail: color-mix(in srgb, var(--pri) 72%, var(--ink));
  --texture: repeating-linear-gradient(116deg, #ff8537 0 4px, transparent 4px 7px) right 14px bottom 2px / 52px 4px no-repeat,
             linear-gradient(115deg, var(--hover) 0 7%, transparent 7% 90%, var(--hover) 90%);
  --frame: inset 0 -2px var(--pri), inset 0 0 0 1px var(--rail);
  --corner: 2px 8px;
  --rule: 1px solid var(--rail);
  --selected-edge: inset 3px 0 var(--pri), inset 0 0 0 1px var(--rail);
  --card-shadow: inset 3px 0 var(--pri), 0 2px var(--line);
}
#hud[data-style="mecha"] .ear b { font-weight: 650; }
#hud[data-style="mecha"] .mem:not(.done) { border-color: var(--rail); }
#hud[data-style="mecha"] .bar i { background-image: repeating-linear-gradient(90deg, transparent 0 11px, var(--paper) 11px 13px); }

#hud[data-style="salvage"] {
  --hazard: repeating-linear-gradient(-52deg, #2c2721 0 5px, #efaa25 5px 10px);
  --texture: var(--hazard) left bottom / 100% 4px no-repeat,
             linear-gradient(135deg, #c4502026, transparent 21% 79%, #c4502020);
  --frame: inset 0 0 0 1.5px var(--edge);
  --rule: 3px double var(--edge);
  --corner: 3px;
  --selected-edge: inset 0 0 0 1px var(--pri);
  --card-shadow: 2px 2px var(--line);
}
#hud[data-style="salvage"] .mem:not(.done) {
  background: var(--hazard) left / 5px 100% no-repeat, linear-gradient(120deg, #df78251c, transparent 40%), var(--card);
  border-color: var(--edge);
}
#hud[data-style="salvage"] .bar i { background-image: var(--hazard); }
`;
