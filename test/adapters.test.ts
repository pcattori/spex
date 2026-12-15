import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import dedent from "dedent";
import * as Result from "effect/Result";
import { expect, onTestFinished, test } from "vitest";

import { collect } from "../src/core/check.ts";
import * as markdown from "../src/markdown.ts";
import * as typescript from "../src/typescript.ts";

const ts = dedent;
const md = dedent;

test("collection returns only diagnostics when any section fails", async () => {
  const result = await collect(
    {
      terms: () => [{ name: "Book", definition: "A work." }],
      capabilities: () => [{ name: "Borrow", rules: [] }],
      limits: () => {
        throw new Error("Unavailable");
      },
    },
    process.cwd(),
  );
  expect(Result.isFailure(result)).toBe(true);
  expect(result).not.toHaveProperty("success");
  if (Result.isFailure(result)) {
    expect(result.failure.map((issue) => issue.code)).toEqual([
      "spex/empty-capability",
      "spex/adapter-error",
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
      /**
       * A book available
       * to borrow.
       * @spexName Library book
       * @spexAvoid Item
       * @spexKey book
       */
      export const Book = {};
      export type Book = typeof Book;
      /**
       * A card.
       * @name Unrelated
       * @avoid Ignored
       * @see Library
       */
      export type LibraryCard = string;
    `,
  );

  expect(await typescript.terms("domain.ts")(root)).toEqual([
    { name: "Library book", key: "book", definition: "A book available to borrow.", avoid: "Item" },
    { name: "Library Card", definition: "A card." },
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
  expect(await markdown.terms("glossary.md")(root)).toEqual([
    { name: "Book", definition: "A work in the catalog.", avoid: "Item" },
  ]);
});

test("Markdown joins wrapped lines but preserves rule paragraphs", async () => {
  const root = fixture(
    "behavior.md",
    md`
      # Behavior

      ## Borrow a book

      - **A loan lasts two weeks.**

        The loan starts
        at checkout.

        Renewals are free.
    `,
  );
  expect(await markdown.capabilities("behavior.md")(root)).toEqual([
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
  const output = markdown.render({
    limits: [
      {
        name: "only printed books are available",
        description: "The catalog still lists digital formats.",
        examples: [{ name: "ePub" }, { name: "an audiobook", todo: true }, { name: "PDF?" }],
        until: "Digital lending launches.",
      },
    ],
  });
  expect(output.trimEnd()).toBe(md`
    # Limits

    - **Only printed books are available.**

      The catalog still lists digital formats.

      - ePub
      - an audiobook _Not built yet._
      - PDF?

      _Until:_ Digital lending launches.
  `);
});

test("Markdown reads the condition that lifts a limit", async () => {
  const root = fixture(
    "limits.md",
    md`
      # Limits

      - **Only printed books are available.**

        _Until:_ Digital lending launches.
    `,
  );

  expect(await markdown.limits("limits.md")(root)).toEqual([
    {
      name: "Only printed books are available",
      until: "Digital lending launches.",
      examples: [],
    },
  ]);
});
