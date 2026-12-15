import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import dedent from "dedent";
import { expect, onTestFinished, test } from "vitest";

const ts = dedent;
const diff = dedent;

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
  const result = spex(nested, "--section", "terms");
  expect(result.status, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout)).toEqual({
    terms: [{ name: "Book", definition: "A work in the catalog." }],
  });
});

test("repeated section flags select each adapter once in section order", () => {
  const root = project(ts`
    let calls = 0;
    export default {
      terms: () => [{ name: "Book", definition: "A work." }],
      capabilities: () => { throw new Error("not selected"); },
      limits: () => [{ name: "Limit " + ++calls, examples: [] }],
    };
  `);
  const result = spex(root, "-s", "limits", "--section", "terms", "--section", "limits");
  expect(result.status, result.stderr).toBe(0);
  const spec = JSON.parse(result.stdout);
  expect(Object.keys(spec)).toEqual(["terms", "limits"]);
  expect(spec.limits).toEqual([{ name: "Limit 1", examples: [] }]);
});

test("files lists the selected sections' sources once without running adapters", () => {
  const root = project(ts`
    import { terms } from "${pathToFileURL(path.resolve("src/typescript.ts")).href}";
    import * as vitest from "${pathToFileURL(path.resolve("src/vitest.ts")).href}";
    export default {
      terms: terms("src/domain.ts"),
      capabilities: vitest.capabilities("./books.test.ts"),
      limits: vitest.limits("books.test.ts"),
    };
  `);
  const result = spex(process.cwd(), "files", "--root", root);
  expect(result.status, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout)).toEqual(["books.test.ts", "src/domain.ts"]);
  for (const section of ["capabilities", "limits"]) {
    expect(JSON.parse(spex(root, "files", "-s", section).stdout)).toEqual(["books.test.ts"]);
  }
});

test("files combines overlapping declarations and skips adapters without files", () => {
  const root = project(ts`
    import path from "node:path";
    function read() { throw new Error("must not collect"); }
    export default {
      terms: Object.assign(() => read(), { files: ["terms.ts", "shared.ts"] }),
      capabilities: Object.assign(() => read(), {
        files: [path.join(import.meta.dirname, "shared.ts"), "behavior.ts"],
      }),
      limits: read,
    };
  `);
  const nested = path.join(root, "nested");
  mkdirSync(nested);
  const result = spex(nested, "files", "-s", "capabilities", "--section", "terms");
  expect(result.status, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout)).toEqual(["behavior.ts", "shared.ts", "terms.ts"]);
  expect(JSON.parse(spex(root, "files", "-s", "limits").stdout)).toEqual([]);
});

test("files rejects malformed declarations only in selected sections", () => {
  const root = project(ts`
    export default {
      terms: Object.assign(() => [], { files: ["domain.ts", 42] }),
      limits: Object.assign(() => [], { files: ["limits.ts"] }),
    };
  `);
  expect(JSON.parse(spex(root, "files", "-s", "limits").stdout)).toEqual(["limits.ts"]);
  const result = spex(root, "files");
  expect(result.status).toBe(1);
  expect(result.stdout).toBe("");
  expect(result.stderr).toContain("terms.files");
});

test("files lists Markdown sources without reading them", () => {
  const root = project(ts`
    import * as md from "${pathToFileURL(path.resolve("src/markdown.ts")).href}";
    export default {
      terms: md.terms("glossary.md"),
      capabilities: md.capabilities("behavior.md"),
      limits: md.limits("limits.md"),
    };
  `);
  const result = spex(root, "files", "--format", "md");
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout.trimEnd()).toBe("- `behavior.md`\n- `glossary.md`\n- `limits.md`");
});

test.each([
  { args: ["--format", "html"], message: "Unknown format" },
  { args: ["--section", "rules"], message: "Unknown section" },
  { args: ["-s", "terms,limits"], message: "Unknown section" },
  { args: ["-s", "limits"], message: "no limits adapter" },
  { args: ["terms"], message: "--section" },
  { args: ["check", "terms"], message: "--section" },
  { args: ["files", "terms"], message: "--section" },
  { args: ["files", "-s", "limits"], message: "no limits adapter" },
  { args: ["diff", "base.json", "terms"], message: "--section" },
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
  expect(
    result.stderr.startsWith(`${path.relative(process.cwd(), path.join(root, "spex.config.ts"))}:`),
  ).toBe(true);
  expect(result.stderr).toContain("an adapter function");
});

test("diagnostics use the invocation directory, not the config directory", () => {
  const root = project(ts`
    import { terms } from "${pathToFileURL(path.resolve("src/typescript.ts")).href}";
    export default { terms: terms("domain.ts"), limits: () => [{ name: "", examples: [] }] };
  `);
  const nested = path.join(root, "nested");
  mkdirSync(nested);
  writeFileSync(path.join(root, "domain.ts"), "export type Book = string;");
  const result = spex(nested, "check");
  expect(result.stderr).toContain(`${path.join("..", "domain.ts")}:1:1:`);
  expect(result.stderr).toContain(`${path.join("..", "spex.config.ts")}:`);
  const missing = spex(nested, "diff", "missing.json");
  expect(missing.stderr).toMatch(/^missing.json:/);
  expect(missing.stderr).not.toContain(nested);
});

test("adapter file errors don't repeat absolute paths in their messages", () => {
  const root = project(ts`
    import { terms } from "${pathToFileURL(path.resolve("src/typescript.ts")).href}";
    export default { terms: terms("domain.ts") };
  `);
  const missing = spex(root, "check");
  expect(missing.stderr).toContain("domain.ts");
  expect(missing.stderr).not.toContain(root);
  writeFileSync(path.join(root, "domain.ts"), "export type Book = ;");
  const invalid = spex(root, "check");
  expect(invalid.stderr).toContain("domain.ts");
  expect(invalid.stderr).not.toContain(root);
});

test("check combines adapter and model diagnostics without printing a partial spec", () => {
  const root = project(ts`
    import { terms } from "${pathToFileURL(path.resolve("src/typescript.ts")).href}";
    export default {
      terms: terms("domain.ts"),
      capabilities: () => [{ name: "Borrow", rules: [] }],
      limits: (root, context) => {
        context.report({ code: "custom/problem", message: "Invalid limit" });
        return [];
      },
    };
  `);
  writeFileSync(
    path.join(root, "domain.ts"),
    ts`
      export type Book = string;
      export function helper() {}
      /** A library. */
      export const Library = {};
      /** Another library. */
      export type Library = typeof Library;
      export const First = {}, Second = {};
    `,
  );
  const result = spex(root, "check");
  expect(result.status).toBe(1);
  expect(result.stdout).toBe("");
  expect(result.stderr).toContain("domain.ts:1:1");
  expect(result.stderr).toContain("spex/missing-definition");
  expect(result.stderr).toContain("domain.ts:2:1");
  expect(result.stderr).toContain("typescript/unsupported-export");
  expect(result.stderr).toContain("typescript/ambiguous-documentation");
  expect(result.stderr).toContain("typescript/multiple-declarations");
  expect(result.stderr).toContain("spex/empty-capability");
  expect(result.stderr).toContain("custom/problem");
});

test("adapter failures don't hide diagnostics from other sections", () => {
  const root = project(ts`
    import * as markdown from "${pathToFileURL(path.resolve("src/markdown.ts")).href}";
    export default {
      terms: markdown.terms("glossary.md"),
      capabilities: markdown.capabilities("behavior.md"),
      limits: async () => { throw new Error("Cannot read limits"); },
    };
  `);
  writeFileSync(path.join(root, "glossary.md"), "# Glossary\n\n**Book**:");
  writeFileSync(
    path.join(root, "behavior.md"),
    "## Borrow\n\n- **A loan expires.**\n\n- **A loan expires.**",
  );
  const result = spex(root, "check");
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("Cannot read limits");
  expect(result.stderr).toMatch(/glossary.md:3:1.*spex\/missing-definition/);
  expect(result.stderr).toMatch(/behavior.md:5:1.*spex\/duplicate-name/);
});

test("check points each schema issue at the nearest located item", () => {
  const root = project(ts`
    export default {
      capabilities(root, context) {
        const rule = { name: "A card is required", examples: [{ name: 42 }, {}] };
        context.locate(rule, { file: "books.ts", line: 3, column: 1 });
        context.locate(rule.examples[0], { file: "books.ts", line: 4, column: 3 });
        return [{ name: "Borrow", rules: [rule] }];
      },
    };
  `);
  const result = spex(root, "check");
  expect(result.status).toBe(1);
  expect(result.stdout).toBe("");
  const errors = result.stderr.trim().split("\n");
  expect(errors).toHaveLength(2);
  expect(errors[0]).toContain("books.ts:4:3");
  expect(errors[1]).toContain("books.ts:3:1");
  for (const [index, error] of errors.entries()) {
    expect(error).toContain(`capabilities[0].rules[0].examples[${index}].name`);
    expect(error).toContain("[spex/invalid-spec]");
  }
});

test("diff reports each invalid baseline field separately with its path", () => {
  const root = project("export default { terms: () => [] };");
  writeFileSync(
    path.join(root, "base.json"),
    '{"terms":[{"name":"Book"},{"name":42,"definition":false}]}',
  );
  const result = spex(root, "diff", "base.json");
  expect(result.status).toBe(1);
  expect(result.stdout).toBe("");
  const errors = result.stderr.trim().split("\n");
  expect(errors).toHaveLength(3);
  for (const field of ["terms[0].definition", "terms[1].name", "terms[1].definition"]) {
    expect(
      errors.some(
        (line) =>
          line.startsWith("base.json:") &&
          line.includes(field) &&
          line.includes("[spex/invalid-spec]"),
      ),
    ).toBe(true);
  }
});

test("check validates selected sections and scopes duplicates to siblings", () => {
  const root = project(ts`
    const rule = { name: "Available", key: "availability", examples: [{ name: "Today" }] };
    export default {
      capabilities: () => ["Buy", "Borrow"].map(name => ({ name, rules: [rule] })),
      limits: () => [{ name: " ", examples: [{ name: "x" }, { name: "x" }] }],
    };
  `);
  expect(spex(root, "check", "-s", "capabilities")).toMatchObject({
    status: 0,
    stdout: "",
    stderr: "",
  });
  const result = spex(root, "check");
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("spex/empty-name");
  expect(result.stderr).toContain("spex/duplicate-name");
});

test("check reports unknown Spex tags on terms without policing other tags", () => {
  const root = project(ts`
    import { terms } from "${pathToFileURL(path.resolve("src/typescript.ts")).href}";
    export default { terms: terms("domain.ts") };
  `);
  writeFileSync(
    path.join(root, "domain.ts"),
    ts`
      /**
       * A book.
       * @spexNmae Novel
       * @see Author
       */
      export type Book = string;
    `,
  );
  const result = spex(root, "check");
  expect(result.status).toBe(1);
  expect(result.stderr).toMatch(/domain.ts:6:1.*@spexNmae.*spex\/unknown-tag/);
  expect(result.stderr).not.toContain("@see");
});

test("check reports skipped, misplaced, and duplicate Vitest tasks at their declarations", () => {
  const root = project(ts`
    import { capabilities } from "${pathToFileURL(path.resolve("src/vitest.ts")).href}";
    export default { capabilities: capabilities("books.test.ts") };
  `);
  symlinkSync(path.resolve("node_modules"), path.join(root, "node_modules"), "junction");
  writeFileSync(
    path.join(root, "books.test.ts"),
    ts`
      import { describe, test } from "vitest";
      test("outside a capability", () => {});
      describe("Borrow", () => {
        test.skip("inactive", () => {});
        describe("A card is required", () => {
          describe("extra suite", () => { test.todo("example"); });
        });
        test.todo("A card is required");
        /** @spexUntil Tomorrow */
        test.todo("Books only");
        /** @spexKey */
        test.todo("Blank key");
        /** @spexKey Books only */
        test.todo("Conflicting key");
        describe("Renewals", () => {
          /** @spexKye example */
          test.todo("A renewal");
        });
        /** @spexName Wrong place */
        test.todo("Author required");
      });
    `,
  );
  const result = spex(root, "check");
  expect(result.status).toBe(1);
  expect(result.stderr).toMatch(/books.test.ts:2:\d+.*vitest\/unexpected-test/);
  expect(result.stderr).toMatch(/books.test.ts:4:\d+.*vitest\/skipped/);
  expect(result.stderr).toMatch(/books.test.ts:6:\d+.*vitest\/unexpected-suite/);
  expect(result.stderr).toMatch(/books.test.ts:8:\d+.*spex\/duplicate-name/);
  expect(result.stderr).toMatch(/books.test.ts:10:\d+.*spex\/unexpected-until/);
  expect(result.stderr).toMatch(/books.test.ts:12:\d+.*spex\/empty-key/);
  expect(result.stderr).toMatch(/books.test.ts:14:\d+.*Books only.*spex\/duplicate-key/);
  expect(result.stderr).toMatch(/books.test.ts:17:\d+.*@spexKye.*spex\/unknown-tag/);
  expect(result.stderr).toMatch(/books.test.ts:20:\d+.*@spexName.*spex\/unexpected-tag/);
});

test("diff requires a baseline and never compares an ambiguous current spec", () => {
  const root = project(ts`
    const term = {name: "Book", definition: "A work."};
    export default { terms: () => [term, term] };
  `);
  writeFileSync(path.join(root, "base.json"), "{}");
  expect(spex(root, "diff").stderr).toContain("baseline.json");
  for (const args of [[], ["diff", "base.json"]]) {
    const result = spex(root, ...args);
    expect(result.status).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("spex/duplicate-name");
  }
});

test("Vitest nesting determines rules and examples, not their titles", () => {
  const root = project(ts`
    import { capabilities } from "${pathToFileURL(path.resolve("src/vitest.ts")).href}";
    export default { capabilities: capabilities("books.test.ts") };
  `);
  symlinkSync(path.resolve("node_modules"), path.join(root, "node_modules"), "junction");
  writeFileSync(
    path.join(root, "books.test.ts"),
    ts`
      import { describe, test } from "vitest";
      describe("Borrow", () => {
        describe("Limits", () => {
          test("Two books per person", () => {});
        });
        test.each(["print", "digital"])("A card is required (%s)", () => {});
      });
    `,
  );
  const result = spex(root);
  expect(result.status, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout).capabilities).toEqual([
    {
      name: "Borrow",
      rules: [
        { name: "Limits", examples: [{ name: "Two books per person" }] },
        { name: "A card is required (print)", examples: [] },
        { name: "A card is required (digital)", examples: [] },
      ],
    },
  ]);
});

test("diff matches keyed Vitest items without repeating unchanged examples", () => {
  const root = project(ts`
    import { capabilities } from "${pathToFileURL(path.resolve("src/vitest.ts")).href}";
    export default { capabilities: capabilities("books.test.ts") };
  `);
  symlinkSync(path.resolve("node_modules"), path.join(root, "node_modules"), "junction");
  writeFileSync(
    path.join(root, "books.test.ts"),
    ts`
      import { describe, test } from "vitest";
      /** @spexKey borrow */
      describe("Borrow a book", () => {
        /**
         * Starts at checkout.
         * @spexKey duration
         * @until Ignored
         */
        describe("Three weeks", () => {
          /** @spexKey renewal */
          test("Renewable", () => {});
        });
      });
    `,
  );
  const rule = {
    name: "Two weeks",
    key: "duration",
    description: "Starts at checkout.",
    examples: [{ name: "Renewable", key: "renewal" }],
  };
  const capabilities = [{ name: "Borrow a book", key: "borrow", rules: [rule] }];
  writeFileSync(path.join(root, "base.json"), JSON.stringify({ capabilities }));
  const result = spex(root, "diff", "base.json");
  expect(result.status, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout)).toEqual([
    {
      kind: "modified",
      path: ["capabilities", "borrow", "rules", "duration"],
      before: { name: "Two weeks" },
      after: { name: "Three weeks" },
    },
  ]);
  expect(spex(root, "diff", "base.json", "--format", "md").stdout.trimEnd()).toBe(diff`
    \`\`\`diff
    @@ capabilities › borrow › rules › duration @@
    - name: Two weeks
    + name: Three weeks
    \`\`\`
  `);
});

test("diff matches by key or name and treats a different key as a replacement", () => {
  const root = project(ts`
    export default {
      terms: () => [
        { name: "Novel", key: "Book", definition: "A work." },
        { name: "Card", key: "library-card", definition: "A pass." },
      ],
    };
  `);
  const book = { name: "Book", definition: "A work." };
  const card = { name: "Card", definition: "A pass." };
  writeFileSync(path.join(root, "base.json"), JSON.stringify({ terms: [book, card] }));
  const result = spex(root, "diff", "base.json");
  expect(result.status, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout)).toEqual([
    {
      kind: "modified",
      path: ["terms", "Book"],
      before: { name: "Book" },
      after: { name: "Novel" },
    },
    { kind: "removed", path: ["terms", "Card"], before: card },
    { kind: "added", path: ["terms", "library-card"], after: { ...card, key: "library-card" } },
  ]);
});

test("diff treats an unkeyed renamed rule as a removal and an addition", () => {
  const root = project(ts`
    export default {
      capabilities: () => [{ name: "Borrow", rules: [{ name: "Three weeks", examples: [] }] }],
    };
  `);
  const before = { name: "Two weeks", examples: [] };
  const after = { name: "Three weeks", examples: [] };
  writeFileSync(
    path.join(root, "base.json"),
    JSON.stringify({ capabilities: [{ name: "Borrow", rules: [before] }] }),
  );
  const result = spex(root, "diff", "base.json");
  expect(result.status, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout)).toEqual([
    { kind: "removed", path: ["capabilities", "Borrow", "rules", before.name], before },
    { kind: "added", path: ["capabilities", "Borrow", "rules", after.name], after },
  ]);
});

test("Markdown diff groups sibling changes even across an intervening edit", () => {
  const root = project(ts`
    export default {
      capabilities: () => [{ name: "Borrow", rules: [
        { name: "A card is required", examples: [] },
        { name: "Renewals are free", examples: [], todo: true },
        { name: "A loan lasts three weeks", examples: [] },
      ] }],
    };
  `);
  writeFileSync(
    path.join(root, "base.json"),
    JSON.stringify({
      capabilities: [
        {
          name: "Borrow",
          rules: [
            { name: "A loan lasts two weeks", examples: [] },
            { name: "A card is required", examples: [], todo: true },
          ],
        },
      ],
    }),
  );
  const result = spex(root, "diff", "base.json", "--format", "md");
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout.trimEnd()).toBe(diff`
    \`\`\`diff
    @@ capabilities › Borrow › rules @@
    - A loan lasts two weeks
    + Renewals are free
    +   Not built yet.
    + A loan lasts three weeks

    @@ capabilities › Borrow › rules › A card is required @@
    - todo: true
    \`\`\`
  `);
});

test("diff identifies edits by path, including removed optional fields, without repeating parents", () => {
  const root = project(ts`
    export default {
      terms: () => [{name: "Book", definition: "A published work."}],
      limits: () => [{name: "Print only", examples: [{name: "No ebooks"}], until: "Next year"}],
    };
  `);
  const removed = {
    name: "Borrow",
    rules: [{ name: "A loan lasts two weeks", examples: [{ name: "Today" }] }],
  };
  writeFileSync(
    path.join(root, "base.json"),
    JSON.stringify({
      terms: [{ name: "Book", definition: "A work.", avoid: "Item" }],
      capabilities: [removed],
      limits: [
        { name: "Print only", examples: [{ name: "No ebooks", todo: true }], until: "Next week" },
      ],
    }),
  );
  const result = spex(root, "diff", "base.json");
  expect(result.status, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout)).toEqual([
    {
      kind: "modified",
      path: ["terms", "Book"],
      before: { definition: "A work.", avoid: "Item" },
      after: { definition: "A published work." },
    },
    { kind: "removed", path: ["capabilities", "Borrow"], before: removed },
    {
      kind: "modified",
      path: ["limits", "Print only"],
      before: { until: "Next week" },
      after: { until: "Next year" },
    },
    {
      kind: "modified",
      path: ["limits", "Print only", "examples", "No ebooks"],
      before: { todo: true },
      after: {},
    },
  ]);
  const md = spex(root, "diff", "base.json", "--format", "md").stdout;
  expect(md).toContain("- definition: A work.");
  expect(md).toContain("+ definition: A published work.");
  expect(md).toMatch(/^-.*Today/m);
  expect(md).toContain("- todo: true");
});

test("diff ignores order at every level and only compares the requested sections", () => {
  const root = project(ts`
    const examples = [{ name: "Now" }, { name: "Later" }];
    const rules = ["Renew", "Return"].map(name => ({ name, examples }));
    export default {
      capabilities: () => ["Books", "Videos"].map(name => ({ name, rules })),
      terms: () => { throw new Error("not selected") },
    };
  `);
  const examples = [{ name: "Later" }, { name: "Now" }];
  const rules = ["Return", "Renew"].map((name) => ({ name, examples }));
  const capabilities = ["Videos", "Books"].map((name) => ({ name, rules }));
  writeFileSync(
    path.join(root, "base.json"),
    JSON.stringify({ capabilities, terms: [{ name: "Book", definition: "A work." }] }),
  );
  const result = spex(root, "diff", "base.json", "--section", "capabilities");
  expect(result.status, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout)).toEqual([]);
});

test("diff reports a whole added capability once, with all its rules and examples", () => {
  const root = project(ts`
    export default {
      capabilities: () => [{name: "Borrow", rules: [
        {name: "A loan lasts two weeks", examples: [{name: "Starts today"}, {name: "Renewable", todo: true}]},
        {name: "A card is required", examples: []},
      ]}],
    };
  `);
  writeFileSync(path.join(root, "base.json"), '{"capabilities":[]}');
  const result = spex(root, "diff", "base.json");
  expect(result.status, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout)).toEqual([
    {
      kind: "added",
      path: ["capabilities", "Borrow"],
      after: JSON.parse(spex(root).stdout).capabilities[0],
    },
  ]);
  const md = spex(root, "diff", "base.json", "--format", "md").stdout;
  expect(md.trimEnd()).toBe(diff`
    \`\`\`diff
    @@ capabilities @@
    + Borrow
    +   A loan lasts two weeks
    +     Starts today
    +     Renewable
    +       Not built yet.
    +   A card is required
    \`\`\`
  `);
});

test.each([
  ["not json", "JSON"],
  ['{"terms":false}', "terms"],
  ['{"term":[]}', "term"],
  ['{"terms":[{"name":"Book","definition":""}]}', "spex/missing-definition"],
  ['{"limits":[{"name":"One","key":" ","examples":[]}]}', "spex/empty-key"],
  [
    '{"limits":[{"name":"One","key":"x","examples":[]},{"name":"Two","key":"x","examples":[]}]}',
    "spex/duplicate-key",
  ],
  ['{"limits":[{"name":"One","examples":[]},{"name":"One","examples":[]}]}', "spex/duplicate-name"],
])("diff rejects an invalid baseline: %s", (text, problem) => {
  const root = project("export default { terms: () => [] };");
  writeFileSync(path.join(root, "base.json"), text);
  const result = spex(root, "diff", "base.json");
  expect(result.status).toBe(1);
  expect(result.stdout).toBe("");
  expect(result.stderr).toContain("base.json");
  expect(result.stderr).toContain(problem);
});
