import js from "@eslint/js";
import tseslint from "typescript-eslint";
import jsdoc from "eslint-plugin-jsdoc";
import prettier from "eslint-config-prettier";

/**
 * A local ESLint plugin providing the `max-content-lines` rule: a file may
 * contain at most 1000 lines that carry at least one token. Blank lines and
 * comment-only lines (including lines inside block comments) never carry a
 * token, so they do not count toward the limit.
 *
 * @purpose Enforces a per-file size ceiling measured in real content, not raw line count.
 */
const maxContentLinesPlugin = {
  rules: {
    "max-content-lines": {
      meta: {
        type: "problem",
        docs: {
          description:
            "Limit the number of lines that contain at least one token to 1000.",
        },
        schema: [
          {
            type: "object",
            properties: {
              max: { type: "integer", minimum: 1 },
            },
            additionalProperties: false,
          },
        ],
      },
      create(context) {
        const max = context.options[0]?.max ?? 1000;
        return {
          Program(node) {
            const lines = new Set();
            for (const token of context.sourceCode.getTokens(node)) {
              lines.add(token.loc.start.line);
            }
            if (lines.size > max) {
              context.report({
                node,
                message: `File has ${lines.size} content lines; the maximum is ${max} (comments and blank lines do not count).`,
              });
            }
          },
        };
      },
    },
  },
};

/**
 * Flat ESLint configuration for the package: recommended JS + TypeScript
 * rules, a ban on `throw` statements (use Result monads instead), JSDoc
 * required on all exported members, a 1000-content-line-per-file limit
 * (comments and whitespace excluded), and Prettier (last, to disable
 * conflicting stylistic rules).
 *
 * @purpose Single source of lint rules so code style and documentation are enforced uniformly.
 */
export default tseslint.config(
  { ignores: ["node_modules/"] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    plugins: { local: maxContentLinesPlugin },
    rules: {
      "local/max-content-lines": ["error", { max: 1000 }],
    },
  },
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
