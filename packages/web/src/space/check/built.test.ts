import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildCheck } from "../../../scripts/build-check.ts";
import { loadAssets } from "../../assets.ts";

describe("what is built for the sealed browser", () => {
	const dir = mkdtempSync(join(tmpdir(), "space-check-built-"));
	const read = (name: string) => readFileSync(join(dir, "check", name), "utf8");
	beforeAll(async () => {
		await buildCheck(join(dir, "check"));
		await Bun.write(join(dir, "index.html"), "<!doctype html>");
	}, 60_000);
	afterAll(() => rmSync(dir, { recursive: true, force: true }));

	test("is one flat folder with the page, its files, and the two scripts of the runner", () => {
		const names = readdirSync(join(dir, "check"));
		expect(names).toContain("index.html");
		expect(names).toContain("run.mjs");
		expect(names).toContain("measure.js");
		const named = [
			...read("index.html").matchAll(/(?:src|href)="\.\/([^"]+)"/g),
		];
		expect(named.length).toBeGreaterThanOrEqual(2);
		for (const [, name = ""] of named) expect(names).toContain(name);
		// The page's policy allows no script in the document itself.
		expect(read("index.html")).not.toMatch(/<script(?![^>]*\ssrc=)/);
	});
	test("the runner needs nothing but Node", () => {
		const named = [
			...read("run.mjs").matchAll(/^import .* from "([^"]+)";$/gm),
		];
		expect(named.length).toBeGreaterThan(0);
		for (const [, from = ""] of named)
			expect(from).toMatch(/^(node:)?[a-z_]+$/);
	});
	test("no host serves any of it", () => {
		expect([...loadAssets(dir).keys()]).toEqual(["index.html"]);
	});
});
