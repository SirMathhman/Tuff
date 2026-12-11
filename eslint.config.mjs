import eslint from "@eslint/js";
import tseslint from "typescript-eslint";

// null is banned as a type; it remains permitted as a value.
const banNullType = {
  meta: {
    type: "problem",
    docs: {
      description: "Ban null as a type; null remains permitted as a value",
    },
    schema: [],
    messages: {
      banned:
        "null is banned as a type — use undefined; null remains permitted as a value.",
    },
  },
  create(context) {
    return {
      TSNullKeyword(node) {
        context.report({ node, messageId: "banned" });
      },
    };
  },
};

// Every exported member must carry a JSDoc comment documenting it.
const requireJsdocOnExport = {
  meta: {
    type: "suggestion",
    docs: {
      description: "Require JSDoc comments on exported members",
    },
    schema: [],
    messages: {
      missingJsdoc:
        "Exported member '{{name}}' is missing a JSDoc comment (/** ... */).",
    },
  },
  create(context) {
    const sourceCode = context.sourceCode;

    function hasJsdoc(node) {
      return sourceCode
        .getCommentsBefore(node)
        .some(
          (comment) =>
            comment.type === "Block" && comment.value.startsWith("*"),
        );
    }

    function nameOf(declaration) {
      if (
        declaration.type === "FunctionDeclaration" ||
        declaration.type === "TSInterfaceDeclaration" ||
        declaration.type === "TSTypeAliasDeclaration"
      ) {
        return declaration.id?.name ?? "anonymous";
      }
      if (declaration.type === "VariableDeclaration") {
        const first = declaration.declarations[0];
        return first?.id?.name ?? "anonymous";
      }
      return undefined;
    }

    return {
      ExportNamedDeclaration(node) {
        const declaration = node.declaration;
        if (declaration === null || declaration === undefined) return;
        const name = nameOf(declaration);
        if (name === undefined) return;
        if (hasJsdoc(node) || hasJsdoc(declaration)) return;
        context.report({
          node: declaration,
          messageId: "missingJsdoc",
          data: { name: name },
        });
      },
    };
  },
};

export default tseslint.config(
  {
    ignores: ["node_modules/**", "out/**", "dist/**", "coverage/**"],
  },
  eslint.configs.recommended,
  ...tseslint.configs.recommended,
  {
    plugins: {
      tuff: {
        rules: {
          "require-jsdoc-on-export": requireJsdocOnExport,
          "ban-null-type": banNullType,
        },
      },
    },
    files: ["**/*.ts"],
    rules: {
      // The project's file-size guidelines (ARCHITECTURE.md). Warnings, not
      // errors, so the limits inform decisions without forcing splits.
      "max-lines": [
        "error",
        { max: 1250, skipBlankLines: true, skipComments: true },
      ],
      "max-lines-per-function": [
        "error",
        { max: 1250, skipBlankLines: true, skipComments: true },
      ],
      // Failures are returned as Result values and converted at each
      // module's exported boundary; nothing may throw. Classes are banned:
      // use plain functions and object literals. Inline type literals are
      // banned: declare a named interface instead. Parameters of function
      // declarations, variable-bound functions, and methods carry an
      // explicit type annotation — the generated code is held to the same
      // discipline as the project's source, and the lint gate applies
      // this config to it.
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
        {
          selector: "TSTypeLiteral",
          message:
            "Inline type literals are banned; declare a named interface instead",
        },
        {
          selector:
            ":matches(FunctionDeclaration, FunctionExpression[id], VariableDeclarator > :function, MethodDefinition > FunctionExpression, PropertyDefinition > :function, Property[method=true] > FunctionExpression) > :matches(Identifier, ObjectPattern, ArrayPattern, RestElement).params:not([typeAnnotation])",
          message: "Parameter needs an explicit type annotation.",
        },
      ],
      // Public API surface: every exported member is documented.
      "tuff/require-jsdoc-on-export": "error",
      // Parentheses appear only where the position requires them —
      // the generated code is held to the same discipline as the
      // project's source, and the lint gate applies this config to it.
      "no-extra-parens": "error",
      // null as a type is banned; null as a value is fine.
      "tuff/ban-null-type": "error",
    },
  },
);
