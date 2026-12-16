import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";

import type { TestCase, TestModule, TestSuite } from "vitest/node";

import type {
  PluginContext,
  Example,
  Location,
  Rule,
  Section,
  Plugin,
  Spec,
} from "./core/model.ts";
import {
  declarationType,
  matches,
  parse,
  spexTags,
  type Doc,
  type FileOptions,
} from "./core/source.ts";

interface Node {
  name: string;
  doc: Doc | undefined;
  todo: boolean;
  skipped: boolean;
  location: Location;
  /** Undefined for a test. */
  children: Node[] | undefined;
}

export default function vitest(options: FileOptions): Plugin {
  return {
    sections: ["policies", "capabilities", "outOfScope"],
    async read(root, context, selected) {
      const files = matches(root, options);
      const modules = await collect(root, files);
      const spec: Spec = {};
      for (const file of files) {
        const nodes = modules.get(file);
        if (!nodes)
          throw Object.assign(new Error("Vitest did not collect this file."), { path: file });
        for (const node of nodes) readDeclaration(node, spec, context, selected);
      }
      return spec;
    },
  };
}

function readDeclaration(
  node: Node,
  spec: Spec,
  context: PluginContext,
  selected: readonly Section[],
) {
  const type = declarationType(node.doc, context, node.location);
  if (!type || !node.doc) {
    for (const child of node.children ?? []) readDeclaration(child, spec, context, selected);
    return;
  }
  if (type === "term") {
    context.report({
      code: "spex/unexpected-tag",
      message: "Unexpected @spex term on a Vitest task.",
      location: node.location,
    });
    return;
  }
  if (type === "capability") {
    if (!selected.includes("capabilities")) return;
    if (!node.children) {
      context.report({
        code: "vitest/unexpected-test",
        message: "A capability must be a suite.",
        location: node.location,
      });
      return;
    }
    const capability = {
      name: node.name,
      ...spexTags(node.doc, context, node.location, type),
      ...description(node.doc),
      rules: node.children.map((child) => rule(child, context)),
    };
    locate(context, node, capability);
    (spec.capabilities ??= []).push(capability);
  } else {
    const section = type === "policy" ? "policies" : "outOfScope";
    if (!selected.includes(section)) return;
    (spec[section] ??= []).push(rule(node, context, type));
  }
  context.declare?.(node.location.file, {
    type,
    name: node.name,
    line: node.location.line,
    hash: node.doc.hash(),
  });
}

/**
 * Collects test files without running any test, as trees of suites and tests
 * with the TSDoc written above each.
 */
async function collect(root: string, files: string[]): Promise<Map<string, Node[]>> {
  // The project's own Vitest, so its test files register with the runner that collects them.
  const vitest: typeof import("vitest/node") = await import(
    pathToFileURL(createRequire(path.join(root, "package.json")).resolve("vitest/node")).href
  );
  const collector = await vitest.createVitest({
    root,
    watch: false,
    reporters: [],
    includeTaskLocation: true,
  });
  try {
    const { testModules, unhandledErrors } = await collector.collect(files, { staticParse: false });
    if (unhandledErrors.length) throw new Error(unhandledErrors.map(String).join("; "));
    return new Map(testModules.map((module) => [module.moduleId, nodes(module)]));
  } finally {
    await collector.close();
  }
}

function nodes(module: TestModule): Node[] {
  const errors = module.errors();
  if (errors.length > 0) {
    throw Object.assign(new Error(errors.map((error) => error.message).join("; ")), {
      path: module.moduleId,
    });
  }
  const source = parse(module.moduleId);
  function node(task: TestCase | TestSuite): Node {
    const statement = task.location && source.statementAt(task.location.line, task.location.column);
    return {
      name: task.name,
      doc: statement === undefined ? undefined : source.docAt(statement),
      todo: task.options.mode === "todo",
      skipped: task.options.mode === "skip",
      location: {
        file: module.moduleId,
        line: task.location?.line ?? 1,
        column: task.location?.column ?? 1,
      },
      children: task.type === "suite" ? task.children.array().map(node) : undefined,
    };
  }
  return module.children.array().map(node);
}

function locate(context: PluginContext, node: Node, item: object) {
  context.locate(item, node.location);
  if (node.skipped && !node.children?.length) {
    context.report({
      code: "vitest/skipped",
      message: `"${node.name}" is skipped. Use todo for pending behavior.`,
      location: node.location,
    });
  }
}

function rule(
  node: Node,
  context: PluginContext,
  kind: "capability rule" | "policy" | "outOfScope" = "capability rule",
): Rule {
  const rule: Rule = {
    name: node.name,
    ...spexTags(node.doc, context, node.location, kind),
    ...description(node.doc),
    ...(node.todo && { todo: true }),
    examples: [],
  };
  locate(context, node, rule);
  for (const child of node.children ?? []) {
    if (child.children) {
      context.report({
        code: "vitest/unexpected-suite",
        message: `Expected an example, found suite "${child.name}".`,
        location: child.location,
      });
      continue;
    }
    const example: Example = {
      name: child.name,
      ...spexTags(child.doc, context, child.location, "example"),
      ...(child.todo && { todo: true }),
    };
    locate(context, child, example);
    rule.examples.push(example);
  }
  return rule;
}

function description(doc: Doc | undefined): { description?: string } {
  return doc?.description ? { description: doc.description } : {};
}
