import js from "@eslint/js";
import globals from "globals";
import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: ["dist/", "console/dist/", "coverage/", "node_modules/", "state/", "runs/"] },
  js.configs.recommended,
  ...tseslint.configs.strict,
  {
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: "module",
      globals: globals.node,
    },
    rules: {
      "@typescript-eslint/consistent-type-imports": "error",
      // Child-process fixtures run src and test/fixtures through Node's type stripping, which accepts only
      // erasable TypeScript: no parameter properties, enums, namespaces or `import x = require()`.
      "@typescript-eslint/parameter-properties": ["error", { prefer: "class-property" }],
      "no-restricted-syntax": [
        "error",
        { selector: "TSEnumDeclaration", message: "Enums are not erasable TypeScript; use a union of literals." },
        { selector: "TSModuleDeclaration[kind!='global']", message: "Namespaces are not erasable TypeScript; use a module." },
        { selector: "TSImportEqualsDeclaration", message: "`import x = require()` is not erasable TypeScript; use import." },
        { selector: "TSExportAssignment", message: "`export =` is not erasable TypeScript; use export." },
      ],
    },
  },
);
