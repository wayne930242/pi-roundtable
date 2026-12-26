import type {
	CheckPage,
	CheckSpace,
	PageFault,
	Point,
} from "../../../src/space/check/types.ts";
import type { EndReason } from "../../../src/space/frame/host.ts";
import type { Id } from "../../../src/space/types.ts";
import { bridge } from "../custom/bridge.ts";
import type { OpenSpace } from "../open-space.ts";
import { controlsOf } from "./controls.ts";
import type { CheckServer } from "./server.ts";

/** What the boot of a frame says when its code asked for something outside. */
const OUTSIDE = "A part reaches nothing outside itself";
const ENDS: Record<EndReason, string> = {
	silent: "the part did not open in five seconds",
	stuck: "the part answered no more: something in it runs without a pause",
	moved: "the part left its own page, so it was closed",
	message: "the part said something that no part says, so it was closed",
	flood: "the part said too much at once, so it was closed",
	data: "the part cannot take what its queries answer",
	focus: "the part took the focus from the page, so it was closed",
	heavy: "the part kept the page waiting for most of ten seconds",
};

const elOf = (node: Element) =>
	node.closest<HTMLElement>("[data-el]")?.dataset.el ?? "";
const one = (el: Id, inside = "") =>
	document.querySelector<HTMLElement>(`[data-el="${el}"] ${inside}`.trim());

export function middleOf(node: Element): Point {
	const { x, y, width, height } = node.getBoundingClientRect();
	return [x + width / 2, y + height / 2];
}

/** Watches the page from its beginning, before any part stands on it. */
export function watchPage(
	space: OpenSpace,
	server: CheckServer,
	{ def }: CheckSpace,
): CheckPage {
	const trace = (...args: unknown[]) =>
		console.log(`TRACE ${JSON.stringify([Date.now(), innerWidth, ...args])}`);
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
				const frame = document.querySelector(".space-custom iframe");
				if (!frame) return;
				trace(
					"outer",
					type,
					el?.tagName,
					el?.className,
					mouse.clientX,
					mouse.clientY,
					frame.getBoundingClientRect().y,
					getComputedStyle(frame).pointerEvents,
					performance.now() - event.timeStamp,
				);
			},
			true,
		);
	window.MessageChannel = class extends MessageChannel {
		constructor() {
			super();
			this.port1.addEventListener("message", (event) => {
				if (typeof event.data !== "string" || !event.data.startsWith("{"))
					return;
				const { t, did, px } = JSON.parse(event.data);
				trace(
					"port",
					t,
					did,
					px,
					navigator.userActivation.isActive,
					document.activeElement?.tagName,
				);
			});
			const post = this.port1.postMessage.bind(this.port1);
			this.port1.postMessage = (text: unknown) => {
				if (typeof text === "string" && text.startsWith("{")) {
					const { t, ok, say } = JSON.parse(text);
					if (t === "done") trace("answered", ok, say);
				}
				post(text);
			};
		}
	};
	const faults: PageFault[] = [];
	const ready = new Set<Id>();
	let movedAt = performance.now();
	let askedAt: number | undefined;
	const said = (error: unknown) =>
		error instanceof Error ? error.message : `${error}`;
	window.addEventListener("error", ({ error, message }) =>
		faults.push({ check: "error", said: said(error ?? message) }),
	);
	window.addEventListener("unhandledrejection", ({ reason }) =>
		faults.push({ check: "error", said: said(reason) }),
	);
	const { hostPart } = bridge;
	bridge.hostPart = (options) => {
		const part = elOf(options.frame as unknown as Element);
		return hostPart({
			...options,
			async write(request) {
				trace("write", request.do);
				const answer = await options.write(request);
				trace("server", answer.ok, server.acts.length, server.refused.length);
				return answer;
			},
			onReady() {
				ready.add(part);
				options.onReady?.();
			},
			onHeight(px) {
				movedAt = performance.now();
				options.onHeight(px);
			},
			onError(text, line) {
				faults.push({
					check: text.startsWith(OUTSIDE) ? "reaches_out" : "error",
					part,
					said: text,
					...(line !== undefined && { line }),
				});
				options.onError?.(text, line);
			},
			onEnd(reason) {
				ready.add(part);
				faults.push({
					check: reason === "moved" ? "reaches_out" : "opens",
					part,
					said: ENDS[reason],
				});
				options.onEnd(reason);
			},
		});
	};
	new MutationObserver(() => {
		if (!document.querySelector("dialog.space-ask")) askedAt = undefined;
		else askedAt ??= performance.now();
	}).observe(document.body, { childList: true });

	const controls = controlsOf(space, server, def);
	const scroller = () => document.querySelector<HTMLElement>(".space-scroll");
	let scrollTop = 0;
	/** Brings what stands at this height of the window to its middle, unless it is well in view. */
	const scroll = (top: number, height: number) => {
		if (top >= 130 && top + height <= innerHeight - 90) return;
		const box = scroller();
		if (!box) return;
		box.scrollTop += top + height / 2 - innerHeight / 2;
	};
	return {
		waiting() {
			if (space.state !== "ready") return "the Space";
			if (!document.querySelector(".space-cols")) return "the page";
			const late = [
				...document.querySelectorAll<HTMLElement>('[data-part="Custom"]'),
			].find((part) => {
				if (ready.has(part.dataset.el ?? "")) return false;
				// The browser was found not to hold a frame: there is nothing to wait for.
				return !part.querySelector(".space-custom-shut");
			});
			return late ? `the part \`${late.dataset.el}\`` : "";
		},
		faults: () => [
			...faults,
			...[...document.querySelectorAll("[data-broken]")].map(
				(node): PageFault => ({
					check: "opens",
					part: elOf(node),
					said: "the part does not open",
				}),
			),
		],
		shut: () =>
			[...document.querySelectorAll('[data-part="Custom"]')].some(
				(node) =>
					node.querySelector(".space-custom-shut") && !ready.has(elOf(node)),
			),
		acts: () => server.acts,
		refused: () => server.refused,
		...controls,
		place(at) {
			const node = controls.node(at);
			if (!node) return undefined;
			const { top, height } = node.getBoundingClientRect();
			scroll(top, height);
			return middleOf(node);
		},
		bring(el, y) {
			const frame = one(el, "iframe");
			if (!frame) return undefined;
			scroll(frame.getBoundingClientRect().top + y, 0);
			const { left, top } = frame.getBoundingClientRect();
			trace(
				"bring",
				left,
				top,
				y,
				scroller()?.scrollTop,
				getComputedStyle(frame).pointerEvents,
				document.elementFromPoint(left + 12, top + y)?.tagName,
			);
			return [left, top];
		},
		heading(el) {
			const head = one(el, ".space-part-head h2");
			if (!head) return undefined;
			scroll(head.getBoundingClientRect().top, 0);
			return middleOf(head);
		},
		yes() {
			const button = document.querySelector(
				"dialog.space-ask[open] .space-two button:not(.secondary)",
			);
			// It takes no press in its first half second.
			if (!button || !askedAt || performance.now() - askedAt < 650)
				return undefined;
			return middleOf(button);
		},
		stillMs() {
			// scrollIntoView inside a frame also scrolls its parent. The new position
			// is readable before the scroll event, while a down can still hit the outer frame.
			const top = scroller()?.scrollTop ?? 0;
			if (top !== scrollTop) {
				scrollTop = top;
				movedAt = performance.now();
			}
			trace(
				"still",
				performance.now() - movedAt,
				!!document.querySelector("[data-aim]"),
			);
			return document.querySelector("[data-aim]")
				? 0
				: performance.now() - movedAt;
		},
		inside: (el) =>
			document.activeElement?.tagName === "IFRAME" &&
			elOf(document.activeElement) === el,
		overflows() {
			const box = scroller();
			return box ? Math.max(0, box.scrollWidth - box.clientWidth) : 0;
		},
	};
}
