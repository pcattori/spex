import path from "node:path";
import { stripVTControlCharacters } from "node:util";

import { expect, test } from "vitest";

import { formatDiagnostics } from "../src/diagnostics.ts";

const cwd = process.cwd();
const file = path.join(cwd, "spex.config.ts");

test("terminal diagnostics follow source order and keep file positions clickable", () => {
  const diagnostics = [
    {
      code: "typescript/unsupported-export",
      message: "Unsupported export.",
      location: { file: "library.ts", line: 12, column: 1 },
    },
    {
      code: "spex/missing-definition",
      message: 'Missing definition for term "Book".',
      location: { file: "library.ts", line: 1, column: 1 },
    },
    {
      code: "vitest/skipped",
      message: "Skipped test.",
      location: { file: "library.test.ts", line: 4, column: 3 },
    },
  ];
  const text = stripVTControlCharacters(formatDiagnostics(diagnostics, file, cwd, 80));
  expect(text.indexOf("Missing definition")).toBeLessThan(text.indexOf("Unsupported export"));
  expect(text).toContain("library.ts:1:1");
  expect(text).toContain("library.test.ts:4:3");
  expect(text).toContain("spex/missing-definition");
  expect(text).toContain("3 errors in 2 files");
  expect(text).not.toContain(cwd);
});

test("terminal diagnostics show field paths and indent multiline details", () => {
  const diagnostics = [
    {
      code: "spex/invalid-spec",
      path: ["terms", 0, "name"],
      message: "Expected string\nReceived number",
    },
  ];
  const text = stripVTControlCharacters(
    formatDiagnostics(diagnostics, path.join(cwd, "invalid.json"), cwd, 80),
  );
  expect(text).toContain("terms[0].name: Expected string\n    Received number");
  expect(text).toContain("invalid.json");
  expect(text).toContain("1 error in 1 file");
});

test("narrow terminals wrap messages without splitting file references", () => {
  const diagnostics = [
    {
      code: "vitest/unexpected-test",
      message: "This test must be inside a capability.",
      location: { file: "library.test.ts", line: 5, column: 6 },
    },
  ];
  const text = stripVTControlCharacters(formatDiagnostics(diagnostics, file, cwd, 32));
  expect(text).toContain("× This test must be inside a\n    capability.");
  expect(text).toContain("    library.test.ts:5:6\n    vitest/unexpected-test");
});
