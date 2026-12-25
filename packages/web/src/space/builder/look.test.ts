import { expect, test } from "bun:test";
import { alike, inkOf } from "./look.ts";

const line = (y: number, word = "Sleep") =>
	`<g><path d="M 0 ${y} H 90"/><text x="3" y="20">${word}</text></g>`;

test("a mark that moves less than he sees is alike, and one that he sees move is not", () => {
	expect(alike(line(40), line(40))).toBe(true);
	expect(alike(line(40), line(47.9))).toBe(true);
	expect(alike(line(40), line(48))).toBe(false);
	expect(alike(line(48), line(40))).toBe(false);
});

test("another word, another number in a word, and one mark more are never alike", () => {
	expect(alike(line(40), line(40, "Steps"))).toBe(false);
	expect(alike(line(40, "7 h"), line(40, "8 h"))).toBe(false);
	expect(alike(line(40), line(40) + line(40))).toBe(false);
});

test("what is pale is no ink, with all that is in it, and what follows it is", () => {
	expect(inkOf('a<g class="old">b<g>c</g>d</g>e<g>f</g>')).toBe("aef");
});
