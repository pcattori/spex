#!/usr/bin/env node
// Usage, from a package with a `spex.config.ts` or any directory inside it:
//
//   spex [terms] [capabilities] [limits] [--format json|md] [--root <dir>]
//
// Prints the named sections of the package's spec, or every section it
// configures, as JSON or as Markdown in the spec skill's format.
import { existsSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import type { Adapter, Config, Spec } from "./core/model.ts";
import { render } from "./markdown.ts";

const sections = ["terms", "capabilities", "limits"];

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    format: { type: "string", default: "json" },
    root: { type: "string" },
  },
});
if (values.format !== "json" && values.format !== "md") {
  throw new Error(`Unknown format "${values.format}". Use json or md.`);
}
const unknown = positionals.filter((section) => !sections.includes(section));
if (unknown.length > 0) {
  throw new Error(`Unknown section "${unknown.join('", "')}". Use ${sections.join(", ")}.`);
}

const start = path.resolve(process.env["INIT_CWD"] ?? process.cwd(), values.root ?? ".");
let root = start;
while (!existsSync(path.join(root, "spex.config.ts"))) {
  if (root === path.dirname(root)) {
    throw new Error(`No spex.config.ts in ${start} or a directory above it.`);
  }
  root = path.dirname(root);
}
const loaded: unknown = await import(pathToFileURL(path.join(root, "spex.config.ts")).href);
if (!isConfigModule(loaded)) {
  throw new Error(`${root}/spex.config.ts must export its config as the default.`);
}
const config = loaded.default;

function isConfigModule(module: unknown): module is { default: Config } {
  return (
    typeof module === "object" &&
    module !== null &&
    "default" in module &&
    typeof module.default === "object" &&
    module.default !== null
  );
}

function read<T>(section: string, adapter: Adapter<T> | undefined): T | Promise<T> | undefined {
  if (positionals.length > 0 && !positionals.includes(section)) {
    return undefined;
  }
  if (!adapter && positionals.length > 0) {
    throw new Error(`${root}/spex.config.ts has no ${section} adapter.`);
  }
  return adapter?.(root);
}

// Every adapter starts in the same tick, so the Vitest ones share a collection.
const [terms, capabilities, limits] = await Promise.all([
  read("terms", config.terms),
  read("capabilities", config.capabilities),
  read("limits", config.limits),
]);
const spec: Spec = {
  ...(terms && { terms }),
  ...(capabilities && { capabilities }),
  ...(limits && { limits }),
};
console.log(values.format === "md" ? render(spec) : JSON.stringify(spec, null, 2));
