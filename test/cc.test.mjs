import test from "node:test";
import assert from "node:assert/strict";
import { lastWords } from "../dist/cc.js";

test("a runtime crash is told by its reason and its report, not by the page it prints", () => {
  const page = [
    "Bun v1.4.4 (a1b2c3d4) Linux x64",
    'Features: Bun.stderr(4) fetch(2842) spawn(19812) standalone_executable',
    'Builtins: "bun:main" "node:assert" "node:fs"',
    "Elapsed: 18419932ms | User: 1074794ms | Sys: 215517ms",
    "",
    "panic: Segmentation fault at address 0x45E8EA00240",
    "oh no: Bun has crashed. This indicates a bug in Bun, not your code.",
    "",
    " https://bun.report/1.4.4/la1424a542mwggkgBugooCys/osD+0o6rDipy7rD",
  ].join("\n");
  assert.equal(lastWords(page), "panic: Segmentation fault at address 0x45E8EA00240\nIts report: https://bun.report/1.4.4/la1424a542mwggkgBugooCys/osD+0o6rDipy7rD");
  assert.equal(lastWords("panic(main thread): Illegal instruction at address 0x1\n"), "panic(main thread): Illegal instruction at address 0x1");
  assert.equal(lastWords("  error: unknown option '--nope'\n"), "error: unknown option '--nope'");
  assert.equal(lastWords(`${"x".repeat(3000)}end`).length, 1200);
});
