import type { TrialResult } from "./trial-server.ts";

/**
 * Whether this very browser holds a frame: asked at run time, because no list of browsers would
 * stay true, and because everything a part is given leaves with it where the answer is no.
 *
 * Two harmless frames of our own try to move to an address of our own server. One has the headers
 * of a part. Where the browser ends the connections of such a document, the server never hears of
 * it. The other lacks the one header, and has to arrive: else silence proves nothing.
 */

declare const proof: unique symbol;
/** Proof that this browser held the frame. Only `tryFrames` makes one. */
export interface FramePass {
	readonly [proof]: true;
}
/**
 * `open`: the frame got out, and a part can never be shown in this browser. `unsure`: something
 * went wrong on the way; the next call tries again. The page says the same for both.
 */
export type FrameTrial =
	| { ok: true; pass: FramePass }
	| { ok: false; why: "open" | "unsure" };

/** The parts of the page's document that are used, so that no DOM is needed. */
interface TrialElement {
	src: string;
	hidden: boolean;
	setAttribute(name: string, value: string): void;
	addEventListener(type: "load", listener: () => void): void;
	remove(): void;
}
interface TrialDocument {
	readonly body: { append(element: TrialElement): void };
	createElement(name: "iframe"): TrialElement;
}

/** How long the two frames may take, from the moment they stand on the page. */
const MOVE_MS = 5_000;
const ROUTE = "api/spaces/frame-test";

const passes = new WeakSet<object>();
/** Whether this is what `tryFrames` gave to this page, and nothing that looks like it. */
export const isPass = (pass: unknown): pass is FramePass =>
	typeof pass === "object" && pass !== null && passes.has(pass);

let known: Promise<FrameTrial> | undefined;

/** The answer for this page, for as long as it stays loaded: it is tried once. */
export function tryFrames(): Promise<FrameTrial> {
	if (!known) {
		const mine = run().catch((): FrameTrial => ({ ok: false, why: "unsure" }));
		known = mine;
		mine.then((trial) => {
			if (!trial.ok && trial.why === "unsure" && known === mine)
				known = undefined;
		});
	}
	return known;
}

async function run(): Promise<FrameTrial> {
	const { test } = await ask("POST", ROUTE);
	if (typeof test !== "string" || !/^[0-9a-f-]{36}$/.test(test))
		throw new Error("the server gave no test");
	const moved = await watchBoth(`${ROUTE}/${test}`);
	const seen: Partial<TrialResult> = await ask("DELETE", `${ROUTE}/${test}`);
	if (seen.guarded === true) return { ok: false, why: "open" };
	if (!moved || seen.guarded !== false || seen.control !== true)
		return { ok: false, why: "unsure" };
	const pass = Object.freeze({}) as FramePass;
	passes.add(pass);
	return { ok: true, pass };
}

async function ask(
	method: string,
	path: string,
): Promise<Record<string, unknown>> {
	const response = await fetch(path, {
		method,
		cache: "no-store",
		signal: AbortSignal.timeout(MOVE_MS),
	});
	if (!response.ok) throw new Error(`the test of frames: ${response.status}`);
	return (await response.json()) as Record<string, unknown>;
}

/**
 * Whether both frames were through with their move in time. A frame says `load` a second time when
 * it stands somewhere else, or on the browser's own page about a move that was refused. Whoever
 * arrived has been counted before that.
 */
async function watchBoth(base: string): Promise<boolean> {
	const { document } = globalThis as unknown as { document: TrialDocument };
	const frames: TrialElement[] = [];
	const through = (name: keyof TrialResult) =>
		new Promise<void>((resolve) => {
			const frame = document.createElement("iframe");
			let loads = 0;
			frame.addEventListener("load", () => {
				loads += 1;
				if (loads === 2) resolve();
			});
			frame.hidden = true;
			frame.setAttribute("sandbox", "allow-scripts allow-same-origin");
			frame.setAttribute("title", "");
			frame.src = `${base}/${name}`;
			frames.push(frame);
			document.body.append(frame);
		});
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		return await Promise.race([
			Promise.all([through("guarded"), through("control")]).then(() => true),
			new Promise<boolean>((resolve) => {
				timer = setTimeout(resolve, MOVE_MS, false);
			}),
		]);
	} finally {
		clearTimeout(timer);
		for (const frame of frames) frame.remove();
	}
}
