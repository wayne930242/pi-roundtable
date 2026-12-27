import { expect, test } from "bun:test";
import { vaultChecks } from "./checks.ts";

test("the same fixed list, with no caller-supplied checks or fragments", () => {
	expect(vaultChecks.length).toBe(1);
	expect(vaultChecks("01234567")).toEqual({
		length: 8,
		lines: 1,
		checks: [
			"single-line",
			"no-edge-space",
			"printable-ascii",
			"digits",
			"hex",
			"base64url",
			"sendable",
		],
	});
	expect(vaultChecks(" \ud83c\udf1f\r\nx\ry\n")).toEqual({
		length: 8,
		lines: 4,
		checks: [],
	});
	expect(vaultChecks("a".repeat(16384)).length).toBe(16384);
	expect(() => vaultChecks("\ud83c\udf1f".repeat(4097))).toThrow();
});

test.each([
	["single-line", "ab c", "a\rb"],
	["no-edge-space", "a b", "a\t"],
	["printable-ascii", " ~", "a\x7f"],
	["digits", "123", "1.2"],
	["hex", "01afBE", "xz"],
	["base64url", "abc_-Q", "abc/+Q=="],
	["uuid", "4cb32dc5-61dc-409b-ab28-4436476a8a6e", "a-b-c-d-e"],
	[
		"jwt",
		`${Buffer.from('{"alg":"test"}').toString("base64url")}.YWJj.dGVzdA`,
		"e30.YWJj.dGVzdA",
	],
	[
		"pem",
		"-----BEGIN TEST-----\nYWJj\n-----END TEST-----\n",
		"-----BEGIN TEST-----\nYWJj\n-----END WRONG-----",
	],
	["https-url", "https://example.test:443/a?q=1", "http://example.test"],
	["email", "a+b@example.test", "a@@b.test"],
] as const)("%s", (check, yes, no) => {
	expect(vaultChecks(yes).checks).toContain(check);
	expect(vaultChecks(no).checks).not.toContain(check);
});

test("sendable has byte, line, spacing and printability bounds", () => {
	for (const value of ["1234 678", "~".repeat(4096)])
		expect(vaultChecks(value).checks).toContain("sendable");
	for (const value of [
		"abc",
		"1234567",
		"a".repeat(4097),
		" 12345678",
		"12345678 ",
		"1234\n5678",
		"1234\x005678",
		"12345678\u00a0",
		"12345678\u00e9",
	])
		expect(vaultChecks(value).checks).not.toContain("sendable");
});
