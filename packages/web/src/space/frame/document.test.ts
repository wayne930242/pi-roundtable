import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
	CODE_BYTES,
	checkCode,
	type FrameCode,
	frameDocument,
} from "./document.ts";
import { FrameCodeError } from "./faults.ts";
import { REFUSED_TAGS } from "./markup.ts";

const code = (more: Partial<FrameCode> = {}): FrameCode => ({
	html: "<p>Hello</p>",
	css: "p { margin: 0 }",
	js: "space.on('data', () => {});",
	...more,
});
const faultsOf = (more: Partial<FrameCode>) =>
	checkCode(code(more)).map(({ code, where }) => `${where} ${code}`);
/** The one inline script, as a browser finds it: up to the first text that ends it. */
const scriptOf = (body: string) =>
	/<script>(.*?)<\/script/is.exec(body)?.[1] ?? "";

test("boot and code are one script, and its hash is the only one that may run", () => {
	const { body, headers } = frameDocument(
		code({ js: "const a = '</script><script>alert(1)';" }),
	);
	const script = scriptOf(body);
	const hash = createHash("sha256").update(script).digest("base64");
	const policy = headers["content-security-policy"] ?? "";
	expect(policy).toContain(`script-src 'sha256-${hash}';`);
	expect(body.endsWith(`${script}</script>`)).toBe(true);
	expect(body.match(/<\/?script/gi)).toHaveLength(2);
	// It is one whole program: the boot, and the code as what the boot is given.
	expect(() => new Function(script)).not.toThrow();
});

test("the policy leaves the frame no address, no origin and no feature", () => {
	const { headers } = frameDocument(code());
	const policy = headers["content-security-policy"] ?? "";
	expect(policy.replace(/'sha256-[^']+'/, "HASH")).toBe(
		"sandbox allow-scripts; default-src 'none'; script-src HASH; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'self'; require-trusted-types-for 'script'; trusted-types space-part",
	);
	expect(headers["permissions-policy"]).toMatch(
		/^([a-z-]+=\(\), )+[a-z-]+=\(\)$/,
	);
	expect(headers["connection-allowlist"]).toBe("()");
	expect(headers["x-dns-prefetch-control"]).toBe("off");
	expect(headers["referrer-policy"]).toBe("no-referrer");
	expect(headers["cache-control"]).toBe("private, no-store");
	expect(headers["x-content-type-options"]).toBe("nosniff");
});

test("the same code gives the same bytes, and other code another hash", () => {
	expect(frameDocument(code())).toEqual(frameDocument(code()));
	expect(frameDocument(code({ css: "" })).headers).not.toEqual(
		frameDocument(code()).headers,
	);
});

test("the part's markup and style never stand in the document as such", () => {
	const { body } = frameDocument(
		code({ html: "<b>x</b><!--", css: "</style><p>{}" }),
	);
	const head = '<!doctype html><meta charset="utf-8"><script>"use strict";(';
	expect(body.startsWith(head)).toBe(true);
	for (const written of ["<b>", "<!--", "</style>", "<p>"])
		expect(body).not.toContain(written);
});

test("a tag, handler or address the frame would refuse is told before it is served", () => {
	for (const tag of [
		"link",
		"META",
		"base",
		"iframe",
		"object",
		"embed",
		"script",
		"a",
		"area",
		"model",
	])
		expect([tag, faultsOf({ html: `<div><${tag}></div>` })]).toEqual([
			tag,
			["html refused_tag"],
		]);
	expect(faultsOf({ html: "<template><link></template>" })).toEqual([
		"html refused_tag",
	]);
	// The boot goes by the same list for elements a script makes, whatever namespace they are of.
	expect(faultsOf({ html: '<svg><a href="#top">x</a></svg>' })).toEqual([
		"html refused_tag",
	]);
	for (const tag of ["a", "area", "model"]) expect(REFUSED_TAGS).toContain(tag);
	expect(faultsOf({ html: '<p onClick="a()">' })).toEqual(["html handler"]);
	// The sandbox stops a form before its `submit` event, so the listener anybody writes never runs.
	expect(checkCode(code({ html: "<form><button>x</button></form>" }))).toEqual([
		{
			code: "refused_tag",
			where: "html",
			say: 'A <form> never submits in a part, and no "submit" event comes. Use a <div>, and listen for the click of a <button>.',
		},
	]);
	expect(faultsOf({ html: '<img src="https://a.example/x.png">' })).toEqual([
		"html address",
	]);
	expect(
		faultsOf({
			html: '<!-- <script> --><svg><use href="#top"/></svg><abbr>a</abbr><img src="data:image/png;base64,AA"><p>&lt;script></p>',
		}),
	).toEqual([]);
	const refused = () => frameDocument(code({ html: "<iframe>" }));
	expect(refused).toThrow(FrameCodeError);
	expect(refused).toThrow("html: <iframe> is not available in a part.");
});

test("too much code and characters that are no text are refused", () => {
	expect(faultsOf({ css: "\u5b57".repeat(CODE_BYTES / 3) })).toEqual([
		"js too_large",
	]);
	expect(faultsOf({ html: "a\0" })).toEqual(["html bad_text"]);
	expect(faultsOf({ js: "'\ud800'" })).toEqual(["js bad_text"]);
	expect(faultsOf({ js: "let = ;", html: "<base>" })).toEqual([
		"html refused_tag",
		"js syntax",
	]);
});
