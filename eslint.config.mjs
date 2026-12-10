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
      // The project's file-size guideline (ARCHITECTURE.md). A warning, not
      // an error, so the limit informs decisions without forcing splits.
      "max-lines": [
        "warn",
        { max: 300, skipBlankLines: true, skipComments: true },
      ],
      // Failures are returned as Result values and converted at each
      // module's exported boundary; nothing may throw.
      "no-restricted-syntax": [
        "error",
        {
          selector: "ThrowStatement",
          message:
            "Return a Result error instead of throwing; exceptions must not cross module boundaries",
        },
      ],
    },
  }
);