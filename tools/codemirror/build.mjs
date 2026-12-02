// Bundles entry.js into vendor/codemirror-<view version>/codemirror.js, with the licenses beside it.
// The folder is named after the version so the long cache in _headers stays correct.
import { build } from "esbuild";
import { copyFileSync, mkdirSync, readFileSync, readdirSync, writeFileSync, existsSync } from "node:fs";

const version = JSON.parse(readFileSync("node_modules/@codemirror/view/package.json", "utf8")).version;
const out = new URL(`../../vendor/codemirror-${version}/`, import.meta.url);
mkdirSync(out, { recursive: true });

await build({
    entryPoints: ["entry.js"],
    bundle: true,
    format: "esm",
    minify: true,
    target: "es2020",
    legalComments: "none",
    alias: { "@codemirror/lang-javascript": "./no-javascript.js" },
    outfile: new URL("codemirror.js", out).pathname
});

// One LICENSE file listing every bundled package and its license text.
const packages = [];
const walk = (dir) => {
    for (const name of readdirSync(dir)) {
        if (name.startsWith("@")) walk(`${dir}/${name}`);
        else if (existsSync(`${dir}/${name}/package.json`) && name !== "esbuild" && !name.startsWith("@esbuild")) packages.push(`${dir}/${name}`);
    }
};
walk("node_modules");
const notices = packages.sort().map((dir) => {
    const { name, version: v, license } = JSON.parse(readFileSync(`${dir}/package.json`, "utf8"));
    const file = readdirSync(dir).find((f) => /^licen[sc]e/i.test(f));
    return `${name} ${v} (${license})\n\n${file ? readFileSync(`${dir}/${file}`, "utf8").trim() : ""}`;
});
writeFileSync(new URL("LICENSE", out), notices.join("\n\n----------------------------------------\n\n") + "\n");
console.log(`vendor/codemirror-${version}/codemirror.js`);
