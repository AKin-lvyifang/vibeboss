// npm's cmd-shim output for a `#!/usr/bin/env node` bin. Local ACP commands launch without a
// shell, so such a `.cmd` can only start by running Node on the script directly.
const NODE_SHIM_LINES = [
  "@ECHO off",
  "GOTO start",
  ":find_dp0",
  "SET dp0=%~dp0",
  "EXIT /b",
  ":start",
  "SETLOCAL",
  "CALL :find_dp0",
  'IF EXIST "%dp0%\\node.exe" (',
  '  SET "_prog=%dp0%\\node.exe"',
  ") ELSE (",
  '  SET "_prog=node"',
  "  SET PATHEXT=%PATHEXT:;.JS;=;%",
  ")",
];
const NODE_SHIM_RUN =
  /^endLocal & goto #_undefined_# 2>NUL \|\| title %COMSPEC% & "%_prog%" {2}"%dp0%\\([^"%]+\.[cm]?js)" %\*$/;

/**
 * The script an npm `.cmd` shim runs with Node, as `/`-joined segments below the shim's folder.
 * Undefined unless every segment stays inside that folder.
 */
export function npmNodeShimScript(text: string): string | undefined {
  const lines = text.split(/\r?\n/).filter((line) => line.length > 0);
  if (lines.length !== NODE_SHIM_LINES.length + 1) return undefined;
  if (NODE_SHIM_LINES.some((expected, index) => lines[index] !== expected)) return undefined;
  const script = NODE_SHIM_RUN.exec(lines.at(-1)!)?.[1];
  const segments = script?.split(/[\\/]/);
  return segments?.every((segment) => /^(?!\.{1,2}$)[^:]+$/u.test(segment))
    ? segments.join("/")
    : undefined;
}
