import tseslint from "typescript-eslint";

export default tseslint.config(
  ...tseslint.configs.recommended,
  {
    files: ["**/*.ts"],
    rules: {
      "max-lines": ["warn", { max: 300 }],
      "max-lines-per-function": ["warn", { max: 50 }],
      "no-restricted-syntax": [
        "error",
        { selector: "ThrowStatement", message: "Return an Err instead of throwing." },
        { selector: "TSTypeLiteral", message: "Declare an interface instead of an object type literal." },
      ],
    },
  },
);
