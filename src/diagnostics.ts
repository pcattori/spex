import path from "node:path";
import { styleText } from "node:util";

import type { Diagnostic } from "./core/model.ts";

function fieldPath(keys: readonly PropertyKey[]) {
  return keys
    .map((key, index) => {
      if (typeof key === "string" && /^[a-zA-Z_$][\w$]*$/u.test(key))
        return index ? `.${key}` : key;
      return `[${typeof key === "symbol" ? String(key) : JSON.stringify(key)}]`;
    })
    .join("");
}

function style(format: Parameters<typeof styleText>[0], text: string) {
  return styleText(format, text, { stream: process.stderr });
}

function terminalWidth() {
  return process.stderr.isTTY ? process.stderr.columns || 80 : 0;
}

function headline(message: string, columns: number, field = "") {
  const width = columns - 4;
  const lines: string[] = [];
  let available = width - field.length;
  for (let line of message.split("\n")) {
    while (line.length > available) {
      const space = line.lastIndexOf(" ", available);
      if (space <= 0 && available < width) {
        lines.push("");
      } else {
        const split = space > 0 ? space : line.indexOf(" ");
        if (split <= 0) break;
        lines.push(line.slice(0, split));
        line = line.slice(split + 1);
      }
      available = width;
    }
    lines.push(line);
    available = width;
  }
  const prefix = field ? style("bold", field) : "";
  return `  ${style(["bold", "red"], "×")} ${prefix}${lines.join("\n    ")}`;
}

export function formatError(error: unknown, columns = terminalWidth()) {
  const message = error instanceof Error ? error.message : String(error);
  return columns ? `\n${headline(message, columns)}\n` : message;
}

export function formatDiagnostics(
  diagnostics: Diagnostic[],
  file: string,
  cwd: string,
  columns = terminalWidth(),
) {
  const entries = diagnostics.map(({ location, message, code, path: keys }) => {
    const source = location ? path.resolve(path.dirname(file), location.file) : file;
    const label = path.relative(cwd, source) || ".";
    const position = location && "line" in location ? location : undefined;
    return {
      label,
      line: position?.line ?? 0,
      column: position?.column ?? 0,
      reference: position ? `${label}:${position.line}:${position.column}` : label,
      field: keys?.length ? `${fieldPath(keys)}: ` : "",
      message: message.replaceAll(source, () => label),
      code,
    };
  });
  if (!columns) {
    return entries
      .map(({ reference, field, message, code }) => `${reference}: ${field}${message} [${code}]`)
      .join("\n");
  }

  const files = Map.groupBy(entries, (entry) => entry.label);
  const lines = [""];
  for (const group of files.values()) {
    group.sort((left, right) => left.line - right.line || left.column - right.column);
    for (const { reference, field, message, code } of group) {
      const gap = reference.length + code.length + 6 > columns ? "\n    " : "  ";
      lines.push(
        headline(message, columns, field),
        `    ${style("cyan", reference)}${gap}${style("dim", code)}`,
        "",
      );
    }
  }
  const count = `${entries.length} error${entries.length === 1 ? "" : "s"}`;
  const scope = ` in ${files.size} file${files.size === 1 ? "" : "s"}`;
  lines.push(`  ${style(["bold", "red"], count)}${style("dim", scope)}`, "");
  return lines.join("\n");
}
