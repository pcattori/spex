# spex

Render, check, and compare specs from the code that defines them.

Use `@spex` to include selected TypeScript exports and Vitest tests. Keep
related tests together, even when they belong to different spec sections.

## Install

**Alpha:** spex is available through [pkg.pr.new](https://pkg.pr.new), not
the npm registry. Its config and output may change between commits. Use
Node.js 22.18+ (22.x) or 24+ to load `spex.config.ts` directly.

```sh
pnpm add -D https://pkg.pr.new/pcattori/spex/@pcattori/spex@main
```

Replace `main` with a PR number or a full commit SHA to try a specific
preview. To read tests, also install `vitest@^5` in your project.

## Configure plugins

Create `spex.config.ts` in the package root:

```ts
import { defineConfig } from "@pcattori/spex";
import typescript from "@pcattori/spex/typescript";
import vitest from "@pcattori/spex/vitest";

export default defineConfig({
  plugins: [typescript({ include: ["src/**/*.ts"] }), vitest({ include: ["test/**/*.test.ts"] })],
});
```

`include` lists paths or globs relative to the config. Each pattern must match
at least one file. A plugin reads each matching file once, even if patterns
overlap. Both plugins can read the same test file: TypeScript finds annotated
exports and Vitest finds annotated suites and tests.

## Declare the spec

Put a `/** ... */` comment directly above each declaration. Write prose first,
then each tag on its own line. For example, in `src/domain.ts`:

```ts
/**
 * A work in the catalog.
 * @spex term
 */
export type Book = { title: string };
```

In `test/spex.test.ts`, use ordinary Vitest suites and tests. Vitest's `it`
works too, but prefer `test`: `it` invites names that continue “it …”, while
spec names should read on their own.

```ts
import { describe, test } from "vitest";

import { checkDuration, checkLimit, checkPrivacy, rejectDigitalLoan } from "./checks";

/** @spex capability */
describe("Borrow a book", () => {
  test("A loan lasts two weeks", checkDuration);
  test.todo("A loan can be renewed once");
  /**
   * Holds count toward the limit.
   * @spexName A reader borrows at most two books
   */
  test.each(["print", "audio"])("reject a third %s book", checkLimit);
});

/** @spex rule */
test("Receipts never show a reader's address", checkPrivacy);

/**
 * The catalog lists digital books, but readers can't borrow them.
 * @spex outOfScope
 * @spexUntil Digital lending launches.
 */
test("Digital loans are rejected", rejectDigitalLoan);
```

| Declaration        | Section        | What to annotate                                                        |
| ------------------ | -------------- | ----------------------------------------------------------------------- |
| `@spex term`       | `terms`        | A named exported type, interface or individual `const` schema.          |
| `@spex rule`       | `rules`        | A test or suite stating a rule that applies across capabilities.        |
| `@spex capability` | `capabilities` | A suite named for a caller's goal. Its children are rules.              |
| `@spex outOfScope` | `outOfScope`   | A test or suite specifying what happens when something isn't supported. |

**Nesting supplies the rest.** A rule or exclusion can be a single test, a
`test.each` whose rows are its examples, or a suite whose tests are examples.
Name a `test.each` rule with `@spexName`, since its title names the rows. Inside
a rule's suite, `test.each` rows are examples too. A capability's rules are
inferred, so annotate only top-level rules with `@spex rule`. Don't annotate
inferred children with `@spex`. Unrelated tests outside annotated suites don't
appear in the spec.

Use `.todo` for pending behavior. On an exclusion, `test.todo("Digital loans
are rejected")` means the rejection isn't built yet, not that digital lending
is planned. `@spexUntil` is optional.

| Metadata     | Where                                  | Purpose                                                  |
| ------------ | -------------------------------------- | -------------------------------------------------------- |
| `@spexName`  | Term, or a rule written as `test.each` | Override the derived name. A `test.each` rule needs one. |
| `@spexAvoid` | Term                                   | List competing names to avoid.                           |
| `@spexUntil` | Exclusion                              | State when the exclusion can be lifted.                  |
| `@spexKey`   | Any item, including rules and examples | Match the item across renames.                           |

## Print and check a spec

Run these from the package or a subdirectory. Use `--root <dir>` to start
looking for the config elsewhere.

```sh
pnpm exec spex                                      # JSON
pnpm exec spex -s rules -s capabilities --format md
pnpm exec spex check
pnpm exec spex check --section terms
```

Repeat `--section` (`-s`) to select sections. Spex runs each relevant plugin
once. It uses the package's Vitest to collect suites without running test bodies.
Selecting only `terms` skips the Vitest plugin entirely.

Every command validates the selected sections. Names and matching keys must be
nonblank and unique among siblings, even across files. Terms need definitions
and capabilities need rules. Annotate just one of a schema and its same-named
type. Use `.todo` instead of skipping spec tests. Unknown or misplaced spex
tags fail validation. `check` is silent on success. Errors go to stderr with a
diagnostic code and a source location when available. Invalid specs exit with 1.

## Find declarations and review source changes

```sh
pnpm exec spex files
pnpm exec spex files -s terms
pnpm exec spex files -s capabilities -s outOfScope --format md
```

`files` runs the selected plugins and groups annotated declarations by
package-relative path, then line number. The second command prints:

```json
{
  "src/domain.ts": [
    {
      "type": "term",
      "name": "Book",
      "line": 5,
      "hash": "fb62be7fe3994ce2c849fa94a35f19728b98ddeb338859a4db3e2015e53ab10f"
    }
  ]
}
```

**Compare hashes, not line numbers.** In CI, save `spex files` on both
revisions. Match entries by `type` and `name` to spot edits even when a
declaration moves. Use `--format md` for a navigation list without hashes.

The SHA-256 hash covers the exact source of the annotated statement, including
inline assertions, nested tests, comments and formatting inside it. It excludes
the leading TSDoc, surrounding code, imports and helper definitions outside
the statement. For a schema with an inferred type, annotate the schema to
track changes to its fields. A changed hash flags source edits for review;
it doesn't tell you whether behavior changed or tests passed.

## Other plugins

For hand-written specs, import `markdown` as the default export from
`@pcattori/spex/markdown`. Add `markdown("spec/glossary.md", "terms")` to
`plugins` to read a glossary. Each call reads one section. Use bold term names for
the glossary, `##` headings for capabilities and bold bullets for rules and
exclusions. Indented prose becomes the rule description.

A custom `Plugin` provides `sections` and `read(root, context, selected)`.
Return a spec containing the selected sections. Use `context.report` for
diagnostics and `context.locate` for source locations. Only plugins that call
`context.declare?.(file, declaration)` contribute entries to `spex files`.
Markdown has no annotated declarations.

## Compare specs

Save the spec before editing, then compare the current package with that file:

```sh
pnpm exec spex > baseline.json
# After making changes:
pnpm exec spex diff baseline.json
pnpm exec spex diff baseline.json -s capabilities --format md
```

In CI, generate the JSON at the base revision and pass it as an artifact to
the job that checks the new revision. Spex doesn't need Git or a second checkout.
Relative baseline paths start in the invocation directory, even with `--root`.

Spex matches items within each parent by `key` when present, otherwise by
`name`. Reordering items or editing only a test body produces no diff.
Moving an item to another parent or changing its matching key produces a
removal and an addition, including any children.

To keep a rule's examples out of the diff when you reword it, give the rule
the same `@spexKey` in both revisions:

```ts
/** @spexKey loan-duration */
test("A loan lasts three weeks", checkLoanDuration);
```

If the baseline said “A loan lasts two weeks”, `--format md` shows:

```diff
@@ capabilities › Borrow › rules › loan-duration @@
- name: A loan lasts two weeks
+ name: A loan lasts three weeks
```

JSON output is an array of changes. Each `path` alternates collection names
and matching keys. Additions include the full `after` item, removals the full
`before` item, and modifications only the fields that changed:

```json
[
  {
    "kind": "modified",
    "path": ["terms", "Book"],
    "before": { "definition": "A work in the catalog." },
    "after": { "definition": "A published work in the catalog." }
  }
]
```

Differences don't fail the command. No changes produces `[]` in JSON or
`No spec changes.` in Markdown. An invalid baseline fails the command.

## Development

```sh
vp install
vp run check   # format, lint, and type-check
vp run test    # run the behavioral tests
vp run build   # build dist/ with vp pack
```

Projects that link to spex use `dist/`, so rebuild after a change, or keep
`vp pack --watch` running.

For each pull request and push to `main`, CI tests a clean install of the
packed CLI on Node.js 22.18, 24 and 26. Once all checks pass, pkg.pr.new
builds a preview package with the commit SHA in its version. The
[GitHub App](https://github.com/apps/pkg-pr-new) must be installed on the
repository to publish previews.

## License

[MIT](LICENSE)
