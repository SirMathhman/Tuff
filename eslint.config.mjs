import eslint from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    ignores: ["node_modules/**", "out/**", "dist/**", "coverage/**"],
  },
  eslint.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ["**/*.ts"],
    rules: {
      // The project's file-size guidelines (ARCHITECTURE.md). Warnings, not
      // errors, so the limits inform decisions without forcing splits.
      "max-lines": [
        "warn",
        { max: 500, skipBlankLines: true, skipComments: true },
      ],
      "max-lines-per-function": [
        "warn",
        { max: 100, skipBlankLines: true, skipComments: true },
      ],
      // Failures are returned as Result values and converted at each
      // module's exported boundary; nothing may throw. Classes are banned:
      // use plain functions and object literals.
      "no-restricted-syntax": [
        "error",
        {
          selector: "ThrowStatement",
          message:
            "Return a Result error instead of throwing; exceptions must not cross module boundaries",
        },
        {
          selector: "ClassDeclaration",
          message:
            "Class declarations are banned; use plain functions and object literals",
        },
      ],
    },
  }
);