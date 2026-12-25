import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sealedBrowser } from "pi-roundtable-browser";
import { buildCheck } from "../../../scripts/build-check.ts";
import { buildImage, IMAGE } from "../../testing/checked.ts";
import { readCode } from "../builder/code.ts";
import { withCode } from "../builder/custom-build.ts";
import { customIn } from "../builder/untried.ts";
import { hashOfCode } from "../code.ts";
import { healthHost } from "../example/health.ts";
import { checkPage } from "./check-page.ts";
import real from "./real.json";

test("the parts a real model wrote", async () => {
	const built = mkdtempSync(join(tmpdir(), "space-check-built-"));
	await buildImage();
	await buildCheck(built);
	const checker = sealedBrowser({ image: IMAGE });
	for (const [id, one] of Object.entries(real as any) as any) {
		const [part] = customIn(one.def).filter(({ page }: any) => page === one.show);
		if (!part) throw new Error(`no part in ${id}`);
		const read: any = readCode(one.answer, part.props, one.def);
		if (!read.ok) { console.log(`REAL ${id} unread ${JSON.stringify(read.wrong)}`); continue; }
		const { code, tests } = read.written;
		const hash = hashOfCode(code);
		const def = withCode(one.def, [{ el: part.el, hash }]);
		for (const [name, look, steps] of [["asis", "vellum", tests], ["shot", "vellum", [{ see: "never there" }]]] as any) {
			const { picture, ...told } = await checkPage(
				{ space: { id: crypto.randomUUID(), name: one.name, cloth: "pine", def, page: one.show, sources: healthHost.sources, look, locale: "zh-TW" } as any,
					parts: [{ el: part.el, steps }], codes: new Map([[hash, code]]) },
				{ checker, built, signal: AbortSignal.timeout(280_000) },
			);
			console.log(`REAL ${id} ${name} ${JSON.stringify(told)}`);
			if (picture) writeFileSync(join(process.env.PICTURES ?? tmpdir(), `${id}-${name}.png`), picture, "base64");
		}
	}
	expect(true).toBe(true);
}, 1_500_000);
