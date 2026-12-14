# spex

Renders a spec from the code that defines it.

- **Terms** come from TypeScript types and their TSDoc.
- **Capabilities, rules and limits** come from Vitest suites.

Adapters read each section into one model, which spex prints as JSON or
Markdown.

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
pnpm exec spex                                   # every section, as JSON
pnpm exec spex terms                             # only the terms
pnpm exec spex capabilities limits --format md   # Markdown
```

`--root <dir>` points spex at another package. It collects test files without
running them, using the package's own Vitest.

For example, given this export in `src/domain.ts`:

```ts
/** A work in the catalog. */
export type Book = { title: string };
```

`pnpm exec spex terms --format md` prints:

```md
# Glossary

**Book**: A work in the catalog.
```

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
packed CLI on Node.js 22.18, 24 and 26.

## License

[MIT](LICENSE)
