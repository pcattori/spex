import type { Config } from "./core/model.ts";

export type * from "./core/model.ts";

export function defineConfig(config: Config): Config {
  return config;
}
