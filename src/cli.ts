#!/usr/bin/env node
import { existsSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Struct from "effect/Struct";

import { collect, validate, type CheckedSpec } from "./core/check.ts";
import { diff } from "./core/diff.ts";
import { Config, Spec, type Declaration, type Diagnostic, type Files } from "./core/model.ts";
import { formatDiagnostics, formatError } from "./diagnostics.ts";
import { render, renderDiff } from "./markdown.ts";

const sections = Struct.keys(Spec.fields);
const decodeConfig = Schema.decodeUnknownResult(Config, { onExcessProperty: "error" });
const cwd = process.env["INIT_CWD"] ?? process.cwd();

function displayPath(file: string) {
  return path.relative(cwd, file) || ".";
}

function report(diagnostics: Diagnostic[], file: string) {
  console.error(formatDiagnostics(diagnostics, file, cwd));
  process.exitCode = 1;
}

function renderFiles(files: Files) {
  return Object.entries(files)
    .flatMap(([file, entries]) => [
      `- \`${file}\``,
      ...entries.map(({ type, name, line }) => `  - ${line}: ${type} — ${name}`),
    ])
    .join("\n");
}

function baseline(file: string): CheckedSpec {
  const input = Result.try({
    try: (): unknown => JSON.parse(readFileSync(file, "utf8")),
    catch: (error) => [
      {
        code: "spex/invalid-baseline",
        message: error instanceof SyntaxError ? `Invalid JSON: ${error.message}` : String(error),
      },
    ],
  });
  return Result.flatMap(input, validate);
}

async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      section: { type: "string", short: "s", multiple: true },
      format: { type: "string", default: "json" },
      root: { type: "string", default: "." },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.help) {
    console.log(`Usage: spex [options]                       Print the spec
       spex files [options]                 Index annotated declarations by file
       spex check [options]                 Validate the spec
       spex diff <baseline.json> [options]  Compare with a saved spec

Sections: ${sections.join(", ")}. Defaults to all configured sections.

  -s, --section <name>  Read one section. Repeat to select more.
  --format json|md      Output JSON (default) or Markdown
  --root <dir>          Start looking for spex.config.ts here
  -h, --help            Show this help`);
    return;
  }
  if (values.format !== "json" && values.format !== "md") {
    throw new Error(`Unknown format "${values.format}". Use json or md.`);
  }
  const command =
    positionals[0] === "check" || positionals[0] === "diff" || positionals[0] === "files"
      ? positionals.shift()
      : "print";
  const from = command === "diff" ? positionals.shift() : undefined;
  if (command === "diff" && !from) throw new Error("Usage: spex diff <baseline.json> [options]");
  if (positionals.length) {
    throw new Error(
      `Unexpected argument "${positionals[0]}". Use --section <name> to select a section.`,
    );
  }
  const requested = values.section ?? [];
  const unknown = requested.filter((section) => !Object.hasOwn(Spec.fields, section));
  if (unknown.length > 0) {
    throw new Error(`Unknown section "${unknown.join('", "')}". Use ${sections.join(", ")}.`);
  }

  const start = path.resolve(cwd, values.root);
  let root = start;
  while (!existsSync(path.join(root, "spex.config.ts"))) {
    if (root === path.dirname(root)) {
      throw new Error(`No spex.config.ts in ${displayPath(start)} or a directory above it.`);
    }
    root = path.dirname(root);
  }
  const file = path.join(root, "spex.config.ts");
  const decoded = decodeConfig((await import(pathToFileURL(file).href)).default);
  if (Result.isFailure(decoded)) {
    throw new Error(`${displayPath(file)}: ${decoded.failure.message}`);
  }
  const config = decoded.success;
  root = realpathSync(root);
  const available = config.plugins.flatMap((plugin) => plugin.sections);
  const selected = sections.filter((section) =>
    requested.length ? requested.includes(section) : available.includes(section),
  );
  for (const section of selected) {
    if (!available.includes(section))
      throw new Error(`${displayPath(file)} has no plugin for ${section}.`);
  }
  let previous: Spec | undefined;
  if (from) {
    const source = path.resolve(cwd, from);
    const result = baseline(source);
    if (Result.isFailure(result)) return report(result.failure, source);
    previous = requested.length ? Struct.pick(result.success, selected) : result.success;
  }
  const index = new Map<string, Declaration[]>();
  function declare(file: string, declaration: Declaration) {
    const key = path.relative(root, path.resolve(root, file)).replaceAll(path.sep, "/");
    const entries = index.get(key) ?? [];
    entries.push(declaration);
    index.set(key, entries);
  }
  const current = await collect(config, root, selected, command === "files" ? declare : undefined);
  if (Result.isFailure(current)) return report(current.failure, file);
  if (command === "check") return;
  if (command === "files") {
    for (const entries of index.values()) entries.sort((left, right) => left.line - right.line);
    const files = Object.fromEntries(
      [...index].sort(([left], [right]) => left.localeCompare(right)),
    );
    console.log(values.format === "md" ? renderFiles(files) : JSON.stringify(files, null, 2));
    return;
  }
  const spec = current.success;
  if (previous) {
    const changes = diff(previous, spec);
    console.log(values.format === "md" ? renderDiff(changes) : JSON.stringify(changes, null, 2));
    return;
  }
  console.log(values.format === "md" ? render(spec) : JSON.stringify(spec, null, 2));
}

await main().catch((error: unknown) => {
  console.error(formatError(error));
  process.exitCode = 1;
});
