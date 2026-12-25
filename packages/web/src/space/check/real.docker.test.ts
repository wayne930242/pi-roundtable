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
import type { SpaceDef } from "../types.ts";
import { checkPage } from "./check-page.ts";
import type { CheckStep } from "./types.ts";
import real from "./real.json";

const corrected: Record<string,CheckStep[]> = {
	g: [
		{see:'早上 4 筆'}, {see:'晚上 10 筆'}, {gone:'還沒有紀錄'},
		{press:{role:'button',name:'早上鐘面'}}, {key:'Enter'}, {see:'162/106 mmHg'}, {see:'早上起床後'}, {see:'07:20'},
		{key:'ArrowRight'}, {gone:'162/106 mmHg'}, {key:'ArrowLeft'}, {see:'162/106 mmHg'},
		{key:'Escape'}, {see:'點一筆看詳細'},
		{press:{role:'button',name:'晚上鐘面'}}, {key:'Enter'}, {see:'50/30 mmHg'}, {see:'散步回來'}, {see:'12:20'},
		{key:'ArrowRight'}, {see:'260/180 mmHg'}, {see:'18:20'}, {key:'ArrowLeft'}, {see:'50/30 mmHg'}, {key:'Escape'}, {see:'點一筆看詳細'}
	],
	j: [
		{see:'點一格，看那天睡多久'}, {see:'不到 5 小時'}, {see:'8 小時以上'},
		{press:{role:'slider',name:'選一天'}}, {gone:'點一格，看那天睡多久'}, {see:'星期'}, {gone:'沒有睡眠資料'},
		{key:'ArrowLeft'}, {see:'星期'}, {gone:'沒有睡眠資料'}, {key:'ArrowRight'}, {key:'ArrowUp'}, {gone:'沒有睡眠資料'}, {key:'ArrowDown'}, {see:'星期'}
	]
};

test("the parts a real model wrote", async () => {
	const built = mkdtempSync(join(tmpdir(), "space-check-built-"));
	await buildImage();
	await buildCheck(built);
	const checker = sealedBrowser({ image: IMAGE });
	const failures: unknown[] = [];
	for (const [id, one] of Object.entries(real)) {
		const input = one.def as SpaceDef;
		const [part] = customIn(input).filter(({ page }) => page === one.show);
		if (!part) throw new Error(`no part in ${id}`);
		const answer = JSON.parse(one.answer);
		const read = readCode(JSON.stringify({...answer,tests:corrected[id]??answer.tests}), part.props, input);
		if (!read.ok) throw new Error(`REAL ${id} unread ${JSON.stringify(read.wrong)}`);
		const { code, tests } = read.written;
		const hash = hashOfCode(code);
		const def = withCode(input, [{ el: part.el, hash }]);
		const run = async (name:string,page:string,steps?:CheckStep[]) => {
			const { picture, ...told } = await checkPage(
				{ space: { id: crypto.randomUUID(), name: one.name, cloth: "pine", def, page, sources: healthHost.sources??{}, look:'vellum', locale: "zh-TW" },
					parts: steps ? [{ el: part.el, steps }] : [], codes: new Map([[hash, code]]) },
				{ checker, built, signal: AbortSignal.timeout(280_000) },
			);
			console.log(`REAL ${id} ${name} ${JSON.stringify(told)}`);
			if (picture) writeFileSync(join(process.env.PICTURES ?? tmpdir(), `${id}-${name}.png`), picture, "base64");
			if (name !== 'original' && name !== 'shot') {
				failures.push(...told.failures);
				expect(told.loads).toBe(steps?12:10);
			}
		};
		await run(corrected[id]?'corrected':'original-cup',one.show,tests);
		for (const page of def.pages) if (page.id !== one.show) await run('forms',page.id);
		if (id==='j') await run('original',one.show,answer.tests);
		if (id==='k') await run('shot',one.show,[{see:'never there'}]);
	}
	expect(failures).toEqual([]);
}, 1_500_000);
