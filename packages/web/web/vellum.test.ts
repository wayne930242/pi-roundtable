import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { PAGE_COLORS } from "../src/page-colors.ts";
import { contrast, lightDarkTokens } from "./contrast-fixture.ts";

const all = lightDarkTokens(
	readFileSync(new URL("./styles/vellum.css", import.meta.url), "utf8"),
	/:root\[data-look="vellum"\]\s*{([^}]*)}/,
);
const SURFACES = [
	"desk",
	"bg",
	"surface",
	"surface-2",
	"surface-3",
	"raised",
	"gold-wash",
];

const under = (foreground: string, surfaces: string[], least: number) =>
	(["light", "dark"] as const).flatMap((scheme) =>
		surfaces.flatMap((surface) => {
			const fg = all[foreground]?.[scheme];
			const bg = all[surface]?.[scheme];
			if (!fg || !bg) return [`no token ${foreground} or ${surface}`];
			const ratio = contrast(fg, bg);
			return ratio < least
				? [`${foreground} on ${surface} (${scheme}): ${ratio.toFixed(2)}`]
				: [];
		}),
	);

test("the page colours outside the stylesheet are vellum's own", () => {
	expect(all.bg).toEqual(PAGE_COLORS.vellum);
});

test("every text colour of vellum reads at 4.5:1 on the surfaces it sits on, in both schemes", () => {
	expect([
		...["text", "muted", "accent"].flatMap((ink) => under(ink, SURFACES, 4.5)),
		...under("accent-ink", [...SURFACES, "accent-soft"], 4.5),
		...under("on-accent", ["accent", "gold"], 4.5),
		...["success", "warn", "danger", "yolo", "long"].flatMap((meaning) =>
			under(meaning, [...SURFACES, `${meaning}-soft`], 4.5),
		),
	]).toEqual([]);
});

test("the code of a file reads at 4.5:1 on its page and its open line", () => {
	expect(
		["fg", "keyword", "string", "number", "comment", "type", "function", "meta"]
			.map((part) => `code-${part}`)
			.flatMap((ink) => under(ink, ["code-bg", "code-active-line"], 4.5)),
	).toEqual([]);
});

test("the edge of a control reads at 3:1 on the page", () => {
	expect(under("control-border", ["bg", "surface", "raised"], 3)).toEqual([]);
});
