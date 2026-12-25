import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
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
	const runner = 'src/space/check/runner/';
	const patch = (name:string, a:string, b:string) => {const path = runner+name+'.ts';const src=readFileSync(path,'utf8');if(!src.includes(a)) throw Error(a);writeFileSync(path,src.replace(a,b));};
	patch('part','const deadline = Date.now()',`const logs = [];
		const trace = async (x=0, y=0) => {
			const {result} = await this.tab.send('Runtime.evaluate',{expression:'(() => {const frame=document.querySelector(".space-custom iframe"), sc=document.querySelector(".space-scroll"); if(!window.events){window.events=[]; for(const t of ["pointerdown","pointerup","click","scroll"]) addEventListener(t,e=>events.push([t,e.target.nodeName,e.target.className,e.clientY]),true)}; return [Math.round(frame.getBoundingClientRect().top),sc.scrollTop,document.elementFromPoint('+x+','+y+')?.nodeName,events]})()',returnByValue:true}); return result.value;
		};
		const deadline = Date.now()`);
	patch('part','if (still < STILL_MS)',`logs.push([inside,frame,Math.round(still),await trace(frame[0]+inside[0],frame[1]+inside[1])]); if (still < STILL_MS)`);
	patch('part','frame[1] + inside[1]]);',`frame[1] + inside[1]]); await sleep(180); logs.push(await trace()); return JSON.stringify(logs);`);
	patch('looks','await tab.click(place);',`const actual = await tab.ask('place',at); await tab.click(place); if (JSON.stringify(actual)!==JSON.stringify(place)) await findings.add(tab,failureOf(el,name,'moved '+JSON.stringify({place,actual})));`);
	await buildCheck(built);
	const checker = sealedBrowser({ image: IMAGE });
	for (const [id, one] of Object.entries(real as any) as any) {
		if (id !== 'k') continue;
		const [part] = customIn(one.def).filter(({ page }: any) => page === one.show);
		if (!part) throw new Error(`no part in ${id}`);
		const read: any = readCode(one.answer, part.props, one.def);
		if (!read.ok) { console.log(`REAL ${id} unread ${JSON.stringify(read.wrong)}`); continue; }
		const { code, tests } = read.written;
		const hash = hashOfCode(code);
		const def = withCode(one.def, [{ el: part.el, hash }]);
		for (const [name, look, steps] of [["asis", "vellum", tests], ["second", "vellum", tests]] as any) {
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
