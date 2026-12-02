// @ts-check
import eslint from "@eslint/js";
import tseslint from "typescript-eslint";
import importX from "eslint-plugin-import-x";
import { createTypeScriptImportResolver } from "eslint-import-resolver-typescript";

// The layers of src/. Each stage may import only the layers below it, and shared/ imports no stage.
const layers = [
  { target: "./src/shared", from: ["./src/tokenize", "./src/parse", "./src/check", "./src/evaluate", "./src/index.ts"] },
  { target: "./src/tokenize", from: ["./src/parse", "./src/check", "./src/evaluate", "./src/index.ts"] },
  { target: "./src/parse", from: ["./src/check", "./src/evaluate", "./src/index.ts"] },
  { target: "./src/check", from: ["./src/parse", "./src/evaluate", "./src/index.ts"] },
  { target: "./src/evaluate", from: ["./src/parse", "./src/check", "./src/index.ts"] },
];

export default tseslint.config(
  {
    ignores: ["node_modules/", "dist/", "out/", "coverage/"],
  },
  eslint.configs.recommended,
  tseslint.configs.recommended,
  {
    files: ["**/*.ts"],
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    plugins: {
      "import-x": importX,
    },
    settings: {
      "import-x/extensions": [".ts", ".js"],
      "import-x/resolver-next": [createTypeScriptImportResolver({ project: "tsconfig.json" })],
    },
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector: "ThrowStatement",
          message: "Use a Result instead.",
        },
      ],
      "max-lines": ["warn", 1500],
      "max-lines-per-function": ["warn", 150],
      complexity: ["warn", 25],
      "import-x/no-cycle": ["error", { maxDepth: Infinity }],
      "import-x/no-restricted-paths": ["error", { zones: layers }],
    },
  },
);
