import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import ts from "dedent";
import { expect, onTestFinished, test } from "vitest";

function project(config: string) {
  const root = mkdtempSync(path.join(tmpdir(), "spex-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(path.join(root, "spex.config.ts"), config);
  return root;
}

function spex(cwd: string, ...args: string[]) {
  return spawnSync(process.execPath, [path.resolve("src/cli.ts"), ...args], {
    cwd,
    env: { ...process.env, INIT_CWD: undefined },
    encoding: "utf8",
  });
}

test("finds the nearest config and runs only the selected adapters", () => {
  const root = project(ts`
    export default {
      terms: () => [{ name: "Book", definition: "A work in the catalog." }],
      limits: () => { throw new Error("not selected"); },
    };
  `);
  const nested = path.join(root, "nested");
  mkdirSync(nested);
  const result = spex(nested, "terms");
  expect(result.status, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout)).toEqual({
    terms: [{ name: "Book", definition: "A work in the catalog." }],
  });
});

test.each([
  { args: ["--format", "html"], message: "Unknown format" },
  { args: ["rules"], message: "Unknown section" },
  { args: ["limits"], message: "no limits adapter" },
])("rejects unsupported or unconfigured requests: $args", ({ args, message }) => {
  const result = spex(project("export default {};"), ...args);
  expect(result.status).toBe(1);
  expect(result.stdout).toBe("");
  expect(result.stderr).toContain(message);
});

test("reports invalid adapters with the config path", () => {
  const root = project("export default { terms: 42 };");
  const result = spex(process.cwd(), "--root", root);
  expect(result.status).toBe(1);
  expect(result.stderr).toContain(path.join(root, "spex.config.ts"));
  expect(result.stderr).toContain("an adapter function");
});
