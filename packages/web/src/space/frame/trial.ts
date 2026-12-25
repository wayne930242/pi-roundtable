/**
 * Whether this very browser holds a frame: asked at run time, because no list of browsers would
 * stay true, and because everything a part is given leaves with it where the answer is no.
 *
 * Two harmless frames of our own try to move to an address of our own server. One has the headers
 * of a part. Where the browser ends the connections of such a document, the server never hears of
 * it. The other lacks the one header, and has to arrive: else silence proves nothing.
 *
 * One request that got lost is silence too. So it takes three rounds without a word from the
 * guarded frame, each with its own other frame that did arrive; and any document of our own origin
 * that the page finds in the guarded frame is an arrival, whoever answered and whatever it says.
 *
 * A redirect to another host, such as that of a login, leaves nothing to read. The page's own policy
 * tells of it, if it has one that keeps frames at home: so a frame that leads abroad is tried as well,
 * and has to be refused.
 */

declare const proof: unique symbol;
/** Proof that this browser held the frame. Only `tryFrames` makes one. */
export interface FramePass {
	readonly [proof]: true;
}
/**
 * `open`: the frame got out, and a part can never be shown in this browser. `unsure`: something
 * went wrong on the way. The next call tries again, so the page may offer that; see the README.
 */
export type FrameTrial =
	| { ok: true; pass: FramePass }
	| { ok: false; why: "open" | "unsure" };

/** The parts of the page's document that are used, so that no DOM is needed. */
interface TrialElement {
	src: string;
	hidden: boolean;
	/** Null when the page may not read it. */
	readonly contentDocument: object | null;
	setAttribute(name: string, value: string): void;
	addEventListener(type: "load", listener: () => void): void;
	remove(): void;
}
type OnViolation = (event: {
	readonly effectiveDirective: string;
	readonly blockedURI: string;
}) => void;
interface TrialDocument {
	readonly body: { append(element: TrialElement): void };
	createElement(name: "iframe"): TrialElement;
	addEventListener(
		type: "securitypolicyviolation",
		listener: OnViolation,
	): void;
	removeEventListener(
		type: "securitypolicyviolation",
		listener: OnViolation,
	): void;
}

/** How long all the frames may take, from the moment the first stands on the page. */
const MOVE_MS = 5_000;
/** The rounds overlap, and what breaks connections for a moment does not hit all of them alike. */
const APART_MS = 100;
/** As many as the server's; fewer prove nothing. */
const ROUNDS = 3;
const ROUTE = "api/spaces/frame-test";
/** A host that nobody can ever have, so that nothing gets there where the policy is missing. */
const ABROAD = "https://frame-test.invalid";

const passes = new WeakSet<object>();
/** Whether this is what `tryFrames` gave to this page, and nothing that looks like it. */
export const isPass = (pass: unknown): pass is FramePass =>
	typeof pass === "object" && pass !== null && passes.has(pass);

let known: Promise<FrameTrial> | undefined;

/** The answer for this page, for as long as it stays loaded: it is tried once. */
export function tryFrames(guest?: string): Promise<FrameTrial> {
	if (!known) {
		const mine = run(guest).catch(
			(): FrameTrial => ({ ok: false, why: "unsure" }),
		);
		known = mine;
		mine.then((trial) => {
			if (!trial.ok && trial.why === "unsure" && known === mine)
				known = undefined;
		});
	}
	return known;
}

async function run(guest?: string): Promise<FrameTrial> {
	const { test, rounds } = await ask("POST", ROUTE, guest);
	if (!isNumber(test) || !Array.isArray(rounds) || rounds.length !== ROUNDS)
		throw new Error("the server gave no test");
	const { document } = globalThis as unknown as { document: TrialDocument };
	let strayed = false;
	let watched = false;
	const onViolation: OnViolation = ({ effectiveDirective, blockedURI }) => {
		if (effectiveDirective !== "frame-src") return;
		if (blockedURI.startsWith(ABROAD)) watched = true;
		else strayed = true;
	};
	document.addEventListener("securitypolicyviolation", onViolation);
	let found: "open" | "silent" | "unsure";
	let told: Record<string, unknown>;
	try {
		found = await watchAll(document, `${ROUTE}/${test}`, rounds);
		told = await ask("DELETE", `${ROUTE}/${test}`, guest);
	} finally {
		document.removeEventListener("securitypolicyviolation", onViolation);
	}
	const came: unknown[] = Array.isArray(told.rounds) ? told.rounds : [];
	const counted = (n: number, kind: Kind) =>
		(came[n] as Partial<Record<Kind, unknown>> | null | undefined)?.[kind];
	const all = Array.from({ length: ROUNDS }, (_, n) => n);
	if (
		found === "open" ||
		all.some((round) => counted(round, "guarded") === true)
	)
		return { ok: false, why: "open" };
	if (
		found !== "silent" ||
		strayed ||
		!watched ||
		came.length !== ROUNDS ||
		!all.every(
			(round) =>
				counted(round, "guarded") === false &&
				counted(round, "control") === true,
		)
	)
		return { ok: false, why: "unsure" };
	const pass = Object.freeze({}) as FramePass;
	passes.add(pass);
	return { ok: true, pass };
}

type Kind = "guarded" | "control";
const isNumber = (value: unknown): value is string =>
	typeof value === "string" && /^[0-9a-f-]{36}$/.test(value);

async function ask(
	method: string,
	path: string,
	guest?: string,
): Promise<Record<string, unknown>> {
	const response = await fetch(path, {
		method,
		...(guest && { headers: { "x-space-guest": guest } }),
		cache: "no-store",
		signal: AbortSignal.timeout(MOVE_MS),
	});
	if (!response.ok) throw new Error(`the test of frames: ${response.status}`);
	return (await response.json()) as Record<string, unknown>;
}

/**
 * What the page itself sees of the frames. `silent`: each was through with its move in time, and of
 * the documents that stand in them now it can read those of the control frames and no other.
 *
 * A frame says `load` a second time when it stands somewhere else, or on the browser's own page
 * about a move that was refused. Whoever arrived has been counted before that.
 */
async function watchAll(
	document: TrialDocument,
	base: string,
	rounds: readonly Partial<Record<Kind, unknown>>[],
): Promise<"open" | "silent" | "unsure"> {
	const frames: TrialElement[] = [];
	const stand = (src: string, sandbox: string, onLoad?: () => void) => {
		const frame = document.createElement("iframe");
		if (onLoad) frame.addEventListener("load", onLoad);
		frame.hidden = true;
		frame.setAttribute("sandbox", sandbox);
		frame.setAttribute("title", "");
		frame.src = src;
		frames.push(frame);
		document.body.append(frame);
		return frame;
	};
	const timers: ReturnType<typeof setTimeout>[] = [];
	const after = (ms: number) =>
		new Promise<void>((resolve) => {
			timers.push(setTimeout(resolve, ms));
		});
	/** Resolves with whether the page can read what stands in the frame after its move. */
	const moved = (number: unknown) =>
		new Promise<boolean>((resolve, reject) => {
			if (!isNumber(number)) {
				reject(new Error("the server gave no number"));
				return;
			}
			let loads = 0;
			const frame = stand(
				`${base}/${number}`,
				"allow-scripts allow-same-origin",
				() => {
					loads += 1;
					if (loads === 2) resolve(!!frame.contentDocument);
				},
			);
		});
	try {
		stand(`${ABROAD}/`, "");
		return await new Promise((resolve, reject) => {
			const round = async (n: number) => {
				await after(n * APART_MS);
				const { guarded, control } = rounds[n] ?? {};
				const watch = {
					guarded: async () => {
						const read = await moved(guarded);
						if (read) resolve("open");
						return !read;
					},
					control: () => moved(control),
				};
				// In no order that something on the way could count by.
				const kinds: Kind[] = ["guarded", "control"];
				if (Math.random() < 0.5) kinds.reverse();
				const each = await Promise.all(kinds.map((kind) => watch[kind]()));
				return each.every(Boolean);
			};
			Promise.all(rounds.map((_, n) => round(n))).then(
				(each) => resolve(each.every(Boolean) ? "silent" : "unsure"),
				reject,
			);
			after(MOVE_MS).then(() => resolve("unsure"));
		});
	} finally {
		for (const timer of timers) clearTimeout(timer);
		for (const frame of frames) frame.remove();
	}
}
