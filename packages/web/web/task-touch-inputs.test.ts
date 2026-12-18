import { expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import app from "./app.css" with { type: "text" };
import { installTaskWorkspaceStyle } from "./lib/task-workspace-style.ts";
import shared from "./styles.css" with { type: "text" };
import tokens from "./tokens.css" with { type: "text" };

for (const width of [799, 800, 1024]) {
	for (const pointer of ["coarse", "fine"]) {
		test(`task search and composer at ${width}px with a ${pointer} pointer`, async () => {
			GlobalRegistrator.register({
				width,
				settings: {
					navigator: { maxTouchPoints: pointer === "coarse" ? 5 : 0 },
				},
			});
			try {
				expect(matchMedia(`(pointer: ${pointer})`).matches).toBe(true);
				for (const css of [tokens, shared, app]) {
					const style = document.createElement("style");
					style.textContent = css;
					document.head.append(style);
				}
				installTaskWorkspaceStyle();
				document.body.innerHTML = `
					<div class="task-index"><label class="search-field"><input type="search"></label></div>
					<form class="task-composer"><textarea></textarea></form>`;
				const size = pointer === "fine" && width >= 800 ? "13px" : "16px";
				const controls = document.querySelectorAll("input, textarea");
				expect(
					Array.from(controls, (node) => getComputedStyle(node).fontSize),
				).toEqual([size, size]);
			} finally {
				await GlobalRegistrator.unregister();
			}
		});
	}
}
