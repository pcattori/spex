import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";

import type { TestCase, TestModule, TestSuite } from "vitest/node";

import type { Adapter, Capability, Rule } from "./core/model.ts";
import { parse, type Doc } from "./core/source.ts";

interface Node {
  name: string;
  doc: Doc | undefined;
  todo: boolean;
  each: boolean;
  /** Undefined for a test. */
  children: Node[] | undefined;
}

const limitsSuite = /^limits$/iu;

/**
 * Each top-level suite is a capability. A suite inside it is a rule whose tests
 * are its examples; a test inside it is a rule with no examples.
 */
export function capabilities(file: string): Adapter<Capability[]> {
  return async (root) => {
    const result: Capability[] = [];
    for (const node of unwrap(await tree(root, file))) {
      if (node.children && !limitsSuite.test(node.name)) {
        result.push({ name: node.name, ...description(node.doc), rules: rules(node.children) });
      }
    }
    return result;
  };
}

/** Each top-level suite or test is a limit, shaped like a rule. */
export function limits(file: string): Adapter<Rule[]> {
  return async (root) => {
    const top = unwrap(await tree(root, file));
    return rules(top.find((node) => limitsSuite.test(node.name))?.children ?? top);
  };
}

const batches = new Map<string, { files: Set<string>; trees: Promise<Map<string, Node[]>> }>();

// Starting Vitest is the slow part, so files asked for in the same tick are collected together.
function tree(root: string, file: string): Promise<Node[]> {
  const absolute = path.resolve(root, file);
  let batch = batches.get(root);
  if (!batch) {
    const files = new Set<string>();
    const trees = Promise.resolve().then(() => {
      batches.delete(root);
      return collect(root, [...files]);
    });
    batch = { files, trees };
    batches.set(root, batch);
  }
  batch.files.add(absolute);
  return batch.trees.then((trees) => trees.get(absolute) ?? []);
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
    const { testModules } = await collector.collect(files, { staticParse: false });
    return new Map(testModules.map((module) => [module.moduleId, nodes(module)]));
  } finally {
    await collector.close();
  }
}

function nodes(module: TestModule): Node[] {
  const errors = module.errors();
  if (errors.length > 0) {
    throw new Error(`${module.moduleId}: ${errors.map((error) => error.message).join("; ")}`);
  }
  const source = parse(module.moduleId);
  function node(task: TestCase | TestSuite): Node {
    const statement = task.location && source.statementAt(task.location.line, task.location.column);
    return {
      name: task.name,
      doc: statement === undefined ? undefined : source.docAt(statement),
      todo: task.options.mode === "todo",
      each: task.options.each ?? false,
      children: task.type === "suite" ? task.children.array().map(node) : undefined,
    };
  }
  return module.children.array().map(node);
}

// Older suites wrap every capability and their limits in one suite named for the API.
function unwrap(top: Node[]): Node[] {
  const [only, ...others] = top;
  return only?.children &&
    others.length === 0 &&
    only.children.some((node) => limitsSuite.test(node.name))
    ? only.children
    : top;
}

function rules(children: Node[]): Rule[] {
  const result: Rule[] = [];
  for (const node of children) {
    const until = node.doc?.tags.get("until");
    const common = { ...description(node.doc), ...(until === undefined ? {} : { until }) };
    if (node.children) {
      result.push({
        name: node.name,
        ...common,
        examples: node.children.map((example) => ({
          name: example.name,
          ...(example.todo ? { todo: true } : {}),
        })),
      });
      continue;
    }
    // Older suites parameterize a rule's test, naming each case in a trailing parenthetical.
    const legacy = node.each ? /^(.*) \((.*)\)$/u.exec(node.name) : null;
    if (legacy) {
      const [, name = "", example = ""] = legacy;
      const last = result.at(-1);
      if (last?.name === name) {
        last.examples.push({ name: example });
      } else {
        result.push({ name, ...common, examples: [{ name: example }] });
      }
      continue;
    }
    result.push({ name: node.name, ...common, examples: [], ...(node.todo ? { todo: true } : {}) });
  }
  return result;
}

function description(doc: Doc | undefined): { description?: string } {
  return doc?.description ? { description: doc.description } : {};
}
