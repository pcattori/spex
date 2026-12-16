import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import ts from "dedent";

import manifest from "../package.json" with { type: "json" };

const tarball = process.argv[2];
assert(tarball, "Usage: node test/smoke.ts <preview.tgz>");
const cwd = mkdtempSync(path.join(tmpdir(), "spex-consumer-"));

function spex(...args: string[]) {
  return execFileSync(path.join(cwd, "node_modules/.bin/spex"), args, {
    cwd,
    encoding: "utf8",
    env: { ...process.env, INIT_CWD: undefined },
  });
}

try {
  writeFileSync(path.join(cwd, "package.json"), JSON.stringify({ private: true, type: "module" }));
  execFileSync("pnpm", ["add", "-D", path.resolve(tarball)], { cwd, stdio: "inherit" });
  writeFileSync(
    path.join(cwd, "domain.ts"),
    ts`
      /** A work in the catalog.
       * @spex term */
      export type Book = { title: string };
    `,
  );
  writeFileSync(
    path.join(cwd, "spex.config.ts"),
    ts`
      import { defineConfig } from "@pcattori/spex";
      import typescript from "@pcattori/spex/typescript";
      import vitest from "@pcattori/spex/vitest";

      export default defineConfig({
        plugins: [typescript({ include: ["domain.ts"] }), vitest({ include: ["*.test.ts"] })],
      });
    `,
  );
  const terms = [{ name: "Book", definition: "A work in the catalog." }];
  assert.deepEqual(Object.keys(JSON.parse(spex("files", "-s", "terms"))), ["domain.ts"]);
  assert.deepEqual(JSON.parse(spex("--section", "terms")), { terms });

  execFileSync("pnpm", ["add", "-D", `vitest@${manifest.devDependencies.vitest}`], {
    cwd,
    stdio: "inherit",
  });
  writeFileSync(
    path.join(cwd, "library.test.ts"),
    ts`
      import { describe, test } from "vitest";

      test("internal", () => {});
      /** @spex capability */
      describe("Borrow a book", () => {
        describe("a loan lasts two weeks", () => {
          test("starts at checkout", () => { throw new Error("test bodies must not run"); });
          test.todo("can be renewed");
        });
      });
      /** @spex policy */
      test("all loans require a card", () => {});
      /**
       * @spex outOfScope
       * @spexKey print-only
       * @spexUntil Digital lending launches.
       */
      test.todo("only printed books are available");
    `,
  );
  assert.deepEqual(JSON.parse(spex()), {
    terms,
    policies: [{ name: "all loans require a card", examples: [] }],
    capabilities: [
      {
        name: "Borrow a book",
        rules: [
          {
            name: "a loan lasts two weeks",
            examples: [{ name: "starts at checkout" }, { name: "can be renewed", todo: true }],
          },
        ],
      },
    ],
    outOfScope: [
      {
        name: "only printed books are available",
        key: "print-only",
        examples: [],
        todo: true,
        until: "Digital lending launches.",
      },
    ],
  });
  assert.equal(
    spex("-s", "terms", "--format", "md").trim(),
    "# Glossary\n\n**Book**: A work in the catalog.",
  );
  assert.equal(spex("check"), "");
  writeFileSync(path.join(cwd, "baseline.json"), spex());
  const tests = path.join(cwd, "library.test.ts");
  writeFileSync(
    tests,
    readFileSync(tests, "utf8").replace("test bodies must not run", "changed test body"),
  );
  assert.deepEqual(JSON.parse(spex("diff", "baseline.json")), []);
  writeFileSync(
    path.join(cwd, "domain.ts"),
    ts`
      /** A published work in the catalog.
       * @spex term */
      export type Book = { title: string };
    `,
  );
  assert.deepEqual(JSON.parse(spex("diff", "baseline.json", "-s", "terms")), [
    {
      kind: "modified",
      path: ["terms", "Book"],
      before: { definition: "A work in the catalog." },
      after: { definition: "A published work in the catalog." },
    },
  ]);
} finally {
  rmSync(cwd, { recursive: true, force: true });
}
