// @ts-check
import eslint from "@eslint/js";
import tseslint from "typescript-eslint";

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
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector: "ThrowStatement",
          message:
            "What: a throw statement. Why: throw is banned in this project, so failures must not escape as exceptions. How: return a value instead (e.g. Number.NaN for an invalid number). The location is given by the file, line and column ESLint reports above.",
        },
      ],
    },
  },
);
