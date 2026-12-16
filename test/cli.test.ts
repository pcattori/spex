import { spawnSync } from "node:child_process";
import { hash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import dedent from "dedent";
import { expect, onTestFinished, test } from "vitest";

import type { Files } from "../src/core/model.ts";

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

test("finds the nearest config and runs only the selected plugins", () => {
  const root = project(ts`
    export default { plugins: [
      { sections: ["terms"], read: () => ({ terms: [{ name: "Book", definition: "A work in the catalog." }] }) },
      { sections: ["outOfScope"], read: () => { throw new Error("not selected"); } },
    ] };
  `);
  const nested = path.join(root, "nested");
  mkdirSync(nested);
  const result = spex(nested, "--section", "terms");
  expect(result.status, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout)).toEqual({
    terms: [{ name: "Book", definition: "A work in the catalog." }],
  });
});

test("repeated section flags read a shared plugin once in section order", () => {
  const root = project(ts`
    let calls = 0;
    export default { plugins: [{ sections: ["outOfScope", "terms"], read: () => ({
      terms: [{ name: "Book", definition: "A work." }],
      outOfScope: [{ name: "Exclusion " + ++calls, examples: [] }],
    }) }] };
  `);
  const result = spex(root, "-s", "outOfScope", "--section", "terms", "--section", "outOfScope");
  expect(result.status, result.stderr).toBe(0);
  const spec = JSON.parse(result.stdout);
  expect(Object.keys(spec)).toEqual(["terms", "outOfScope"]);
  expect(spec.outOfScope).toEqual([{ name: "Exclusion 1", examples: [] }]);
});

function annotatedProject() {
  const root = project(ts`
    import typescript from "${pathToFileURL(path.resolve("src/typescript.ts")).href}";
    import vitest from "${pathToFileURL(path.resolve("src/vitest.ts")).href}";
    export default { plugins: [
      typescript({ include: ["src/**/*.ts", "src/book.ts"] }),
      vitest({ include: ["**/*.test.ts", "books.test.ts"] }),
    ] };
  `);
  symlinkSync(path.resolve("node_modules"), path.join(root, "node_modules"), "junction");
  mkdirSync(path.join(root, "src"));
  writeFileSync(path.join(root, "src/internal.ts"), "export type Internal = number;");
  writeFileSync(
    path.join(root, "src/book.ts"),
    ts`
    /** A book 📖.
     * @spex term
     * @spexName Library Book */
    export type Book = { title: string };
  `,
  );
  writeFileSync(
    path.join(root, "books.test.ts"),
    ts`
    import { describe, test } from "vitest";
    test.skip("internal", () => {});
    /** @spex capability */
    describe("Borrow", () => {
      test("Requires a card", () => { throw new Error("not run"); });
    });
    /** @spex outOfScope */
    test.todo("No digital loans");
    /** @spex rule */
    describe("Redact personal data", () => {
      test.todo("phone number");
    });
  `,
  );
  return root;
}

function files(root: string, ...args: string[]): Files {
  const result = spex(root, "files", ...args);
  expect(result.status, result.stderr).toBe(0);
  return JSON.parse(result.stdout);
}

test("files indexes only annotated declarations in file and source order", () => {
  const root = annotatedProject();
  const index = files(path.join(root, "src"));
  expect(Object.keys(index)).toEqual(["books.test.ts", "src/book.ts"]);
  expect(index).toMatchObject({
    "books.test.ts": [
      { type: "capability", name: "Borrow", line: 4 },
      { type: "outOfScope", name: "No digital loans", line: 8 },
      { type: "rule", name: "Redact personal data", line: 10 },
    ],
    "src/book.ts": [{ type: "term", name: "Library Book", line: 4 }],
  });
  expect(files(process.cwd(), "--root", root, "-s", "rules")).toEqual({
    "books.test.ts": [index["books.test.ts"]?.[2]],
  });
  expect(spex(root, "files", "-s", "terms", "--format", "md").stdout).toContain(
    "4: term — Library Book",
  );
});

test("hashes cover just the annotated statement, independently of the rendered spec", () => {
  const root = annotatedProject();
  const tests = path.join(root, "books.test.ts");
  const domain = path.join(root, "src/book.ts");
  const original = readFileSync(tests, "utf8");
  const book = readFileSync(domain, "utf8");
  const before = files(root);
  const baseline = spex(root);
  expect(baseline.status, baseline.stderr).toBe(0);
  writeFileSync(path.join(root, "base.json"), baseline.stdout);
  expect(before["src/book.ts"]?.[0]?.hash).toBe(
    hash("sha256", "export type Book = { title: string };"),
  );
  expect(before["books.test.ts"]?.[1]?.hash).toBe(hash("sha256", 'test.todo("No digital loans");'));

  writeFileSync(tests, `\n${original.replace("internal", "unrelated")}`);
  const moved = files(root);
  expect(moved["books.test.ts"]?.[0]?.line).toBe(5);
  expect(moved["books.test.ts"]?.map((item) => item.hash)).toEqual(
    before["books.test.ts"]?.map((item) => item.hash),
  );

  writeFileSync(tests, original.replace("not run", "different assertion"));
  writeFileSync(domain, book.replace("title: string", "title: number"));
  const after = files(root);
  expect(after["books.test.ts"]?.[0]?.hash).not.toBe(before["books.test.ts"]?.[0]?.hash);
  expect(after["books.test.ts"]?.slice(1)).toEqual(before["books.test.ts"]?.slice(1));
  expect(after["src/book.ts"]?.[0]?.hash).not.toBe(before["src/book.ts"]?.[0]?.hash);
  expect(JSON.parse(spex(root, "diff", "base.json").stdout)).toEqual([]);
});

test("plugins merge across files, validate together, and diff top-level rules independently", () => {
  const root = annotatedProject();
  const another = path.join(root, "src/more.test.ts");
  writeFileSync(
    another,
    ts`
    import {test} from "vitest";
    /** A person who borrows books.
     * @spex term */
    export type Reader = { name: string };
    /** @spex rule */
    test("Log requests", () => {});
  `,
  );
  const spec = spex(root);
  expect(spec.status, spec.stderr).toBe(0);
  expect(JSON.parse(spec.stdout)).toEqual({
    terms: [
      { name: "Library Book", definition: "A book 📖." },
      { name: "Reader", definition: "A person who borrows books." },
    ],
    rules: [
      { name: "Redact personal data", examples: [{ name: "phone number", todo: true }] },
      { name: "Log requests", examples: [] },
    ],
    capabilities: [{ name: "Borrow", rules: [{ name: "Requires a card", examples: [] }] }],
    outOfScope: [{ name: "No digital loans", examples: [], todo: true }],
  });
  const md = spex(root, "--format", "md");
  expect(md.stdout.match(/^# .+$/gm)).toEqual([
    "# Glossary",
    "# Rules",
    "# Capabilities",
    "# Out of scope",
  ]);
  writeFileSync(path.join(root, "base.json"), "{}");
  expect(JSON.parse(spex(root, "diff", "base.json", "-s", "rules").stdout)).toMatchObject([
    { kind: "added", path: ["rules", "Redact personal data"] },
    { kind: "added", path: ["rules", "Log requests"] },
  ]);
  writeFileSync(
    another,
    ts`
    import {test} from "vitest";
    /** @spex rule */
    test.todo("Redact personal data");
  `,
  );
  const invalid = spex(root, "files");
  expect(invalid.status).toBe(1);
  expect(invalid.stdout).toBe("");
  expect(invalid.stderr).toMatch(/more.test.ts:3:.*spex\/duplicate-name/);
});

test("check rejects unknown, conflicting and nested declaration types", () => {
  const root = annotatedProject();
  writeFileSync(
    path.join(root, "books.test.ts"),
    ts`
    import { describe, test } from "vitest";
    /** @spex rules */
    test.todo("Typo");
    /** @spex rule
     * @spex outOfScope */
    test.todo("Ambiguous");
    /** @spex capability */
    describe("Borrow", () => {
      /** @spex rule */
      test.todo("Nested");
    });
  `,
  );
  const result = spex(root, "check");
  expect(result.status).toBe(1);
  expect(result.stderr).toMatch(/books.test.ts:3:.*"rules"/);
  expect(result.stderr).toMatch(/books.test.ts:6:.*rule.*outOfScope/);
  expect(result.stderr).toMatch(
    /books.test.ts:10:.*@spex on capability rule.*spex\/unexpected-tag/,
  );
});

test.each([
  { args: ["--format", "html"], message: "Unknown format" },
  { args: ["--section", "policies"], message: "Unknown section" },
  { args: ["-s", "terms,outOfScope"], message: "Unknown section" },
  { args: ["-s", "outOfScope"], message: "no plugin for outOfScope" },
  { args: ["terms"], message: "--section" },
  { args: ["check", "terms"], message: "--section" },
  { args: ["files", "terms"], message: "--section" },
  { args: ["files", "-s", "outOfScope"], message: "no plugin for outOfScope" },
  { args: ["diff", "base.json", "terms"], message: "--section" },
])("rejects unsupported or unconfigured requests: $args", ({ args, message }) => {
  const result = spex(project("export default { plugins: [] };"), ...args);
  expect(result.status).toBe(1);
  expect(result.stdout).toBe("");
  expect(result.stderr).toContain(message);
});

test("reports invalid plugins with the config path", () => {
  const root = project('export default { plugins: [{sections: ["terms"], read: 42}] };');
  const result = spex(process.cwd(), "--root", root);
  expect(result.status).toBe(1);
  expect(
    result.stderr.startsWith(`${path.relative(process.cwd(), path.join(root, "spex.config.ts"))}:`),
  ).toBe(true);
  expect(result.stderr).toContain("a plugin read function");
});

test("rejects unknown config keys", () => {
  const result = spex(project("export default { plugins: [], plugin: [] };"));
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("plugin");
});

test("diagnostics use the invocation directory, not the config directory", () => {
  const root = project(ts`
    import typescript from "${pathToFileURL(path.resolve("src/typescript.ts")).href}";
    export default { plugins: [typescript({ include: ["domain.ts"] }), {
      sections: ["outOfScope"], read: () => ({ outOfScope: [{ name: "", examples: [] }] })
    }] };
  `);
  const nested = path.join(root, "nested");
  mkdirSync(nested);
  writeFileSync(path.join(root, "domain.ts"), "/** @spex term */\nexport type Book = string;");
  const result = spex(nested, "check");
  expect(result.stderr).toContain(`${path.join("..", "domain.ts")}:2:1:`);
  expect(result.stderr).toContain(`${path.join("..", "spex.config.ts")}:`);
  const missing = spex(nested, "diff", "missing.json");
  expect(missing.stderr).toMatch(/^missing.json:/);
  expect(missing.stderr).not.toContain(nested);
});

test("source file errors don't repeat absolute paths in their messages", () => {
  const root = project(ts`
    import typescript from "${pathToFileURL(path.resolve("src/typescript.ts")).href}";
    export default { plugins: [typescript({ include: ["domain.ts"] })] };
  `);
  const missing = spex(root, "check");
  expect(missing.stderr).toContain("domain.ts");
  expect(missing.stderr).not.toContain(root);
  writeFileSync(path.join(root, "domain.ts"), "export type Book = ;");
  const invalid = spex(root, "check");
  expect(invalid.stderr).toContain("domain.ts");
  expect(invalid.stderr).not.toContain(root);
});

test("check combines plugin and model diagnostics without printing a partial spec", () => {
  const root = project(ts`
    import typescript from "${pathToFileURL(path.resolve("src/typescript.ts")).href}";
    export default { plugins: [typescript({ include: ["domain.ts"] }), {
      sections: ["capabilities"],
      read(root, context) {
        context.report({ code: "custom/problem", message: "Invalid capability" });
        return {capabilities: [{ name: "Borrow", rules: [] }]};
      },
    }] };
  `);
  writeFileSync(
    path.join(root, "domain.ts"),
    ts`
      /** @spex term */
      export type Book = string;
      /** @spex term */
      export function helper() {}
      /** A library.
       * @spex term */
      export const Library = {};
      /** Another library.
       * @spex term */
      export type Library = typeof Library;
      /** @spex term */
      export const First = {}, Second = {};
    `,
  );
  const result = spex(root, "check");
  expect(result.status).toBe(1);
  expect(result.stdout).toBe("");
  expect(result.stderr).toContain("domain.ts:2:1");
  expect(result.stderr).toContain("spex/missing-definition");
  expect(result.stderr).toContain("domain.ts:4:1");
  expect(result.stderr).toContain("typescript/unsupported-export");
  expect(result.stderr).toContain("typescript/ambiguous-documentation");
  expect(result.stderr).toContain("typescript/multiple-declarations");
  expect(result.stderr).toContain("spex/empty-capability");
  expect(result.stderr).toContain("custom/problem");
});

test("plugin failures don't hide diagnostics from other sections", () => {
  const root = project(ts`
    import markdown from "${pathToFileURL(path.resolve("src/markdown.ts")).href}";
    export default { plugins: [
      markdown("glossary.md", "terms"),
      markdown("capabilities.md", "capabilities"),
      { sections: ["outOfScope"], read: async () => { throw new Error("Cannot read outOfScope"); } },
    ] };
  `);
  writeFileSync(path.join(root, "glossary.md"), "# Glossary\n\n**Book**:");
  writeFileSync(
    path.join(root, "capabilities.md"),
    "## Borrow\n\n- **A loan expires.**\n\n- **A loan expires.**",
  );
  const result = spex(root, "check");
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("Cannot read outOfScope");
  expect(result.stderr).toMatch(/glossary.md:3:1.*spex\/missing-definition/);
  expect(result.stderr).toMatch(/capabilities.md:5:1.*spex\/duplicate-name/);
});

test("check points each schema issue at the nearest located item", () => {
  const root = project(ts`
    export default { plugins: [{
      sections: ["capabilities"],
      read(root, context) {
        const rule = { name: "A card is required", examples: [{ name: 42 }, {}] };
        context.locate(rule, { file: "books.ts", line: 3, column: 1 });
        context.locate(rule.examples[0], { file: "books.ts", line: 4, column: 3 });
        return {capabilities: [{ name: "Borrow", rules: [rule] }]};
      },
    }] };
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
  const root = project("export default { plugins: [] };");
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
    export default { plugins: [{ sections: ["capabilities", "outOfScope"], read: () => ({
      capabilities: ["Buy", "Borrow"].map(name => ({ name, rules: [rule] })),
      outOfScope: [{ name: " ", examples: [{ name: "x" }, { name: "x" }] }],
    }) }] };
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
    import typescript from "${pathToFileURL(path.resolve("src/typescript.ts")).href}";
    export default { plugins: [typescript({ include: ["domain.ts"] })] };
  `);
  writeFileSync(
    path.join(root, "domain.ts"),
    ts`
      /**
       * A book.
       * @spex term
       * @spexNmae Novel
       * @see Author
       */
      export type Book = string;
    `,
  );
  const result = spex(root, "check");
  expect(result.status).toBe(1);
  expect(result.stderr).toMatch(/domain.ts:7:1.*@spexNmae.*spex\/unknown-tag/);
  expect(result.stderr).not.toContain("@see");
});

test("check reports skipped, misplaced, and duplicate Vitest tasks at their declarations", () => {
  const root = project(ts`
    import vitest from "${pathToFileURL(path.resolve("src/vitest.ts")).href}";
    export default { plugins: [vitest({ include: ["books.test.ts"] })] };
  `);
  symlinkSync(path.resolve("node_modules"), path.join(root, "node_modules"), "junction");
  writeFileSync(
    path.join(root, "books.test.ts"),
    ts`
      import { describe, test } from "vitest";
      /** @spex capability */ test("not a suite", () => {});
      /** @spex capability */ describe("Borrow", () => {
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
  expect(result.stderr).toMatch(/books.test.ts:10:\d+.*spex\/unexpected-tag/);
  expect(result.stderr).toMatch(/books.test.ts:12:\d+.*spex\/empty-key/);
  expect(result.stderr).toMatch(/books.test.ts:14:\d+.*Books only.*spex\/duplicate-key/);
  expect(result.stderr).toMatch(/books.test.ts:17:\d+.*@spexKye.*spex\/unknown-tag/);
  expect(result.stderr).toMatch(/books.test.ts:20:\d+.*@spexName.*spex\/unexpected-tag/);
});

test("diff requires a baseline and never compares an ambiguous current spec", () => {
  const root = project(ts`
    const term = {name: "Book", definition: "A work."};
    export default { plugins: [{ sections: ["terms"], read: () => ({ terms: [term, term] }) }] };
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
    import vitest from "${pathToFileURL(path.resolve("src/vitest.ts")).href}";
    export default { plugins: [vitest({ include: ["books.test.ts"] })] };
  `);
  symlinkSync(path.resolve("node_modules"), path.join(root, "node_modules"), "junction");
  writeFileSync(
    path.join(root, "books.test.ts"),
    ts`
      import { describe, test } from "vitest";
      /** @spex capability */
      describe("Borrow", () => {
        describe("Limits", () => {
          test("Two books per person", () => {});
          test.each(["print", "digital"])("No more than two %s books", () => {});
        });
        /** @spexName A card is required */
        test.each(["print", "digital"])("borrow a %s book", () => {});
      });
    `,
  );
  const result = spex(root);
  expect(result.status, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout).capabilities).toEqual([
    {
      name: "Borrow",
      rules: [
        {
          name: "Limits",
          examples: [
            { name: "Two books per person" },
            { name: "No more than two print books" },
            { name: "No more than two digital books" },
          ],
        },
        {
          name: "A card is required",
          examples: [{ name: "borrow a print book" }, { name: "borrow a digital book" }],
        },
      ],
    },
  ]);
});

test("Vitest's it alias declares the same items as test", () => {
  const root = project(ts`
    import vitest from "${pathToFileURL(path.resolve("src/vitest.ts")).href}";
    export default { plugins: [vitest({ include: ["books.test.ts"] })] };
  `);
  symlinkSync(path.resolve("node_modules"), path.join(root, "node_modules"), "junction");
  writeFileSync(
    path.join(root, "books.test.ts"),
    ts`
      import { describe, it, test } from "vitest";
      /** @spex rule */
      it("Receipts never show an address", () => {});
      /** @spex capability */
      describe("Borrow", () => {
        it("Two books per person", () => {});
        it.todo("A loan can be renewed");
        /** @spexName A card is required */
        it.each(["print"])("borrow a %s book", () => {});
        test("A loan lasts two weeks", () => {});
      });
    `,
  );
  const result = spex(root);
  expect(result.status, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout)).toEqual({
    rules: [{ name: "Receipts never show an address", examples: [] }],
    capabilities: [
      {
        name: "Borrow",
        rules: [
          { name: "Two books per person", examples: [] },
          { name: "A loan can be renewed", examples: [], todo: true },
          { name: "A card is required", examples: [{ name: "borrow a print book" }] },
          { name: "A loan lasts two weeks", examples: [] },
        ],
      },
    ],
  });
});

function vitestProject(source: string) {
  const root = project(ts`
    import vitest from "${pathToFileURL(path.resolve("src/vitest.ts")).href}";
    export default { plugins: [vitest({ include: ["books.test.ts"] })] };
  `);
  symlinkSync(path.resolve("node_modules"), path.join(root, "node_modules"), "junction");
  writeFileSync(path.join(root, "books.test.ts"), source);
  return root;
}

test("an .each call declares one rule named by @spexName, with its rows as examples", () => {
  const root = vitestProject(ts`
    import { describe, test } from "vitest";
    /** @spex capability */
    describe("Borrow", () => {
      /**
       * Counted per card.
       * @spexName A reader borrows at most
       *   two books
       * @spexKey limit
       */
      test.each(["print", "audio"])("reject a third %s book", () => {});
      /** @spexName A card is required */
      test.each(["print"])("reject a reader without a card", () => {});
      /** @spexName A loan can be renewed */
      test.todo.each(["digital"])("renew a %s book", () => {});
    });
    /**
     * Applies everywhere.
     * @spex rule
     * @spexName Receipts never show personal data
     */
    test.each(["address", "phone"])("omit the reader's %s", () => {});
    /**
     * @spex outOfScope
     * @spexName Digital loans are rejected
     * @spexUntil Digital lending launches.
     */
    test.each(["ebook"])("reject an %s", () => {});
  `);
  const result = spex(root);
  expect(result.status, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout)).toEqual({
    rules: [
      {
        name: "Receipts never show personal data",
        description: "Applies everywhere.",
        examples: [{ name: "omit the reader's address" }, { name: "omit the reader's phone" }],
      },
    ],
    capabilities: [
      {
        name: "Borrow",
        rules: [
          {
            name: "A reader borrows at most two books",
            key: "limit",
            description: "Counted per card.",
            examples: [
              { name: "reject a third print book" },
              { name: "reject a third audio book" },
            ],
          },
          { name: "A card is required", examples: [{ name: "reject a reader without a card" }] },
          {
            name: "A loan can be renewed",
            examples: [{ name: "renew a digital book", todo: true }],
          },
        ],
      },
    ],
    outOfScope: [
      {
        name: "Digital loans are rejected",
        until: "Digital lending launches.",
        examples: [{ name: "reject an ebook" }],
      },
    ],
  });
});

test("files lists an .each rule once, by its @spexName", () => {
  const root = vitestProject(ts`
    import { test } from "vitest";
    /**
     * @spex rule
     * @spexName Receipts never show personal data
     */
    test.each(["address", "phone"])("omit the reader's %s", () => {});
  `);
  expect(files(root)).toMatchObject({
    "books.test.ts": [{ type: "rule", name: "Receipts never show personal data", line: 6 }],
  });
});

test.fails("check rejects unnamed and misplaced .each declarations", () => {
  const root = vitestProject(ts`
    import { describe, test } from "vitest";
    /** @spex capability */
    describe("Borrow", () => {
      test.each(["print"])("reject a third %s book", () => {});
      describe("A card is required", () => {
        /** @spexName Misplaced */
        test.each(["print"])("reject a %s loan", () => {});
      });
    });
    /** @spex rule */
    test.each(["address"])("omit the reader's %s", () => {});
    /**
     * @spex capability
     * @spexName Renew
     */
    test.each(["print"])("renew a %s book", () => {});
    /** @spexName Untyped */
    test.each(["one", "two"])("row %s", () => {});
  `);
  const result = spex(root, "check");
  expect(result.status).toBe(1);
  expect(result.stderr).toMatch(/books.test.ts:4:\d+.*vitest\/unnamed-each/);
  expect(result.stderr).toMatch(/books.test.ts:7:\d+.*@spexName on example.*spex\/unexpected-tag/);
  expect(result.stderr).toMatch(/books.test.ts:11:\d+.*vitest\/unnamed-each/);
  expect(result.stderr).toMatch(/books.test.ts:16:\d+.*vitest\/unexpected-test/);
  // Reported once for the call, not for each row.
  expect(result.stderr.match(/spex\/missing-type/g)).toHaveLength(1);
});

test("diff sees no change when a rule suite of one .each flattens into the call", () => {
  const before = vitestProject(ts`
    import { describe, test } from "vitest";
    /** @spex capability */
    describe("Borrow", () => {
      /** Counted per card. */
      describe("A reader borrows at most two books", () => {
        test.each(["print", "audio"])("reject a third %s book", () => {});
      });
    });
  `);
  const baseline = spex(before);
  expect(baseline.status, baseline.stderr).toBe(0);
  const after = vitestProject(ts`
    import { describe, test } from "vitest";
    /** @spex capability */
    describe("Borrow", () => {
      /**
       * Counted per card.
       * @spexName A reader borrows at most two books
       */
      test.each(["print", "audio"])("reject a third %s book", () => {});
    });
  `);
  writeFileSync(path.join(after, "base.json"), baseline.stdout);
  const result = spex(after, "diff", "base.json");
  expect(result.status, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout)).toEqual([]);
});

test("diff matches keyed Vitest items without repeating unchanged examples", () => {
  const root = project(ts`
    import vitest from "${pathToFileURL(path.resolve("src/vitest.ts")).href}";
    export default { plugins: [vitest({ include: ["books.test.ts"] })] };
  `);
  symlinkSync(path.resolve("node_modules"), path.join(root, "node_modules"), "junction");
  writeFileSync(
    path.join(root, "books.test.ts"),
    ts`
      import { describe, test } from "vitest";
      /** @spex capability
       * @spexKey borrow */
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
    export default { plugins: [{ sections: ["terms"], read: () => ({
      terms: [
        { name: "Novel", key: "Book", definition: "A work." },
        { name: "Card", key: "library-card", definition: "A pass." },
      ],
    }) }] };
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
    export default { plugins: [{ sections: ["capabilities"], read: () => ({
      capabilities: [{ name: "Borrow", rules: [{ name: "Three weeks", examples: [] }] }],
    }) }] };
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
    export default { plugins: [{ sections: ["capabilities"], read: () => ({
      capabilities: [{ name: "Borrow", rules: [
        { name: "A card is required", examples: [] },
        { name: "Renewals are free", examples: [], todo: true },
        { name: "A loan lasts three weeks", examples: [] },
      ] }],
    }) }] };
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
    export default { plugins: [{ sections: ["terms", "outOfScope"], read: () => ({
      terms: [{name: "Book", definition: "A published work."}],
      outOfScope: [{name: "Print only", examples: [{name: "No ebooks"}], until: "Next year"}],
    }) }] };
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
      outOfScope: [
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
      path: ["outOfScope", "Print only"],
      before: { until: "Next week" },
      after: { until: "Next year" },
    },
    {
      kind: "modified",
      path: ["outOfScope", "Print only", "examples", "No ebooks"],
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
    export default { plugins: [
      { sections: ["capabilities"], read: () => ({capabilities: ["Books", "Videos"].map(name => ({ name, rules }))}) },
      { sections: ["terms"], read: () => { throw new Error("not selected") } },
    ] };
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
    export default { plugins: [{ sections: ["capabilities"], read: () => ({
      capabilities: [{name: "Borrow", rules: [
        {name: "A loan lasts two weeks", examples: [{name: "Starts today"}, {name: "Renewable", todo: true}]},
        {name: "A card is required", examples: []},
      ]}],
    }) }] };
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
  ['{"outOfScope":[{"name":"One","key":" ","examples":[]}]}', "spex/empty-key"],
  [
    '{"outOfScope":[{"name":"One","key":"x","examples":[]},{"name":"Two","key":"x","examples":[]}]}',
    "spex/duplicate-key",
  ],
  [
    '{"outOfScope":[{"name":"One","examples":[]},{"name":"One","examples":[]}]}',
    "spex/duplicate-name",
  ],
])("diff rejects an invalid baseline: %s", (text, problem) => {
  const root = project("export default { plugins: [] };");
  writeFileSync(path.join(root, "base.json"), text);
  const result = spex(root, "diff", "base.json");
  expect(result.status).toBe(1);
  expect(result.stdout).toBe("");
  expect(result.stderr).toContain("base.json");
  expect(result.stderr).toContain(problem);
});
