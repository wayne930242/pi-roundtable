import type { SpaceRecord } from "../space/api-types.ts";
import { hostPart } from "../space/frame/host.ts";
import type { FrameMessage } from "../space/frame/page.ts";
import { type FramePass, tryFrames } from "../space/frame/trial.ts";
import type {
	FrameChange,
	FrameWrite,
	WriteAnswer,
} from "../space/frame/writes.ts";
import {
	type FromFrame,
	type HandAct,
	type Look,
	READY,
	readToFrame,
	type ToFrame,
} from "../space/frame-protocol.ts";
import type { QueryAnswer } from "../space/types.ts";
import { frameWorld } from "./frame-world.ts";

export const look: Look = { night: false, width: 390, lang: "en", tokens: {} };
export const answer = (id: string, kind: string): QueryAnswer => ({
	name: "Weight",
	value: 71,
	text: "71",
	at: null,
	when: "",
	rows: [
		{
			id,
			kind,
			at: "2026-12-01T08:00:00Z",
			when: "Dec 1",
			text: "71",
			value: 71,
			vals: { kg: 71 },
			version: 1,
		},
	],
});

/** Time that passes only when told to. */
function handClock() {
	let at = 0;
	let timers: { due: number; work: () => void }[] = [];
	return {
		now: () => at,
		after(ms: number, work: () => void) {
			const timer = { due: at + ms, work };
			timers.push(timer);
			return () => {
				timers = timers.filter((one) => one !== timer);
			};
		},
		pass(ms: number) {
			const until = at + ms;
			for (;;) {
				const next = timers
					.filter(({ due }) => due <= until)
					.sort((a, b) => a.due - b.due)[0];
				if (!next) break;
				at = Math.max(at, next.due);
				timers = timers.filter((one) => one !== next);
				next.work();
			}
			at = until;
		},
		/** The machine slept: the timers are late. */
		sleep(ms: number) {
			at += ms;
			this.pass(0);
		},
	};
}

/** Lets the messages of a port arrive. */
export const arrive = () => Bun.sleep(5);

/** The record a server makes of an entry. */
export const savedOf = (write: FrameWrite): SpaceRecord => ({
	id: write.do === "add" ? "new" : write.record,
	kind: write.do === "add" ? write.kind : "kg",
	at: "2026-12-01T08:00:00Z",
	when: "Dec 1",
	text: String(write.vals.kg),
	value: Number(write.vals.kg),
	vals: write.vals,
	version: write.do === "add" ? 1 : write.version + 1,
});

/**
 * Two ports as Chromium's: each message says whether the person did something in the frame it came
 * from. `active` is null for a sender that leaves the word out.
 */
function channelOf(state: { active: boolean | null }) {
	class Port {
		other: Port | undefined;
		onmessage: ((event: object) => void) | null = null;
		closed = false;
		postMessage(data: unknown) {
			const userActivation =
				state.active === null ? null : { isActive: state.active };
			queueMicrotask(() => {
				if (this.closed || this.other?.closed) return;
				this.other?.onmessage?.({ data, userActivation });
			});
		}
		close() {
			this.closed = true;
		}
	}
	return class {
		port1 = new Port();
		port2 = new Port();
		constructor() {
			this.port1.other = this.port2;
			this.port2.other = this.port1;
		}
	};
}

let pass: Promise<FramePass> | undefined;
/** The one way to a pass, in a browser that holds a frame. */
export function passOfPage(): Promise<FramePass> {
	pass ??= (async () => {
		const world = frameWorld();
		try {
			const trial = await tryFrames();
			if (!trial.ok) throw new Error("the made-up browser holds no frame");
			return trial.pass;
		} finally {
			world.leave();
		}
	})();
	return pass;
}

interface Told {
	getEntries(): readonly { readonly duration: number }[];
}
export interface HostSetup {
	write?: (write: FrameWrite) => Promise<WriteAnswer>;
	confirm?: (change: FrameChange) => Promise<boolean>;
	/** What the `<iframe>` carries. */
	attributes?: Record<string, string>;
}
const ATTRIBUTES = { sandbox: "allow-scripts", referrerpolicy: "no-referrer" };
/** One hosted part between a made-up frame and a made-up page. */
export async function hostSetup({
	write,
	confirm,
	attributes = ATTRIBUTES,
}: HostSetup = {}) {
	const clock = handClock();
	const loads = new Set<() => void>();
	const listeners = new Map<string, Set<(event: never) => void>>();
	const of = (type: string) => {
		const some = listeners.get(type) ?? new Set();
		listeners.set(type, some);
		return some;
	};
	const seen = {
		heights: [] as number[],
		kept: [] as string[],
		errors: [] as [string, number | undefined][],
		ends: [] as string[],
		writes: [] as FrameWrite[],
		confirms: [] as FrameChange[],
		added: [] as SpaceRecord[],
		escapes: 0,
		ready: 0,
	};
	const posted: { text: string; targetOrigin: string; port: MessagePort }[] =
		[];
	const contentWindow = {
		postMessage(
			text: string,
			{
				targetOrigin,
				transfer,
			}: { targetOrigin: string; transfer: MessagePort[] },
		) {
			const [port] = transfer;
			if (!port) throw new Error("no port");
			posted.push({ text, targetOrigin, port });
		},
	};
	const frame = {
		contentWindow,
		tagName: "IFRAME",
		getAttribute: (name: string) => attributes[name] ?? null,
		getAttributeNames: () => Object.keys(attributes),
		getBoundingClientRect: () => ({ top: state.top }),
		addEventListener: (_type: "load", listener: () => void) =>
			loads.add(listener),
		removeEventListener: (_type: "load", listener: () => void) =>
			loads.delete(listener),
	};
	const state = {
		/** What the browser says of the frame, and of the page. */
		active: true as boolean | null,
		pressed: true,
		/** Where the frame begins in the window. */
		top: 100,
		/** Hears of long pieces of work. */
		told: undefined as ((list: Told) => void) | undefined,
		data: { kg_all: answer("r1", "kg") } as Record<string, QueryAnswer>,
	};
	const page = {
		document: { activeElement: frame as unknown },
		navigator: {
			get userActivation() {
				return { isActive: state.pressed };
			},
		},
		PerformanceObserver: class {
			constructor(told: (list: Told) => void) {
				state.told = told;
			}
			observe = () => undefined;
			disconnect = () => {
				state.told = undefined;
			};
		},
		addEventListener: (type: string, listener: (event: never) => void) => {
			of(type).add(listener);
		},
		removeEventListener: (type: string, listener: (event: never) => void) => {
			of(type).delete(listener);
		},
	};
	const happen = (type: string, event: object) => {
		for (const listener of [...of(type)]) listener(event as never);
	};
	const genuine = await passOfPage();
	const part = hostPart({
		pass: genuine,
		frame,
		page,
		start: () => ({ data: state.data, look, can: { add: true, change: true } }),
		adds: ["kg"],
		changes: ["kg"],
		confirm: async (change) => {
			seen.confirms.push(change);
			return confirm ? confirm(change) : true;
		},
		write: async (words) => {
			seen.writes.push(words);
			return (await write?.(words)) ?? { ok: true, saved: savedOf(words) };
		},
		onAdded: (record) => seen.added.push(record),
		onReady: () => {
			seen.ready += 1;
		},
		onHeight: (px) => seen.heights.push(px),
		onKeep: (text) => seen.kept.push(text),
		onError: (text, line) => seen.errors.push([text, line]),
		onEscape: () => {
			seen.escapes += 1;
		},
		onEnd: (reason) => seen.ends.push(reason),
		clock,
	});
	const load = () => {
		for (const listener of [...loads]) listener();
	};
	const say = (event: Partial<FrameMessage> = {}) => {
		happen("message", {
			source: contentWindow,
			origin: "null",
			data: READY,
			...event,
		});
	};
	const open = () => {
		const real = globalThis.MessageChannel;
		globalThis.MessageChannel = channelOf(
			state,
		) as unknown as typeof MessageChannel;
		try {
			load();
			say();
		} finally {
			globalThis.MessageChannel = real;
		}
		const port = posted[0]?.port;
		if (!port) throw new Error("the page sent no port");
		const got: ToFrame[] = [];
		port.onmessage = (event: { data: unknown }) => {
			const read = readToFrame(event.data);
			if (read.ok) got.push(read.message);
		};
		const init = readToFrame(posted[0]?.text);
		const hand =
			init.ok && init.message.t === "init" ? init.message.hand : "none";
		const send = async (...messages: (FromFrame | string | object)[]) => {
			for (const message of messages)
				port.postMessage(
					typeof message === "string" ? message : JSON.stringify(message),
				);
			await arrive();
		};
		const did = (...acts: HandAct[]) =>
			send(...acts.map((did): FromFrame => ({ t: "hand", hand, did })));
		return {
			got,
			send,
			/** What the boot says of the person. */
			did,
			press: () => did("down", "up"),
			raw: async (data: unknown) => {
				port.postMessage(data);
				await arrive();
			},
		};
	};
	return {
		part,
		clock,
		seen,
		posted,
		state,
		load,
		say,
		open,
		loads,
		frame,
		page,
		happen,
		/** How many listeners it has on the page. */
		listening: () =>
			[...listeners.values()].reduce((n, { size }) => n + size, 0),
	};
}
