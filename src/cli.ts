#!/usr/bin/env node
import { existsSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import * as Schema from "effect/Schema";
import * as Struct from "effect/Struct";

import { Config, type Spec } from "./core/model.ts";
import { render } from "./markdown.ts";

const sections = Struct.keys(Config.fields);
const decodeConfig = Schema.decodeUnknownResult(Schema.Struct({ default: Config }));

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

Print any of: ${sections.join(", ")}. Defaults to all configured sections.

  --format json|md  Output JSON (default) or Markdown
  --root <dir>      Start looking for spex.config.ts here
  -h, --help        Show this help`);
    return;
  }
  if (values.format !== "json" && values.format !== "md") {
    throw new Error(`Unknown format "${values.format}". Use json or md.`);
  }
  const unknown = positionals.filter((section) => !Object.hasOwn(Config.fields, section));
  if (unknown.length > 0) {
    throw new Error(`Unknown section "${unknown.join('", "')}". Use ${sections.join(", ")}.`);
  }

  const start = path.resolve(process.env["INIT_CWD"] ?? process.cwd(), values.root);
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
  const adapters = selected.map((section) => {
    const adapter = config[section];
    if (!adapter) throw new Error(`${file} has no ${section} adapter.`);
    return { section, adapter };
  });
  const entries = await Promise.all(
    adapters.map(async ({ section, adapter }) => [section, await adapter(root)] as const),
  );
  const spec: Spec = Object.fromEntries(entries);
  console.log(values.format === "md" ? render(spec) : JSON.stringify(spec, null, 2));
}

await main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
