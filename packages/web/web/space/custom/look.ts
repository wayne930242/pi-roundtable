import {
	LOOK_TOKENS,
	type Look,
	type LookToken,
	readToFrame,
} from "../../../src/space/frame-protocol.ts";
import { resolvedTheme } from "../../lib/theme.ts";

const PLAIN: readonly LookToken[] = ["--radius", "--font", "--font-heading"];
const isTaken = (look: Look) =>
	readToFrame(JSON.stringify({ t: "look", look })).ok;

/** How the page looks around this box, as a part is told of it. */
export function lookOf(box: HTMLElement): Look {
	const root = document.documentElement;
	const page = getComputedStyle(root);
	const look: Look = {
		night: resolvedTheme() === "dark",
		width: Math.round(box.clientWidth),
		lang: root.lang.slice(0, 35),
		tokens: {},
	};
	// A colour that is one thing by day and another by night goes in as what it is now.
	// Each is read at once: under a transition, as `tokens.css` gives everything where little motion is
	// wanted, that would be the colour before it.
	const probe = document.createElement("i");
	probe.style.setProperty("transition", "none", "important");
	box.append(probe);
	for (const token of LOOK_TOKENS) {
		const written = page.getPropertyValue(token).trim();
		if (!written) continue;
		probe.style.color = `var(${token})`;
		const value = PLAIN.includes(token)
			? written
			: getComputedStyle(probe).color || written;
		// One value that no frame takes would end the part; it goes without that one.
		if (isTaken({ ...look, tokens: { [token]: value } }))
			look.tokens[token] = value;
	}
	probe.remove();
	return look;
}

/** Tells of every other look, and of another width. */
export function watchLook(
	box: HTMLElement,
	told: (look: Look) => void,
): () => void {
	let last = JSON.stringify(lookOf(box));
	const look = () => {
		const now = lookOf(box);
		const text = JSON.stringify(now);
		if (text === last) return;
		last = text;
		told(now);
	};
	const root = new MutationObserver(look);
	root.observe(document.documentElement, {
		attributeFilter: ["data-theme", "data-look", "lang"],
	});
	const night = globalThis.matchMedia?.("(prefers-color-scheme: dark)");
	night?.addEventListener("change", look);
	const width =
		typeof ResizeObserver === "function" ? new ResizeObserver(look) : undefined;
	width?.observe(box);
	return () => {
		root.disconnect();
		night?.removeEventListener("change", look);
		width?.disconnect();
	};
}
