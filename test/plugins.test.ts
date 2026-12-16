import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import dedent from "dedent";
import * as Result from "effect/Result";
import { expect, onTestFinished, test } from "vitest";

import { collect } from "../src/core/check.ts";
import markdown, { render } from "../src/markdown.ts";
import typescript from "../src/typescript.ts";

const ts = dedent;
const md = dedent;

test("collection returns only diagnostics when any section fails", async () => {
  const result = await collect(
    {
      plugins: [
        {
          sections: ["terms", "capabilities"],
          read: () => ({
            terms: [{ name: "Book", definition: "A work." }],
            capabilities: [{ name: "Borrow", rules: [] }],
          }),
        },
        {
          sections: ["outOfScope"],
          read: () => {
            throw new Error("Unavailable");
          },
        },
      ],
    },
    process.cwd(),
  );
  expect(Result.isFailure(result)).toBe(true);
  expect(result).not.toHaveProperty("success");
  if (Result.isFailure(result)) {
    expect(result.failure.map((issue) => issue.code)).toEqual([
      "spex/empty-capability",
      "spex/plugin-error",
    ]);
  }
});

function fixture(file: string, text: string) {
  const root = mkdtempSync(path.join(tmpdir(), "spex-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(path.join(root, file), text);
  return root;
}

test("TypeScript terms use exported names, definitions and naming tags", async () => {
  const root = fixture(
    "domain.ts",
    ts`
      type Internal = string;
      export function helper() {}
      export type InternalBook = string;
      /**
       * A book available
       * to borrow.
       * @spex term
       * @spexName Library book
       * @spexAvoid Item
       * @spexKey book
       */
      export const Book = {};
      export type Book = typeof Book;
      /**
       * A card.
       * @spex term
       * @name Unrelated
       * @avoid Ignored
       * @see Library
       */
      export type LibraryCard = string;
    `,
  );

  const spec = await collect({ plugins: [typescript({ include: ["domain.ts"] })] }, root);
  expect(Result.getOrThrow(spec).terms).toEqual([
    { name: "Library book", key: "book", definition: "A book available to borrow.", avoid: "Item" },
    { name: "Library Card", definition: "A card." },
  ]);
});

test.fails("a tag's wrapped lines join with single spaces", async () => {
  const root = fixture(
    "domain.ts",
    ts`
      /**
       * A work.
       * @spex term
       * @spexAvoid Item,
       *   Thing
       */
      export type Book = string;
    `,
  );
  const spec = await collect({ plugins: [typescript({ include: ["domain.ts"] })] }, root);
  expect(Result.getOrThrow(spec).terms).toEqual([
    { name: "Book", definition: "A work.", avoid: "Item, Thing" },
  ]);
});

test("Markdown reads definitions and competing names", async () => {
  const root = fixture(
    "glossary.md",
    md`
      # Glossary

      **Book**: A work in the catalog.
      _Avoid_: Item
    `,
  );
  const spec = await collect({ plugins: [markdown("glossary.md", "terms")] }, root);
  expect(Result.getOrThrow(spec).terms).toEqual([
    { name: "Book", definition: "A work in the catalog.", avoid: "Item" },
  ]);
});

test("Markdown joins wrapped lines but preserves rule paragraphs", async () => {
  const root = fixture(
    "capabilities.md",
    md`
      # Capabilities

      ## Borrow a book

      - **A loan lasts two weeks.**

        The loan starts
        at checkout.

        Renewals are free.
    `,
  );
  const spec = await collect({ plugins: [markdown("capabilities.md", "capabilities")] }, root);
  expect(Result.getOrThrow(spec).capabilities).toEqual([
    {
      name: "Borrow a book",
      rules: [
        {
          name: "A loan lasts two weeks",
          description: "The loan starts at checkout.\n\nRenewals are free.",
          examples: [],
        },
      ],
    },
  ]);
});

test("Markdown renders example names verbatim as nested bullets", () => {
  const output = render({
    outOfScope: [
      {
        name: "only printed books are available",
        description: "The catalog still lists digital formats.",
        examples: [{ name: "ePub" }, { name: "an audiobook", todo: true }, { name: "PDF?" }],
        until: "Digital lending launches.",
      },
    ],
  });
  expect(output.trimEnd()).toBe(md`
    # Out of scope

    - **Only printed books are available.**

      The catalog still lists digital formats.

      - ePub
      - an audiobook _Not built yet._
      - PDF?

      _Until:_ Digital lending launches.
  `);
});

test("Markdown reads the condition for reconsidering an exclusion", async () => {
  const root = fixture(
    "outOfScope.md",
    md`
      # Out of scope

      - **Only printed books are available.**

        _Until:_ Digital lending launches.
    `,
  );

  const spec = await collect({ plugins: [markdown("outOfScope.md", "outOfScope")] }, root);
  expect(Result.getOrThrow(spec).outOfScope).toEqual([
    {
      name: "Only printed books are available",
      until: "Digital lending launches.",
      examples: [],
    },
  ]);
});
