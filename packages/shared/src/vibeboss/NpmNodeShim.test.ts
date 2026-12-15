import { describe, expect, it } from "vite-plus/test";

import { npmNodeShimScript } from "./NpmNodeShim.ts";

const shim = (run: string) =>
  [
    "@ECHO off",
    "GOTO start",
    ":find_dp0",
    "SET dp0=%~dp0",
    "EXIT /b",
    ":start",
    "SETLOCAL",
    "CALL :find_dp0",
    "",
    'IF EXIST "%dp0%\\node.exe" (',
    '  SET "_prog=%dp0%\\node.exe"',
    ") ELSE (",
    '  SET "_prog=node"',
    "  SET PATHEXT=%PATHEXT:;.JS;=;%",
    ")",
    "",
    run,
    "",
  ].join("\r\n");

describe("npmNodeShimScript", () => {
  it("reads the script only from npm's exact Node shim", () => {
    expect(
      npmNodeShimScript(
        shim(
          'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\@deepseek-ai\\dsh\\lib\\bin.js" %*',
        ),
      ),
    ).toBe("node_modules/@deepseek-ai/dsh/lib/bin.js");
    expect(
      npmNodeShimScript(
        shim(
          'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\..\\evil.js" %*',
        ),
      ),
    ).toBeUndefined();
    for (const escape of ["../evil.js", "node_modules/../../evil.js", "a\\..\\..\\evil.js"]) {
      expect(
        npmNodeShimScript(
          shim(
            `endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\${escape}" %*`,
          ),
        ),
      ).toBeUndefined();
    }
    expect(npmNodeShimScript(shim("calc.exe & del *"))).toBeUndefined();
    expect(npmNodeShimScript("@ECHO off\r\nnode bin.js %*\r\n")).toBeUndefined();
  });
});
