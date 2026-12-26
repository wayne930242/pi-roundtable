import type { Measured, Measures } from "../../../src/space/check/measures.ts";

/**
 * Looks at what stands in the frame of a part, from a world of its own: the document is the part's,
 * and none of the names or prototypes that its code could change is used. The runner puts this
 * script there; the frame itself is served as on the real page.
 */

const CONTROLS = [
	"button",
	"input:not([type=hidden])",
	"select",
	"textarea",
	"summary",
	"[contenteditable]",
	"[tabindex]",
	...[
		"button",
		"checkbox",
		"combobox",
		"menuitem",
		"radio",
		"slider",
		"spinbutton",
		"switch",
		"tab",
		"textbox",
	].map((role) => `[role=${role}]`),
].join();
/** In these one Tab stop stands for all, and arrows lead on. */
const GROUPS =
	"[role=radiogroup],[role=tablist],[role=toolbar],[role=grid],[role=listbox],[role=menu],[role=tree]";
const SMALLEST = 40;
const MOST_TEXTS = 600;

const rootsIn = (root: Document | ShadowRoot): (Document | ShadowRoot)[] => [
	root,
	...[...root.querySelectorAll("*")].flatMap(({ shadowRoot }) =>
		shadowRoot ? rootsIn(shadowRoot) : [],
	),
];
const isSeen = (node: Element) =>
	node.checkVisibility({ opacityProperty: true, visibilityProperty: true });
const isOff = (node: Element) =>
	node.matches(":disabled,[aria-disabled=true]") ||
	node.closest("[inert]") !== null;

const cut = (text: string) =>
	text.length > 40 ? `${text.slice(0, 40)}…` : text;
function told(node: Element): string {
	const words =
		node.getAttribute("aria-label") ??
		node.textContent?.replace(/\s+/g, " ").trim();
	const id = node.id && `#${node.id}`;
	return `<${node.localName}${id}>${words ? ` "${cut(words)}"` : ""}`;
}

let known: Element[] = [];
function controls(): Element[] {
	known = rootsIn(document)
		.flatMap((root) => [...root.querySelectorAll(CONTROLS)])
		.filter(isSeen);
	return known;
}

/** Where a finger can press it: its label counts as well. */
function placeOf(node: Element): { width: number; height: number } {
	const boxes = [
		node,
		...(node instanceof HTMLInputElement ? (node.labels ?? []) : []),
	].map((one) => one.getBoundingClientRect());
	return {
		width: Math.max(...boxes.map(({ width }) => width)),
		height: Math.max(...boxes.map(({ height }) => height)),
	};
}

interface Line {
	node: Text;
	around: Element;
	box: DOMRect;
}
/** Every line of text that is there to be read. */
function lines(): Line[] {
	const found: Line[] = [];
	for (const root of rootsIn(document)) {
		const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
		while (walker.nextNode() && found.length < MOST_TEXTS) {
			const node = walker.currentNode as Text;
			const around = node.parentElement;
			if (!around || !node.data.trim() || !isSeen(around)) continue;
			if (around.closest("style,script,title,option")) continue;
			const range = document.createRange();
			range.selectNodeContents(node);
			for (const box of range.getClientRects())
				if (box.width > 1 && box.height > 1) found.push({ node, around, box });
		}
	}
	return found;
}

/** What hides the end of a line: a box around it that is smaller, and does not scroll. */
function cutBy({ around, box }: Line): Element | "hidden" | undefined {
	for (let at: Element | null = around; at; at = at.parentElement) {
		const { overflowX, overflowY } = getComputedStyle(at);
		const edge = at.getBoundingClientRect();
		const [x, y] = [overflowX, overflowY].map(
			(way) => way === "hidden" || way === "clip",
		);
		if (!x && !y) {
			// Beyond the edge of what scrolls it is only out of view.
			if (/auto|scroll/.test(overflowX + overflowY)) return undefined;
			continue;
		}
		// Words for a reader of the screen alone.
		if (edge.width <= 1 || edge.height <= 1) return "hidden";
		if (at === document.documentElement || at === document.body) continue;
		const over = box.height * 0.25;
		if (
			(x && (box.left < edge.left - 2 || box.right > edge.right + 2)) ||
			(y && (box.top < edge.top - over || box.bottom > edge.bottom + over)) ||
			(x && at === around && at.scrollWidth > at.clientWidth + 1)
		)
			return at;
	}
	return undefined;
}

/** Two lines over each other: of each only the height that its letters fill counts. */
function overlap(one: DOMRect, other: DOMRect): boolean {
	const wide =
		Math.min(one.right, other.right) - Math.max(one.left, other.left);
	const middle = (box: DOMRect) => box.top + box.height / 2;
	const near = (one.height + other.height) / 4;
	return wide > 3 && Math.abs(middle(one) - middle(other)) < near - 2;
}

function looks(): Measured[] {
	const wrong: Measured[] = [];
	const add = (check: Measured["check"], said: string) =>
		wrong.push({ check, said });
	const { scrollWidth } = document.documentElement;
	if (scrollWidth > innerWidth + 1)
		add(
			"overflow",
			`its content is ${scrollWidth} pixels wide, and there are ${innerWidth}`,
		);
	const all = lines();
	const seen: Line[] = [];
	const said_ = new Set<string>();
	const once = (check: Measured["check"], said: string) => {
		if (said_.has(said)) return;
		said_.add(said);
		add(check, said);
	};
	for (const line of all) {
		const by = cutBy(line);
		if (by === "hidden") continue;
		seen.push(line);
		if (by)
			once(
				"text_cut",
				`"${cut(line.node.data.trim())}" is cut off by ${told(by).split(" ")[0]}`,
			);
	}
	for (const [at, one] of seen.entries())
		for (const other of seen.slice(at + 1))
			if (one.node !== other.node && overlap(one.box, other.box))
				once(
					"text_overlap",
					`"${cut(one.node.data.trim())}" and "${cut(other.node.data.trim())}" lie over each other`,
				);
	for (const node of controls()) {
		const { width, height } = placeOf(node);
		if (Math.min(width, height) >= SMALLEST - 0.5) continue;
		add(
			"too_small",
			`${told(node)} is ${Math.round(width)} by ${Math.round(height)} pixels, and needs ${SMALLEST} by ${SMALLEST}`,
		);
	}
	return wrong;
}

/** What has the focus, in the roots of the part as well. */
function focused(): Element | null {
	let at = document.activeElement;
	while (at?.shadowRoot?.activeElement) at = at.shadowRoot.activeElement;
	return at;
}
function unreached(reached: readonly number[]): string[] {
	const there = new Set(reached.map((at) => known[at]));
	const isRadio = (node: Element | undefined): node is HTMLInputElement =>
		node instanceof HTMLInputElement && node.type === "radio";
	return known.flatMap((node) => {
		if (there.has(node) || isOff(node)) return [];
		const group = node.closest(GROUPS);
		const others = [...there].filter((one) => one !== undefined);
		if (group && others.some((one) => group.contains(one))) return [];
		if (
			isRadio(node) &&
			others.some((one) => isRadio(one) && one.name === node.name)
		)
			return [];
		// Something that only its code gives the focus to, such as a message, is no control.
		if (
			node.getAttribute("tabindex") === "-1" &&
			!node.matches("button,input,select,textarea,summary,[role]")
		)
			return [];
		return told(node);
	});
}

function place(node: Node): ReturnType<Measures["place"]> {
	const element = node instanceof Element ? node : node.parentElement;
	if (!element) return undefined;
	element.scrollIntoView({ block: "nearest", inline: "nearest" });
	const { x, y, width, height } = element.getBoundingClientRect();
	console.log(
		`TRACE ${JSON.stringify([Date.now(), "place", element.id, x, y, width, height, scrollX, scrollY])}`,
	);
	return [x + width / 2, y + height / 2];
}
/** What a press at this place would meet in its stead. */
function over(node: Node, x: number, y: number): string {
	const element = node instanceof Element ? node : node.parentElement;
	let hit = document.elementFromPoint(x, y);
	while (hit?.shadowRoot) {
		const inside = hit.shadowRoot.elementFromPoint(x, y);
		if (!inside || inside === hit) break;
		hit = inside;
	}
	if (!hit || !element) return "";
	const label = element.closest("label");
	return element.contains(hit) || hit.contains(element) || label?.contains(hit)
		? ""
		: told(hit);
}

const measures: Measures = {
	looks,
	controls: () => controls().length,
	active: () => {
		const at = focused();
		return at ? known.indexOf(at) : -1;
	},
	unreached,
	text: () => document.body.innerText,
	place,
	over,
};
Object.assign(globalThis, { measures });
for (const type of [
	"pointermove",
	"pointerdown",
	"pointerup",
	"click",
	"focusin",
	"scroll",
])
	window.addEventListener(
		type,
		(event) => {
			const el = event.target as HTMLElement;
			const mouse = event as MouseEvent;
			console.log(
				`TRACE ${JSON.stringify([Date.now(), "inner", type, el?.id, el?.tagName, mouse.clientX, mouse.clientY, performance.now() - event.timeStamp, document.querySelector("#small")?.getBoundingClientRect().y, scrollX, scrollY])}`,
			);
		},
		true,
	);
