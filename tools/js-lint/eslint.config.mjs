// Neutral rule set the audit applies to every target's JS/TS. Correctness,
// suggestion and security (eslint-plugin-security) rules only: no style or
// formatting rules, so every contributor is measured against the same rules
// whatever a repo's own style config says.
import js from "@eslint/js";
import globals from "globals";
import react from "eslint-plugin-react";
import reactHooks from "eslint-plugin-react-hooks";
import security from "eslint-plugin-security";
import tseslint from "typescript-eslint";

// eslint-plugin-react-hooks 4.x (the newest release in the offline npm cache)
// still calls context.getSource() and context.getScope(), which ESLint 9
// removed. This puts them back, as @eslint/compat's fixupPluginRules would.
function withLegacyContext(plugin) {
  const rules = Object.fromEntries(Object.entries(plugin.rules).map(([name, rule]) => [name, {
    ...rule,
    create(context) {
      let current = null;
      const legacy = Object.create(context, {
        getSource: { value: (node) => context.sourceCode.getText(node) },
        getScope: { value: () => context.sourceCode.getScope(current) },
      });
      const listeners = rule.create(legacy);
      return Object.fromEntries(Object.entries(listeners).map(([sel, fn]) => [sel, (node, ...rest) => {
        if (node?.type) current = node;
        return fn(node, ...rest);
      }]));
    },
  }]));
  return { ...plugin, rules };
}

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
  {
    // 4.x has no flat config, so its two rules are wired in by hand.
    files: ["**/*.{js,jsx,mjs,cjs,ts,tsx}"],
    plugins: { "react-hooks": withLegacyContext(reactHooks) },
    rules: { "react-hooks/rules-of-hooks": "error", "react-hooks/exhaustive-deps": "warn" },
  },
  { files: ["**/*.{js,jsx,mjs,cjs,ts,tsx}"], ...security.configs.recommended },
  {
    rules: {
      // Type annotations of props are a convention, not a defect, and missing
      // ones would swamp the count in untyped React code.
      "react/prop-types": "off",
      // Flags every obj[variable] lookup; nearly all are ordinary property
      // access, so it would bury the real security findings.
      "security/detect-object-injection": "off",
      // Flags every fs call whose path is a variable, which is how any Node
      // CLI or server reads and writes files; real path traversal is left to semgrep.
      "security/detect-non-literal-fs-filename": "off",
    },
    linterOptions: { reportUnusedDisableDirectives: "off" },
  },
];
