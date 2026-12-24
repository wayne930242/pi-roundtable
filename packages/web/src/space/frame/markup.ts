import type { CodeFault } from "./faults.ts";

/** Elements a part has no use for, and through which it could load, move or frame something. */
export const REFUSED_TAGS = [
	"link",
	"meta",
	"base",
	"iframe",
	"frame",
	"frameset",
	"fencedframe",
	"object",
	"embed",
	"script",
	// A press with a key held opens a link in a tab of its own, which no sandbox stops; WebKit asks
	// no policy about a model's address, and connects for a link it then refuses to open.
	"a",
	"area",
	"model",
];
const ADDRESSES = new Set([
	"src",
	"srcset",
	"href",
	"xlink:href",
	"poster",
	"data",
	"action",
	"formaction",
	"background",
	"ping",
]);

/** Harmless, so the frame lets a script make one; but whoever writes one waits for its `submit`. */
const NO_FORM =
	'A <form> never submits in a part, and no "submit" event comes. Use a <div>, and listen for the click of a <button>.';

/**
 * Tells the Builder early what the frame would refuse. The frame's boot refuses the same tags in
 * the browser's own reading of the markup, which is the one that counts.
 */
export function checkMarkup(html: string): CodeFault[] {
	const faults = new Map<string, CodeFault>();
	const add = (code: CodeFault["code"], say: string) =>
		faults.set(say, { code, where: "html", say });
	new HTMLRewriter()
		.on("*", {
			element({ tagName, attributes }) {
				const tag = tagName.toLowerCase();
				if (REFUSED_TAGS.includes(tag))
					add("refused_tag", `<${tag}> is not available in a part.`);
				else if (tag === "form") add("refused_tag", NO_FORM);
				for (const [written, value] of attributes) {
					const name = written.toLowerCase();
					if (name.startsWith("on"))
						add(
							"handler",
							`"${name}" does nothing in a part; use addEventListener in the script.`,
						);
					else if (ADDRESSES.has(name) && !/^\s*(#|data:|$)/i.test(value))
						add(
							"address",
							`A part loads nothing and leads nowhere, so "${name}" may hold only "#…" or "data:…".`,
						);
				}
			},
		})
		.transform(html);
	return [...faults.values()];
}
