// A page with custom parts and no frame: what `tryFrames` answers, and what a frame would say, come
// from the test. The writes go by the real desk (`src/space/frame/writes.ts`); the frame itself is
// tested in `src/space/frame`, and the page with a real one in `src/space/frame/page.docker.test.ts`.

import type {
	EndReason,
	HostedPartOptions,
} from "../../../src/space/frame/host.ts";
import type { FrameTrial } from "../../../src/space/frame/trial.ts";
import {
	type Asked,
	type WriteAnswer,
	writeDesk,
} from "../../../src/space/frame/writes.ts";
import type { FrameData } from "../../../src/space/frame-protocol.ts";
import type { El, Id, SpaceDef } from "../../../src/space/types.ts";
import { partsPage, spaceOf } from "../parts/extra/parts-fixture.tsx";

export const CODE = "c".repeat(64);
export const custom = (more: object = {}): El => ({
	type: "Custom",
	props: {
		title: "Map",
		code: CODE,
		height: 320,
		reads: ["places"],
		adds: ["place"],
		changes: ["place"],
		...more,
	},
});
/** A page with a custom part and a table beside it. */
export const mapped = (more: object = {}): SpaceDef =>
	spaceOf({ map: custom(more), count: counted });
export const counted: El = {
	type: "Numbers",
	props: { lead: "count", rest: [] },
};

type Start = ReturnType<HostedPartOptions["start"]>;
/** One call of `hostPart`, with what the page told the part since. */
export interface Hosted {
	options: HostedPartOptions;
	frame: HTMLIFrameElement;
	/** The attributes it had by then. */
	attributes: Record<string, string>;
	data: FrameData[];
	looks: object[];
	visible: boolean[];
	closed: boolean;
	over: boolean;
}

export async function customPage() {
	const f = await partsPage();
	const settings = (
		window as unknown as {
			happyDOM: { settings: { disableIframePageLoading: boolean } };
		}
	).happyDOM.settings;
	settings.disableIframePageLoading = true;
	// It says so of each frame, at length.
	const { error } = console;
	console.error = (...said: unknown[]) => {
		if (!/Iframe page loading is disabled/.test(String(said[0])))
			error(...said);
	};
	const { bridge } = await import("./bridge.ts");
	const { Loads } = await import("./loads.ts");
	const { Trial } = await import("./trial.ts");
	const hosted: Hosted[] = [];
	const pass = { ok: true, pass: {} } as unknown as FrameTrial;
	const answers: FrameTrial[] = [];
	const seen = { trials: 0 };
	/** Whether a box is in sight, as the browser would tell. */
	let sights: { box: Element; tell(seen: boolean): void }[] = [];
	const Observer = globalThis.IntersectionObserver;
	globalThis.IntersectionObserver = class {
		constructor(private readonly told: IntersectionObserverCallback) {}
		observe(box: Element) {
			sights.push({
				box,
				tell: (isIntersecting) =>
					this.told(
						[{ isIntersecting } as IntersectionObserverEntry],
						this as never,
					),
			});
		}
		disconnect() {
			sights = sights.filter(({ tell }) => !tell);
		}
		unobserve() {}
		takeRecords() {
			return [];
		}
	} as never;

	bridge.hostPart = (options) => {
		const frame = options.frame as unknown as HTMLIFrameElement;
		const one: Hosted = {
			options,
			frame,
			attributes: Object.fromEntries(
				frame
					.getAttributeNames()
					.map((name) => [name, frame.getAttribute(name) ?? ""]),
			),
			data: [],
			looks: [],
			visible: [],
			closed: false,
			over: false,
		};
		hosted.push(one);
		return {
			data: (data) => void one.data.push(data),
			look: (look) => void one.looks.push(look),
			visible: (visible) => void one.visible.push(visible),
			close: () => {
				one.closed = true;
			},
		};
	};
	/** The page as it is after it was loaded, with the notes that the tab has kept. */
	const loaded = () => {
		bridge.trial = new Trial(async () => {
			seen.trials += 1;
			return answers.shift() ?? pass;
		});
		bridge.loads.close();
		bridge.loads = new Loads(sessionStorage);
	};
	loaded();
	const last = (): Hosted => {
		const one = hosted.at(-1);
		if (!one) throw new Error("no part was hosted");
		return one;
	};
	const ask = (message: Asked, one = last()) => {
		const { data, can } = one.options.start();
		return writeDesk(one.options, {
			can,
			given: one.data.at(-1) ?? data,
			spend: () => undefined,
			asking: () => {},
			live: () => !one.over && !one.closed,
		})(message);
	};
	return Object.assign(f, {
		hosted,
		answers,
		seen,
		last,
		loaded,
		frame: () => f.find<HTMLIFrameElement>("iframe"),
		/** The part says that it is ready: what it is given then. */
		async ready(one = last()): Promise<Start> {
			let start: Start | undefined;
			await f.page.act(() => {
				start = one.options.start();
				one.options.onReady?.();
			});
			if (!start) throw new Error("no start");
			return start;
		},
		/** What the part asks for by a press of his, over the real desk. */
		ask,
		/** The same for a change, once the page asks him; `answer` is what becomes of it. */
		async change(message: Asked) {
			let answer = Promise.resolve<WriteAnswer>({ ok: false });
			await f.page.act(async () => {
				answer = ask(message);
				await Bun.sleep(5);
			});
			return { answer };
		},
		async end(reason: EndReason, one = last()) {
			one.over = true;
			await f.page.act(() => one.options.onEnd(reason));
		},
		async sight(seen: boolean) {
			await f.page.act(() => {
				for (const { tell } of sights) tell(seen);
			});
		},
		height: (el: Id = "map") =>
			f
				.in(el, ".space-custom, .space-custom-shut")
				?.style.cssText.replaceAll(" ", ""),
		async restart() {
			await f.reset();
			sessionStorage.clear();
			hosted.length = 0;
			answers.length = 0;
			seen.trials = 0;
			loaded();
		},
		async leave() {
			globalThis.IntersectionObserver = Observer;
			console.error = error;
			bridge.loads.close();
			await f.close();
		},
	});
}
export type CustomPage = Awaited<ReturnType<typeof customPage>>;
