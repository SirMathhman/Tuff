import js from "@eslint/js";
import globals from "globals";
import tseslint from "typescript-eslint";
import eslintPluginJsdoc from "eslint-plugin-jsdoc";
import prettier from "eslint-config-prettier";

export default tseslint.config(
  { ignores: ["dist/", "node_modules/"] },
  {
    extends: [js.configs.recommended, ...tseslint.configs.recommended, prettier],
    files: ["**/*.{ts,mts,cts}"],
    languageOptions: {
      ecmaVersion: 2020,
      globals: globals.node,
    },
    plugins: {
      jsdoc: eslintPluginJsdoc,
    },
    rules: {
      // Require JSDoc on all exported members.
      "jsdoc/require-jsdoc": [
        "error",
        {
          require: {
            ClassDeclaration: true,
            FunctionDeclaration: true,
            MethodDefinition: false,
          },
          contexts: [
            "TSExportAssignment",
            "ExportNamedDeclaration > TSEnumDeclaration",
            "ExportNamedDeclaration > TSInterfaceDeclaration",
            "ExportNamedDeclaration > TSModuleDeclaration",
            "ExportNamedDeclaration > VariableDeclaration",
          ],
        },
      ],
      // Require @param tags for function parameters.
      "jsdoc/require-param": "error",
      // Require @returns tag for functions that return a value.
      "jsdoc/require-returns": "error",
      // Require property documentation in TypeScript interfaces.
      "jsdoc/require-property": "error",
      // Require property descriptions in TypeScript interfaces.
      "jsdoc/require-property-description": "error",
      // Enforce using interfaces instead of type literals for object type definitions.
      "@typescript-eslint/consistent-type-definitions": ["error", "interface"],
      // Ban inline type literals (object types in unions, intersections, etc).
      "no-restricted-syntax": [
        "error",
        {
          selector: "TSTypeLiteral",
          message: "Type literals are not allowed. Use named interfaces or types instead.",
        },
        {
          selector: "ClassDeclaration",
          message: "Classes are not allowed. Use functions and closures instead.",
        },
        {
          selector: "ThrowStatement",
          message:
            "'throw' is not allowed. Return a Result for failures, or use assert for internal invariants.",
        },
        {
          selector: "TSInterfaceBody[body.length>10]",
          message:
            "Interfaces may declare at most 10 members. Group related members into their own interface.",
        },
        {
          selector: "TSAsExpression",
          message:
            "Type assertions with 'as' are not allowed. Use a type guard, narrowing, or generics instead.",
        },
      ],
      // Ban the use of 'any' type.
      "@typescript-eslint/no-explicit-any": "error",
      // Enforce size limits to catch structural regressions.
      "max-lines": ["warn", { max: 500, skipBlankLines: true, skipComments: true }],
      "max-lines-per-function": ["warn", { max: 100, skipBlankLines: true, skipComments: true }],
      complexity: ["warn", { max: 20 }],
    },
  },
);
