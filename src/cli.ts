#!/usr/bin/env node
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Struct from "effect/Struct";

import { collect, validate, type CheckedSpec } from "./core/check.ts";
import { diff } from "./core/diff.ts";
import { Config, type Diagnostic, type Spec } from "./core/model.ts";
import { formatDiagnostics, formatError } from "./diagnostics.ts";
import { render, renderDiff } from "./markdown.ts";

const sections = Struct.keys(Config.fields);
const decodeConfig = Schema.decodeUnknownResult(Schema.Struct({ default: Config }));
const isFileList = Schema.is(Schema.Array(Schema.NonEmptyString));
const cwd = process.env["INIT_CWD"] ?? process.cwd();

function displayPath(file: string) {
  return path.relative(cwd, file) || ".";
}

function report(diagnostics: Diagnostic[], file: string) {
  console.error(formatDiagnostics(diagnostics, file, cwd));
  process.exitCode = 1;
}

function sourceFiles(config: Config, root: string): string[] {
  const paths = new Set<string>();
  for (const section of Struct.keys(config)) {
    const files = config[section]?.files;
    if (files === undefined) continue;
    if (!isFileList(files)) throw new Error(`${section}.files must be an array of nonempty paths.`);
    for (const file of files) {
      paths.add(path.relative(root, path.resolve(root, file)).replaceAll(path.sep, "/"));
    }
  }
  return [...paths].sort();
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
       spex files [options]                 List sources without reading them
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
  const unknown = requested.filter((section) => !Object.hasOwn(Config.fields, section));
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
  const decoded = decodeConfig(await import(pathToFileURL(file).href));
  if (Result.isFailure(decoded)) {
    throw new Error(`${displayPath(file)}: ${decoded.failure.message}`);
  }
  const config = decoded.success.default;
  const selected = sections.filter((section) =>
    requested.length ? requested.includes(section) : config[section],
  );
  for (const section of selected) {
    if (!config[section]) throw new Error(`${displayPath(file)} has no ${section} adapter.`);
  }
  const adapters = Struct.pick(config, selected);
  if (command === "files") {
    const files = sourceFiles(adapters, root);
    console.log(
      values.format === "md"
        ? files.map((file) => `- \`${file}\``).join("\n")
        : JSON.stringify(files, null, 2),
    );
    return;
  }
  let previous: Spec | undefined;
  if (from) {
    const source = path.resolve(cwd, from);
    const result = baseline(source);
    if (Result.isFailure(result)) return report(result.failure, source);
    previous = requested.length ? Struct.pick(result.success, selected) : result.success;
  }
  const current = await collect(adapters, root);
  if (Result.isFailure(current)) return report(current.failure, file);
  if (command === "check") return;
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
