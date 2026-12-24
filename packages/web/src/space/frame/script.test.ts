import { expect, test } from "bun:test";
import { HTML_IN_SCRIPT } from "./edits.ts";
import { rebuildScript } from "./script.ts";

const rebuilt = (source: string) => {
	const script = rebuildScript(source);
	if (!script.ok) throw new Error(script.fault.say);
	return script;
};
const faultOf = (source: string) => {
	const script = rebuildScript(source);
	return script.ok ? undefined : script.fault;
};
/** Runs the rebuilt script and tells what it answered and how often it was counted. */
function run(source: string, limit = 1_000) {
	const { js, tick } = rebuilt(source);
	let ticks = 0;
	const count = () => {
		ticks += 1;
		if (ticks > limit) throw new Error("stopped");
	};
	const value = new Function(tick, `"use strict";${js}`)(count) as unknown;
	return { value, ticks };
}
const stops = (source: string) => {
	try {
		run(source);
		return "went on";
	} catch (error) {
		return (error as Error).message;
	}
};

test("every kind of loop without an end is stopped", () => {
	for (const loop of [
		"while (true) {}",
		"while (true);",
		"while (true) continue;",
		"for (;;);",
		"for (;;) { continue; }",
		"do {} while (true);",
		"do ; while (true)",
		"let n = 0; do n++\nwhile (true)",
		"const g = (function* () { for (;;) yield 1; })(); for (const one of g) one;",
		"const o = { get a() { return 1; } }; for (;;) for (const k in o) o[k];",
		"outer: while (true) { for (;;) { continue outer; } }",
		"while (true) { try { while (true); } catch {} }",
		"if (1) while (1) x => ({ x }); else ;",
		"class A { static { for (;;); } }",
	])
		expect([loop, stops(loop)]).toEqual([loop, "stopped"]);
});

test("so is a function that calls itself for ever or far too often", () => {
	expect(stops("const f = (n) => (n ? f(n - 1) + f(n - 1) : 0); f(60);")).toBe(
		"stopped",
	);
	expect(
		stops("function f(n) { return n ? f(n - 1) + f(n - 1) : 0; } f(60);"),
	).toBe("stopped");
	expect(stops("new Array(5000).fill(0).map(() => 1);")).toBe("stopped");
});

test("an async loop is counted too, `for await` included", async () => {
	const { js, tick } = rebuilt(
		"return (async () => { let n = 0; for await (const one of [1, 2, 3]) n += one; return n; })();",
	);
	let ticks = 0;
	const value = new Function(tick, js)(() => {
		ticks += 1;
	});
	expect(await value).toBe(6);
	expect(ticks).toBe(4);
});

test("the script means what it meant before", () => {
	const cases: [string, unknown][] = [
		["let s = 0; for (let i = 0; i < 4; i++) s += i; return s;", 6],
		[
			"let s = 0; for (const x of [1, 2]) for (const y of [3, 4]) s += x * y; return s;",
			21,
		],
		["let n = 0; do n++; while (n < 5); return n;", 5],
		["let n = 0; do n++\nwhile (n < 5)\nreturn n;", 5],
		[
			"let n = 0; a: for (;;) { for (;;) { n++; if (n > 3) break a; continue a; } } return n;",
			4,
		],
		["if (0) for (;;); else return 'else';", "else"],
		["return [1, 2].map(x => ({ x })).map(({ x }) => x + 1);", [2, 3]],
		["return ((x) => (1, x))(7);", 7],
		["return (x => y => x + y)(1)(2);", 3],
		["return ((a) => (a) + 1)(1);", 2],
		[
			"class A { constructor() { this.v = 1; } } class B extends A { constructor() { super(); } get w() { return this.v; } } return new B().w;",
			1,
		],
		["const g = function* () { yield* [1, 2]; }; return [...g()];", [1, 2]],
		["let a = 1\n/* two\nlines */let b = 2\nreturn a + b", 3],
		[
			"const a = 4, script = 2; return [a<script, a<<script, a</script/g.lastIndex];",
			[false, 16, false],
		],
		["const f = () => {}\nreturn f()", undefined],
		[
			"return new.target === undefined ? 1 : 1".replace("new.target", "void 0"),
			1,
		],
	];
	for (const [source, value] of cases)
		expect([source, run(source).value]).toEqual([source, value]);
});

test("text that would end the script stays the same text and ends nothing", () => {
	const cases: [string, unknown][] = [
		["return '</script><!-- <SCRIPT>';", "</script><!-- <SCRIPT>"],
		['return "\\</script>";', "</script>"],
		[
			// biome-ignore lint/suspicious/noTemplateCurlyInString: it is code
			"return `</script>${1}<!--${`<script`}</ScRiPt`;",
			"</script>1<!--<script</ScRiPt",
		],
		["return { '</script>': 1 };", { "</script>": 1 }],
		[
			"return /<\\/script>/i.test('</SCRIPT>') && /[</script>]/.test('p');",
			true,
		],
		["return 'ab'.replace(/(?<!--)b/, 'c');", "ac"],
		["return /[<!--a]/.test('-') && !/[<!--a]/.test('.');", true],
		["return /(?<script>x)\\k<script>/u.exec('xx').groups.script;", "x"],
		["let a = 1; // </script>\n/* <!-- <script> */ return a;", 1],
		["let a = 1;\n--> a comment by HTML's rule\nreturn a;", 1],
		["let a = 1, b = 2; a<!--b\nreturn [a, b];", [1, 2]],
	];
	for (const [source, value] of cases) {
		expect([source, rebuilt(source).js.match(HTML_IN_SCRIPT)]).toEqual([
			source,
			null,
		]);
		expect([source, run(source).value]).toEqual([source, value]);
	}
});

test("a tagged template sees its own text, so one that would need an escape is refused", () => {
	expect(run("return String.raw`a\\n<b`;").value).toBe("a\\n<b");
	expect(faultOf("let a;\nString.raw`</script>`;")).toMatchObject({
		code: "closing_text",
		line: 2,
	});
});

test("the counter has a name the code uses nowhere", () => {
	expect(rebuilt("const a = 1;").tick).toBe("$tick");
	expect(
		rebuilt("const $tick = 1; $tick2: for (;;) break $tick2; a.$tick1;").tick,
	).toBe("$tick3");
	// A name may be written with an escape.
	expect(rebuilt("let \\u0024tick = () => 0;").tick).toBe("$tick1");
	expect(stops("let $tick = () => 0; let $tick1 = $tick; for (;;);")).toBe(
		"stopped",
	);
});

test("a mistake is told with its line, as the engine that runs it would see one", () => {
	expect(faultOf("let a = 1;\nlet b = ;\n")).toEqual({
		code: "syntax",
		where: "js",
		say: "Unexpected token.",
		line: 2,
	});
	for (const source of [
		"} evil(); {",
		"}); evil(); (function () {",
		"with (a) {}",
		"var a = 010;",
		"import x from 'y';",
		"export const a = 1;",
		"await 1;",
		"#!/usr/bin/env node",
		"while (1) function f() {}",
	])
		expect([source, faultOf(source)?.code]).toEqual([source, "syntax"]);
	expect(faultOf("\nimport('x');")).toMatchObject({ code: "module", line: 2 });
	expect(faultOf("[".repeat(40_000))?.code).toBe("syntax");
});

test("every line stays where it was", () => {
	const source =
		"// one\r\nfor (;;) {\r\n  /* three\r\n four */ break;\r\n}\rthrow new Error();";
	expect(rebuilt(source).js.split("\n")).toHaveLength(6);
	expect(rebuilt(source).js.split("\n")[5]).toBe("throw new Error();");
});
