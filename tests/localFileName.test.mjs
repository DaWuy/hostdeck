import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";

const { outputText } = ts.transpileModule(readFileSync(new URL("../src/lib/localFileName.ts", import.meta.url), "utf8"), {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
});
const { toLocalFileName } = await import(`data:text/javascript;base64,${Buffer.from(outputText).toString("base64")}`);

test("a remote name cannot leave the chosen local folder", () => {
  for (const name of ["..\\..\\Startup\\x.bat", "../x", "C:\\x", "a:b", "..", ".", "", "a\nb"]) {
    assert.doesNotMatch(toLocalFileName(name), /[\\/:\n]|^\.*$/, JSON.stringify(name));
  }
  assert.equal(toLocalFileName("CON.txt"), "_CON.txt");
});

test("ordinary names are kept", () => {
  for (const name of [".env", "báo cáo (1).tar.gz", "nginx.conf"]) assert.equal(toLocalFileName(name), name);
});
