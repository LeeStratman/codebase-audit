// Neutral rule set the audit applies to every target's JS/TS. Correctness,
// suggestion and security (eslint-plugin-security) rules only: no style or
// formatting rules, so every contributor is measured against the same rules
// whatever a repo's own style config says.
import js from "@eslint/js";
import globals from "globals";
import react from "eslint-plugin-react";
import security from "eslint-plugin-security";
import tseslint from "typescript-eslint";

export default [
  { ignores: ["**/node_modules/**", "**/vendor/**", "**/build/**", "**/dist/**", "**/public/**/*.min.js", "**/*.min.js"] },
  {
    files: ["**/*.{js,jsx,mjs,cjs,ts,tsx}"],
    ...js.configs.recommended,
    languageOptions: {
      ecmaVersion: "latest",
      sourceType: "module",
      parserOptions: { ecmaFeatures: { jsx: true } },
      globals: { ...globals.browser, ...globals.node, ...globals.jest, jQuery: "readonly", wp: "readonly", $: "readonly" },
    },
  },
  ...tseslint.configs.recommended.map((c) => ({ ...c, files: ["**/*.{ts,tsx}"] })),
  {
    files: ["**/*.{jsx,tsx,js}"],
    ...react.configs.flat.recommended,
    settings: { react: { version: "18.0" } },
  },
  react.configs.flat["jsx-runtime"],
  { files: ["**/*.{js,jsx,mjs,cjs,ts,tsx}"], ...security.configs.recommended },
  {
    rules: {
      // Type annotations of props are a convention, not a defect, and missing
      // ones would swamp the count in untyped React code.
      "react/prop-types": "off",
      // Flags every obj[variable] lookup; nearly all are ordinary property
      // access, so it would bury the real security findings.
      "security/detect-object-injection": "off",
    },
    linterOptions: { reportUnusedDisableDirectives: "off" },
  },
];
