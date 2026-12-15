# spex

Render, check, and compare specs from the code that defines them.

- **Terms** come from TypeScript types and their TSDoc.
- **Capabilities, rules and limits** come from Vitest suites.

Adapters read each section into one model, which spex prints as JSON or
Markdown.

## Install

**Alpha:** spex is available through [pkg.pr.new](https://pkg.pr.new), not
the npm registry. Its config and output may change between commits. Use
Node.js 22.18+ (22.x) or 24+ to load `spex.config.ts` directly.

```sh
pnpm add -D https://pkg.pr.new/pcattori/spex/@pcattori/spex@main
```

Replace `main` with a PR number or a full commit SHA to try a specific
preview. For capabilities and limits, also install `vitest@^5` in your project.

## Usage

Add a `spex.config.ts` at the root of the package to describe:

```ts
import { defineConfig } from "@pcattori/spex";
import * as typescript from "@pcattori/spex/typescript";
import * as vitest from "@pcattori/spex/vitest";

export default defineConfig({
  terms: typescript.terms("src/domain.ts"),
  capabilities: vitest.capabilities("test/spec/capabilities.test.ts"),
  limits: vitest.limits("test/spec/limits.test.ts"),
});
```

Then, from that package or any directory inside it:

```sh
pnpm exec spex                                        # every section, as JSON
pnpm exec spex --section terms                        # only the terms
pnpm exec spex -s capabilities -s limits --format md   # Markdown
```

Repeat `--section` (or `-s`) to select multiple sections. Omit the flag to
select all configured sections. When reading a spec, spex runs only the
selected adapters, once each, in the usual section order.

`--root <dir>` points spex at another package. It collects test files without
running them, using the package's own Vitest.

For example, given this export in `src/domain.ts`:

```ts
/** A work in the catalog. */
export type Book = { title: string };
```

`pnpm exec spex -s terms --format md` prints:

```md
# Glossary

**Book**: A work in the catalog.
```

## Find the source files

```sh
pnpm exec spex files
pnpm exec spex files -s capabilities -s limits
```

`spex files` lists the sources declared by the selected adapters. It loads
`spex.config.ts` without running the adapters, so it doesn't need to read the
source files or start Vitest. Paths are relative to the directory containing
the config, even when you run spex from a subdirectory or use `--root`.

For the config above, the second command prints:

```json
["test/spec/capabilities.test.ts", "test/spec/limits.test.ts"]
```

The list is sorted. A file shared by several sections appears only once.
Use `--format md` for a Markdown list.

**Custom adapters** can declare a `files` array on the adapter function:

```ts
export default defineConfig({
  terms: Object.assign(readTerms, { files: ["books.ts", "loans.ts"] }),
});
```

Adapters without a `files` declaration contribute no paths. Spex doesn't
follow imports or include test helpers unless an adapter lists them.

## TSDoc tags

Write a `/** ... */` comment directly above the export, suite, or test.
Put prose first, then each tag on its own line. The prose defines a term or
describes a capability, rule, or limit.

| Tag          | Where                                     | Purpose                                    |
| ------------ | ----------------------------------------- | ------------------------------------------ |
| `@spexName`  | Term                                      | Override the name derived from the export. |
| `@spexAvoid` | Term                                      | List competing names to avoid.             |
| `@spexUntil` | Limit                                     | State when the limit can be lifted.        |
| `@spexKey`   | Term, capability, rule, example, or limit | Match the item across renames.             |

Unknown or misplaced `@spex` tags fail validation. Spex ignores other tags.

## Check a spec

```sh
pnpm exec spex check
pnpm exec spex check -s terms
```

`check` is silent on success. Printing, checking, and comparing a spec all
validate the selected sections first. Errors go to stderr with a diagnostic
code and a source location when available. An invalid spec exits with status 1.

- **Core checks** apply to every adapter and to saved JSON. Names and matching
  keys must each be nonblank and unique among siblings. Terms need definitions,
  capabilities need rules, and only limits can have an `until` condition.
- **TypeScript** expects named types, interfaces, or individual `const` exports.
  Document a schema and its same-named type once, on either declaration.
- **Vitest** reports tests outside a capability, suites where examples belong,
  and skipped tasks. Use `todo` for pending behavior. A rule can be a single
  test or a suite of examples. Each `test.each` row is a separate rule directly
  under a capability, or an example inside a rule suite.

Custom adapters can use the optional second argument to `report` a diagnostic
or `locate` a returned item. Locations stay out of the JSON:

```ts
export default defineConfig({
  terms(root, context) {
    const term = { name: "Book", definition: "A work in the catalog." };
    context?.locate(term, { file: `${root}/catalog.txt`, line: 1, column: 1 });
    return [term];
  },
});
```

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
it("A loan lasts three weeks", checkLoanDuration);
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
