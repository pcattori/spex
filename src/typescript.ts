import type { PluginContext, Plugin, Term } from "./core/model.ts";
import { declarationType, matches, parse, spexTags, type FileOptions } from "./core/source.ts";

export default function typescript(options: FileOptions): Plugin {
  return {
    sections: ["terms"],
    read(root, context) {
      return { terms: matches(root, options).flatMap((file) => readTerms(file, context)) };
    },
  };
}

function readTerms(file: string, context: PluginContext): Term[] {
  const source = parse(file);
  const byIdentifier = new Map<string, Term>();
  for (const node of source.program.body) {
    if (node.type === "ExpressionStatement") continue;
    const doc = source.docAt(node);
    if (!doc) continue;
    const location = source.locationAt(node.start);
    const type = declarationType(doc, context, location);
    if (!type) continue;
    if (type !== "term") {
      context.report({
        code: "spex/unexpected-tag",
        message: `Expected @spex term, got @spex ${type}.`,
        location,
      });
      continue;
    }
    const declaration = node.type === "ExportNamedDeclaration" && node.declaration;
    if (
      declaration &&
      declaration.type === "VariableDeclaration" &&
      declaration.declarations.length > 1
    ) {
      context.report({
        code: "typescript/multiple-declarations",
        message: "Export each term separately so its documentation is unambiguous.",
        location,
      });
      continue;
    }
    const identifier =
      declaration && declaration.type === "VariableDeclaration" && declaration.kind === "const"
        ? declaration.declarations[0]?.id
        : declaration &&
            (declaration.type === "TSTypeAliasDeclaration" ||
              declaration.type === "TSInterfaceDeclaration")
          ? declaration.id
          : undefined;
    if (identifier?.type !== "Identifier") {
      context.report({
        code: "typescript/unsupported-export",
        message: "Expected a named type, interface, or const schema export.",
        location,
      });
      continue;
    }
    if (byIdentifier.has(identifier.name)) {
      context.report({
        code: "typescript/ambiguous-documentation",
        message: `Document only one declaration of "${identifier.name}".`,
        location,
      });
    }
    const term = {
      name: words(identifier.name),
      definition: doc.description ?? "",
      ...spexTags(doc, context, location, "term"),
    };
    context.locate(term, location);
    context.declare?.(file, { type, name: term.name, line: location.line, hash: doc.hash() });
    byIdentifier.set(identifier.name, term);
  }
  return [...byIdentifier.values()];
}

function words(identifier: string): string {
  return identifier.match(/[A-Z]+(?![a-z])|[A-Z]?[a-z]+|\d+/gu)?.join(" ") ?? identifier;
}
