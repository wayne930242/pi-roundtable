import { rmSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { THEME_INIT_SCRIPT } from "../src/pwa.ts";
import {
	PARTS,
	RESERVED_IDS,
	ROW_KEYS,
	SERIES_FIELD,
} from "../src/space/catalog.ts";
import { PATHS } from "../web/components/icon-paths.ts";
import { guestMessages } from "./guest-words.ts";

export { guestMessages };

const root = join(import.meta.dir, "..", "web", "guest");
const icons = [
	"back",
	"bell",
	"check",
	"chevron",
	"close",
	"logout",
	"plus",
	"schedules",
] as const;
/** Choose the reading controls before bundling. No application shell or owner registry is reachable. */
const guest: Bun.BunPlugin = {
	name: "shared-space",
	setup(build) {
		// Only the query references of the catalog are used (queriesOf), never its authoring instructions.
		build.onLoad({ filter: /\/space\/catalog\.ts$/ }, () => {
			const parts = Object.fromEntries(
				Object.entries(PARTS).map(([name, part]) => [
					name,
					{
						props: Object.fromEntries(
							Object.entries(part.props).filter(
								([, p]) =>
									p.is === "query" || (p.is === "list" && p.of.is === "query"),
							),
						),
					},
				]),
			);
			return {
				loader: "js",
				contents: `export const PARTS=${JSON.stringify(parts)},SERIES_FIELD=${JSON.stringify(SERIES_FIELD)}, RESERVED_IDS=new Set(${JSON.stringify([...RESERVED_IDS])}), ROW_KEYS=${JSON.stringify(ROW_KEYS)};`,
			};
		});
		build.onLoad({ filter: /\/space\/owner-copy\.ts$/ }, () => ({
			loader: "js",
			contents: "export const ownerCopy=undefined;",
		}));
		build.onResolve({ filter: /\/page-kit\.ts$/ }, () => ({
			path: join(root, "kit.tsx"),
		}));
		build.onLoad({ filter: /\/components\/icon-paths\.ts$/ }, () => ({
			loader: "js",
			contents: `export const PATHS=${JSON.stringify(Object.fromEntries(icons.map((name) => [name, PATHS[name]])))}`,
		}));
		build.onLoad({ filter: /\/i18n\/zh-tw\.ts$/ }, () => ({
			loader: "js",
			contents: "export const ZH_TW=GUEST_MESSAGES;",
		}));
	},
};
export async function buildGuest(outdir: string) {
	rmSync(outdir, { recursive: true, force: true });
	const result = await Bun.build({
		entrypoints: [join(root, "main.tsx"), join(root, "page.css")],
		outdir: join(outdir, "assets"),
		target: "browser",
		minify: true,
		splitting: true,
		publicPath: "/assets/",
		naming: {
			entry: "[name]-[hash].[ext]",
			chunk: "chunk-[name]-[hash].[ext]",
		},
		define: {
			"process.env.NODE_ENV": '"production"',
			GUEST_MESSAGES: JSON.stringify(guestMessages),
		},
		plugins: [guest],
	});
	const find = (type: string) => {
		const file = result.outputs.find(
			(one) => one.path.endsWith(type) && /\/(?:main|page)-/.test(one.path),
		);
		if (!file)
			throw new Error(
				`Missing guest ${type}: ${result.outputs.map((one) => one.path).join(", ")}`,
			);
		return relative(outdir, file.path);
	};
	const page = join(outdir, "index.html"),
		theme = join(outdir, "theme-init.js");
	writeFileSync(theme, THEME_INIT_SCRIPT);
	writeFileSync(
		page,
		`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><title>Spaces</title><link rel="icon" href="/icons/192.png"><script src="/theme-init.js"></script><link rel="stylesheet" href="/${find(".css")}"><script type="module" src="/${find(".js")}"></script></head><body><div id="guest"></div></body></html>`,
	);
	return [page, theme, ...result.outputs.map((output) => output.path)];
}
