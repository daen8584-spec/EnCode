// ESLint for the whole project: `npm run lint`. Recommended rules only; formatting is not checked.
import js from "@eslint/js";
import { defineConfig, globalIgnores } from "eslint/config";
import globals from "globals";

export default defineConfig([
    // Vendored libraries, and files written by a build or by the tests.
    globalIgnores(["vendor/", "js/codemirror.js", "tests/tour-shots/"]),
    {
        files: ["**/*.{js,mjs}"],
        plugins: { js },
        extends: ["js/recommended"],
        languageOptions: { ecmaVersion: "latest", sourceType: "module" }
    },
    // The site runs in the browser. Skulpt, loaded by js/python.js, defines Sk.
    {
        files: ["js/**/*.js"],
        languageOptions: { globals: { ...globals.browser, Sk: "readonly" } }
    },
    // Tests and tools run in Node, and the tests also pass functions to the browser to run there.
    {
        files: ["tests/**/*.mjs", "tools/**/*.{js,mjs}", "eslint.config.js"],
        languageOptions: { globals: { ...globals.node, ...globals.browser } }
    }
]);
