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
      // Ban inline type literals; use named interfaces or types instead.
      "@typescript-eslint/no-type-literal": "error",
    },
  },
);
