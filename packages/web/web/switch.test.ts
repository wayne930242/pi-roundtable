import { expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import app from "./app.css" with { type: "text" };
import camelot from "./styles/camelot.css" with { type: "text" };
import vellum from "./styles/vellum.css" with { type: "text" };
import shared from "./styles.css" with { type: "text" };
import tokens from "./tokens.css" with { type: "text" };

// The looks give their buttons the least height of a finger; a switch is drawn lower than that, and
// what can be pressed reaches past what is drawn.
const EDGE = 1;
const FINGER = 44;
for (const look of ["modern", "camelot", "vellum"])
	for (const width of [390, 1280])
		test(`a switch is a pill in the ${look} look at ${width} px, with room for a finger around it`, async () => {
			GlobalRegistrator.register({ width });
			try {
				// `styles.css` takes the looks in before its own rules.
				for (const css of [tokens, camelot, vellum, shared, app]) {
					const style = document.createElement("style");
					style.textContent = css.replace(/@import[^;]+;/g, "");
					document.head.append(style);
				}
				document.documentElement.dataset.look = look;
				document.body.innerHTML =
					'<button class="switch" role="switch"><span class="switch-thumb"></span></button>';
				const node = document.querySelector("button");
				if (!node) throw new Error("no switch");
				const drawn = getComputedStyle(node);
				expect(drawn.height).toBe("26.4px");
				expect(drawn.minHeight).toBe("26.4px");
				expect(drawn.width).toBe("44px");
				const [, over] =
					/\n\.switch::after \{[^}]*inset: -(\d+)px/.exec(shared) ?? [];
				const within = Number.parseFloat(drawn.height) - 2 * EDGE;
				expect(within + 2 * Number(over)).toBeGreaterThanOrEqual(FINGER);
			} finally {
				await GlobalRegistrator.unregister();
			}
		});
