#!/usr/bin/env node
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import * as Schema from "effect/Schema";
import * as Struct from "effect/Struct";

import { collect, validate } from "./core/check.ts";
import { diff } from "./core/diff.ts";
import { Config, type Diagnostic, type Spec } from "./core/model.ts";
import { render, renderDiff } from "./markdown.ts";

const sections = Struct.keys(Config.fields);
const decodeConfig = Schema.decodeUnknownResult(Schema.Struct({ default: Config }));

function report(diagnostics: Diagnostic[], file: string) {
  if (!diagnostics.length) return;
  for (const { location, message, code } of diagnostics) {
    const source = location ? `${location.file}:${location.line}:${location.column}` : file;
    console.error(`${source}: ${message} [${code}]`);
  }
  process.exitCode = 1;
}

function baseline(file: string): Spec | undefined {
  const text = readFileSync(file, "utf8");
  let input: unknown;
  try {
    input = JSON.parse(text);
  } catch (error) {
    throw new Error(`${file}: Invalid JSON: ${String(error)}`);
  }
  const diagnostics = validate(input);
  report(diagnostics, file);
  return diagnostics.length ? undefined : (input as Spec);
}

async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      format: { type: "string", default: "json" },
      root: { type: "string", default: "." },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.help) {
    console.log(`Usage: spex [section ...] [--format json|md] [--root <dir>]
       spex check [section ...] [--root <dir>]
       spex diff <baseline.json> [section ...] [--format json|md] [--root <dir>]

Print, validate, or compare: ${sections.join(", ")}. Defaults to all configured sections.

  --format json|md  Output JSON (default) or Markdown
  --root <dir>      Start looking for spex.config.ts here
  -h, --help        Show this help`);
    return;
  }
  if (values.format !== "json" && values.format !== "md") {
    throw new Error(`Unknown format "${values.format}". Use json or md.`);
  }
  const command =
    positionals[0] === "check" || positionals[0] === "diff" ? positionals.shift() : "print";
  const from = command === "diff" ? positionals.shift() : undefined;
  if (command === "diff" && !from)
    throw new Error("Usage: spex diff <baseline.json> [section ...]");
  const unknown = positionals.filter((section) => !Object.hasOwn(Config.fields, section));
  if (unknown.length > 0) {
    throw new Error(`Unknown section "${unknown.join('", "')}". Use ${sections.join(", ")}.`);
  }

  const cwd = process.env["INIT_CWD"] ?? process.cwd();
  const start = path.resolve(cwd, values.root);
  let root = start;
  while (!existsSync(path.join(root, "spex.config.ts"))) {
    if (root === path.dirname(root)) {
      throw new Error(`No spex.config.ts in ${start} or a directory above it.`);
    }
    root = path.dirname(root);
  }
  const file = path.join(root, "spex.config.ts");
  const decoded = decodeConfig(await import(pathToFileURL(file).href));
  if (decoded._tag === "Failure") {
    throw new Error(`${file}: ${decoded.failure.message}`);
  }
  const config = decoded.success.default;
  const selected = sections.filter((section) =>
    positionals.length ? positionals.includes(section) : config[section],
  );
  for (const section of selected) {
    if (!config[section]) throw new Error(`${file} has no ${section} adapter.`);
  }
  const previous = from ? baseline(path.resolve(cwd, from)) : undefined;
  if (from && !previous) return;
  const { spec, diagnostics } = await collect(Struct.pick(config, selected), root);
  report(diagnostics, file);
  if (diagnostics.length || command === "check") return;
  if (previous) {
    const base = positionals.length ? Struct.pick(previous, selected) : previous;
    const changes = diff(base, spec);
    console.log(values.format === "md" ? renderDiff(changes) : JSON.stringify(changes, null, 2));
    return;
  }
  console.log(values.format === "md" ? render(spec) : JSON.stringify(spec, null, 2));
}

await main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
