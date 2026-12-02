// Bundles entry.js into vendor/codemirror-<hash>/codemirror.js, with the licenses beside it, and points
// js/codemirror.js at it. The folder is named after a hash of the bundle: /vendor/* is cached for a
// year (see _headers), so any change to the bundle must get a new path. js/codemirror.js is not cached
// that way, so pages and tests always import the current bundle through it.
import { build } from "esbuild";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";

const vendor = new URL("../../vendor/", import.meta.url);

const { outputFiles: [bundle] } = await build({
    entryPoints: ["entry.js"],
    bundle: true,
    format: "esm",
    minify: true,
    target: "es2020",
    legalComments: "none",
    alias: { "@codemirror/lang-javascript": "./no-javascript.js" },
    write: false,
    outfile: "codemirror.js"
});
const name = `codemirror-${createHash("sha256").update(bundle.contents).digest("hex").slice(0, 10)}`;

// Only the current bundle stays in vendor/.
for (const old of readdirSync(vendor)) if (old.startsWith("codemirror-") && old !== name) rmSync(new URL(old, vendor), { recursive: true });
const out = new URL(`${name}/`, vendor);
mkdirSync(out, { recursive: true });
writeFileSync(new URL("codemirror.js", out), bundle.contents);

// One LICENSE file with every installed package and its license text.
const packages = [];
const walk = (dir) => {
    for (const entry of readdirSync(dir)) {
        if (entry.startsWith("@")) walk(`${dir}/${entry}`);
        else if (existsSync(`${dir}/${entry}/package.json`) && entry !== "esbuild" && !dir.endsWith("@esbuild")) packages.push(`${dir}/${entry}`);
    }
};
walk("node_modules");
const notices = packages.sort().map((dir) => {
    const { name: pkg, version, license } = JSON.parse(readFileSync(`${dir}/package.json`, "utf8"));
    const file = readdirSync(dir).find((f) => /^licen[sc]e/i.test(f));
    return `${pkg} ${version} (${license})\n\n${file ? readFileSync(`${dir}/${file}`, "utf8").trim() : ""}`;
});
writeFileSync(new URL("LICENSE", out), notices.join("\n\n----------------------------------------\n\n") + "\n");

writeFileSync(new URL("../../js/codemirror.js", import.meta.url),
    `// Written by tools/codemirror/build.mjs: the current CodeMirror bundle. Do not edit by hand.\nexport * from "../vendor/${name}/codemirror.js";\n`);
console.log(`vendor/${name}/codemirror.js`);
