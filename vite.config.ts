import { defineConfig } from "vite-plus";

export default defineConfig({
  fmt: {
    sortImports: true,
  },
  lint: {
    options: { typeAware: true, typeCheck: true },
  },
  pack: {
    entry: ["src/index.ts", "src/markdown.ts", "src/typescript.ts", "src/vitest.ts", "src/cli.ts"],
    dts: true,
  },
  run: {
    tasks: {
      build: { command: "vp pack" },
      check: { command: "vp check" },
      fmt: { command: "vp fmt", cache: false },
      test: { command: "vp test run --passWithNoTests" },
    },
  },
});
