// Builds the console page into dist/, which the published package ships so an operator needs no build step.
// `dist/check/` beside it is for the sealed browser of a host that lets the Helper write code; no host serves it.
import { fileURLToPath } from "node:url";
import { buildCheck } from "./build-check.ts";
import { buildPage } from "./build-page.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
for (const path of [
	...(await buildPage(`${root}dist`)),
	...(await buildCheck(`${root}dist/check`)),
])
	console.log(path.slice(root.length));
