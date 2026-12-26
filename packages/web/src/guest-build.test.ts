import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { gzipSync } from "node:zlib";
import manifest from "../package.json";
import { ZH_TW } from "./i18n/zh-tw.ts";

// Count all scripts, including shared chunks and the theme, except the custom part loaded on demand.
test("the published guest page ships alone, with only its own words and no owner routes", async () => {
	expect(manifest.files).toContain("dist-guest");
	const { buildGuest, guestMessages } = await import(
		"../scripts/build-guest.ts"
	);
	const dir = mkdtempSync(join(tmpdir(), "guest-build-"));
	try {
		const files = (await buildGuest(dir)).map((path) => relative(dir, path));
		const text = (file: string) => readFileSync(join(dir, file), "utf8");
		const html = text("index.html");
		expect(files).toContain("theme-init.js");
		expect(html).toContain("/theme-init.js");
		expect(html).not.toMatch(/manifest|serviceWorker/);
		// Static files bypass reader slots. Even with no cache, only a small set is requested.
		expect(files.length).toBeLessThan(10);
		console.info("Guest assets including HTML and custom part:", files.length);
		const page = files.filter(
			(name) => name !== "index.html" && name !== "theme-init.js",
		);
		for (const name of page)
			expect(name).toMatch(/^assets\/[\w.-]+\.(js|css)$/);
		for (const [, path] of html.matchAll(/(?:src|href)="\/(assets\/[^"?]+)"/g))
			expect(files).toContain(path ?? "");
		const linked = [
			...html.matchAll(/<link rel="stylesheet" href="\/([^"]+)"/g),
		].map(([, name]) => name ?? "");
		const styles = linked.map(text).join("\n");
		for (const rule of [
			".guest-ended",
			"-webkit-font-smoothing",
			".space-books",
			".space-part-head",
			".space-custom-kept",
			"--text-base:",
		])
			expect(styles.includes(rule)).toBeTrue();
		expect(linked.toSorted()).toEqual(
			files.filter((file) => file.endsWith(".css")).sort(),
		);
		const custom = files.filter((file) =>
			text(file).includes("no frame was shown to hold in this browser"),
		);
		expect(custom).toHaveLength(1);
		expect(custom[0]).toMatch(/^assets\/chunk-custompart-/);
		expect(html).not.toContain(custom[0] ?? "");
		const first = files.filter((file) => !custom.includes(file));
		const bytes = (suffix: string) =>
			first
				.filter((file) => file.endsWith(suffix))
				.reduce(
					(sum, file) => sum + gzipSync(text(file), { level: 9 }).length,
					0,
				);
		const js = bytes(".js");
		const css = linked.reduce(
			(sum, file) => sum + gzipSync(text(file), { level: 9 }).length,
			0,
		);
		console.info("Guest first load, gzip bytes:", { js, css });
		expect(js).toBeGreaterThan(0);
		expect(css).toBeGreaterThan(0);
		expect(js).toBeLessThanOrEqual(165 * 1024);
		expect(css).toBeLessThanOrEqual(20 * 1024);
		const all = files.map(text).join("\n");
		expect(
			all.match(
				/.{0,45}(?:rooms|approval|coordinator|a knight|the Helper|\/talk|\/plans|\/press|\/shares|\.serviceWorker|WebSocket).{0,45}/gi,
			),
		).toBeNull();
		const allowed = new Set(Object.values(guestMessages));
		const leaks = Object.entries(ZH_TW).filter(
			([key, value]) =>
				!(key in guestMessages) &&
				!allowed.has(value) &&
				all.includes(JSON.stringify(value)),
		);
		expect(leaks).toEqual([]);
		for (const [key, value] of Object.entries(guestMessages)) {
			expect(value).toBeTruthy();
			expect(all.includes(JSON.stringify(key))).toBe(true);
		}
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});
