import js from "@eslint/js";
import tseslint from "typescript-eslint";
import jsdoc from "eslint-plugin-jsdoc";
import prettier from "eslint-config-prettier";

/**
 * Flat ESLint configuration for the package: recommended JS + TypeScript
 * rules, a ban on `throw` statements (use Result monads instead), JSDoc
 * required on all exported members, and Prettier (last, to disable
 * conflicting stylistic rules).
 *
 * @purpose Single source of lint rules so code style and documentation are enforced uniformly.
 */
export default tseslint.config(
  { ignores: ["node_modules/"] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector: "ThrowStatement",
          message:
            "Do not use throw statements; return a Result monad instead to simplify control flow.",
        },
        {
          selector: "TSTypeLiteral",
          message:
            "Do not use inline object types; define a named interface or type alias instead.",
        },
      ],
    },
  },
  {
    // Maintenance scripts run under Node, so their globals are available.
    files: ["scripts/**/*.mjs"],
    languageOptions: {
      globals: {
        process: "readonly",
        console: "readonly",
      },
    },
  },
  {
    plugins: { jsdoc },
    rules: {
      "jsdoc/require-jsdoc": [
        "error",
        {
          // Only exported members need JSDoc; don't flag non-exported functions.
          require: {
            FunctionDeclaration: false,
          },
          // Require JSDoc on every export (functions, classes, types, variables).
          contexts: ["ExportNamedDeclaration", "ExportDefaultDeclaration"],
        },
      ],
      // Register the custom @purpose tag so it isn't flagged as unknown.
      "jsdoc/check-tag-names": ["error", { definedTags: ["purpose"] }],
      // Every exported member's JSDoc must carry a non-empty @purpose tag
      // justifying why the member exists.
      "jsdoc/no-restricted-syntax": [
        "error",
        {
          contexts: [
            "ExportNamedDeclaration",
            "ExportDefaultDeclaration",
          ].flatMap((context) => [
            {
              context,
              comment: "JsdocBlock:not(:has(JsdocTag[tag=purpose]))",
              message:
                "JSDoc must include a @purpose tag justifying this member's existence.",
            },
            {
              context,
              comment:
                "JsdocBlock:has(JsdocTag[tag=purpose]:not(:has(JsdocDescriptionLine)))",
              message: "The @purpose tag must not be empty.",
            },
          ]),
        },
      ],
    },
  },
  prettier,
);
