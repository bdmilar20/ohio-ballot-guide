import js from "@eslint/js";
import globals from "globals";

import noComments from "./eslint/no-comments.mjs";

const STRICT_FILES = [
  "app.js",
  "src/**/*.mjs",
  "e2e/**/*.mjs",
  "eslint.config.mjs",
  "playwright.config.mjs",
  "eslint/**/*.mjs",
];

const FILES_AWAITING_COMMENT_CLEANUP = [
  "scripts/build-refresh-config.mjs",
  "scripts/check-refresh-config.mjs",
  "scripts/project-vtrapp.mjs",
  "scripts/refresh-vtrapp.mjs",
  "scripts/validate-data.mjs",
  "test/ballot-coverage.test.mjs",
  "test/lookup.test.mjs",
  "test/refresh-config-generator.test.mjs",
  "test/refresh-config.test.mjs",
  "test/refresh-vtrapp.test.mjs",
  "test/validation.test.mjs",
  "test/vtrapp-projector.test.mjs",
];

const TIMER_MESSAGE = "Use src/timer.mjs instead of calling setTimeout or setInterval directly.";

export default [
  {
    ignores: [
      "node_modules/**",
      "test-results/**",
      "playwright-report/**",
      ".cache/**",
      ".scratch/**",
      "data/**",
      "config/**",
      "docs/**",
    ],
  },
  {
    files: ["**/*.{js,mjs}"],
    linterOptions: {
      noInlineConfig: true,
    },
    languageOptions: {
      ecmaVersion: "latest",
      sourceType: "module",
    },
    rules: {
      ...js.configs.recommended.rules,
      "no-unused-vars": "error",
    },
  },
  {
    files: [
      "scripts/**/*.mjs",
      "test/**/*.mjs",
      "src/candidate-facts.mjs",
      "eslint.config.mjs",
      "playwright.config.mjs",
      "eslint/**/*.mjs",
    ],
    languageOptions: {
      globals: globals.node,
    },
  },
  {
    files: [
      "app.js",
      "src/lookup.mjs",
      "src/data-rules.mjs",
      "src/exact-ballot.mjs",
      "src/timer.mjs",
    ],
    languageOptions: {
      globals: globals.browser,
    },
  },
  {
    files: ["e2e/**/*.mjs"],
    languageOptions: {
      globals: {
        ...globals.node,
        ...globals.browser,
      },
    },
  },
  {
    files: [...STRICT_FILES, "scripts/**/*.mjs", "test/**/*.mjs"],
    ignores: FILES_AWAITING_COMMENT_CLEANUP,
    plugins: {
      local: {
        rules: {
          "no-comments": noComments,
        },
      },
    },
    rules: {
      "local/no-comments": "error",
    },
  },
  {
    files: STRICT_FILES,
    ignores: ["src/timer.mjs"],
    rules: {
      "no-restricted-globals": [
        "error",
        { name: "setTimeout", message: TIMER_MESSAGE },
        { name: "setInterval", message: TIMER_MESSAGE },
      ],
      "no-restricted-properties": [
        "error",
        { property: "setTimeout", message: TIMER_MESSAGE },
        { property: "setInterval", message: TIMER_MESSAGE },
      ],
      "no-restricted-syntax": [
        "error",
        {
          selector: "MemberExpression[computed=true][property.type='Literal'][property.value=/^set(?:Timeout|Interval)$/]",
          message: TIMER_MESSAGE,
        },
      ],
    },
  },
];
