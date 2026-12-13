import * as Schema from "effect/Schema";

/** A service's spec, independent of where it was read from or how it's shown. */
export interface Spec {
  terms?: Term[];
  capabilities?: Capability[];
  limits?: Rule[];
}

/** Where each section of a package's spec comes from. */
export const Config = Schema.Struct({
  terms: adapter<Term[]>(),
  capabilities: adapter<Capability[]>(),
  limits: adapter<Rule[]>(),
});

export type Config = typeof Config.Type;

function adapter<T>() {
  return Schema.declare((value): value is Adapter<T> => typeof value === "function", {
    expected: "an adapter function",
  }).pipe(Schema.optionalKey, Schema.mutableKey);
}

/** Reads one section of a spec from the package at `root`. */
export type Adapter<T> = (root: string) => T | Promise<T>;

/** A domain concept with a canonical name and precise meaning. */
export interface Term {
  name: string;
  definition: string;
  avoid?: string;
}

/** A coherent thing a caller can accomplish. */
export interface Capability {
  name: string;
  description?: string;
  rules: Rule[];
}

/** A guarantee or constraint within a capability, or a limit on the contract. */
export interface Rule {
  name: string;
  description?: string;
  examples: Example[];
  /** Specified but not built yet. */
  todo?: true;
  /** For a limit, the condition that lifts it. */
  until?: string;
}

/** Concrete preconditions, an action, and its expected outcome. */
export interface Example {
  name: string;
  todo?: true;
}
