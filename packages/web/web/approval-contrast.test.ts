import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { contrast, lightDarkTokens } from "./contrast-fixture.ts";
import { openPage, releaseDom } from "./dom.ts";

const source = (file: string) =>
	readFileSync(new URL(file, import.meta.url), "utf8");
const themes = {
	default: lightDarkTokens(source("tokens.css"), /:root\s*{([^}]*)}/),
	camelot: lightDarkTokens(
		source("styles/camelot.css"),
		/:root\[data-look="camelot"\]\s*{([^}]*)}/,
	),
};

// Happy DOM has no pointer or light-dark(). Give states equal-specificity
// attribute selectors, keeping the actual global and lazy rules in order.
test("View stays legible on focus, press and sticky touch hover in both looks", async () => {
	const page = await openPage();
	try {
		const css = [
			source("styles.css").replace(/@import[^;]+;/g, ""),
			source("app.css"),
			source("lib/waiting-style.ts").split("`")[1],
		]
			.join("\n")
			.replace(/:(hover|active|focus-visible)\b/g, "[data-$1]");
		page.container.innerHTML =
			'<div class="approval-next"><button>View</button></div>';
		const button = page.container.querySelector("button");
		if (!button) throw new Error("Missing switch");
		const style = document.createElement("style");
		document.head.append(style);
		for (const tokens of Object.values(themes)) {
			for (const mode of ["light", "dark"] as const) {
				style.textContent = css.replace(
					/var\(--([\w-]+)\)/g,
					(match, key) => tokens[key]?.[mode] ?? match,
				);
				for (const state of [
					"",
					"hover",
					"active",
					"focus-visible",
					"hover active",
					"hover focus-visible",
				]) {
					for (const key of ["hover", "active", "focus-visible"])
						button.toggleAttribute(`data-${key}`, state.includes(key));
					const paint = getComputedStyle(button);
					const color = (value: string) =>
						value.replace(
							/rgb\((\d+), (\d+), (\d+)\)/,
							(_, r, g, b) =>
								`#${[r, g, b].map((n) => Number(n).toString(16).padStart(2, "0")).join("")}`,
						);
					const fill =
						paint.backgroundColor === "transparent"
							? tokens.raised?.[mode]
							: color(paint.backgroundColor);
					expect(color(paint.color)).toBe(
						tokens["accent-ink"]?.[mode] ?? "missing",
					);
					expect(fill).toBe(tokens[state ? "accent-soft" : "raised"]?.[mode]);
					expect(
						contrast(color(paint.color), fill ?? ""),
					).toBeGreaterThanOrEqual(4.5);
					if (state.includes("focus-visible"))
						expect(paint.outlineStyle).toBe("solid");
				}
			}
		}
	} finally {
		await page.unmount();
		await releaseDom();
	}
});
