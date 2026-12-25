// Where the talk with the Helper stands: at its end, above the box he types in, for as long as he does
// not read further up. happy-dom lays nothing out, so the heights are those the test gives.
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { builderServer } from "./builder-fixture.ts";
import { type HelperPage, helperPage } from "./panel-fixture.tsx";

const LOG = ".space-log";
/** The heights of the log's own box, none while its panel is not drawn, and of what is in it. */
const size = { room: 300, tall: 900 };
let top = 0;
const end = () => (size.room ? size.tall - size.room : 0);

/** The browser's observer: it tells of each element once at first, and then when its size changed. */
class Sizes {
	static readonly all = new Set<Sizes>();
	readonly #seen = new Map<Element, number>();
	constructor(private readonly tell: (entries: { target: Element }[]) => void) {
		Sizes.all.add(this);
	}
	observe(target: Element): void {
		this.#seen.set(target, Number.NaN);
	}
	unobserve(target: Element): void {
		this.#seen.delete(target);
	}
	disconnect(): void {
		this.#seen.clear();
	}
	look(): void {
		const entries = [...this.#seen].flatMap(([target, was]) => {
			const now = target.matches(LOG) ? size.room : size.tall;
			this.#seen.set(target, now);
			return now === was ? [] : [{ target }];
		});
		if (entries.length) this.tell(entries);
	}
}

/** Gives the log its heights and its place, and every other element none. */
function layOut(): () => void {
	const proto = HTMLElement.prototype;
	const measures: Record<string, PropertyDescriptor> = {
		clientHeight: { get: () => size.room },
		scrollHeight: { get: () => (size.room ? size.tall : 0) },
		scrollTop: {
			get: () => top,
			set(this: HTMLElement, to: number) {
				top = Math.max(0, Math.min(to, end()));
				this.dispatchEvent(new Event("scroll"));
			},
		},
		scrollTo: {
			value(this: HTMLElement, { top: to = 0 }: ScrollToOptions) {
				this.scrollTop = to;
			},
		},
	};
	const before = Object.keys(measures).map(
		(name) => [name, Object.getOwnPropertyDescriptor(proto, name)] as const,
	);
	for (const [name, { get, set, value }] of Object.entries(measures))
		Object.defineProperty(proto, name, {
			configurable: true,
			...(value
				? { value }
				: {
						get(this: HTMLElement) {
							return this.matches(LOG) ? get?.call(this) : 0;
						},
						set(this: HTMLElement, to: number) {
							if (this.matches(LOG)) set?.call(this, to);
						},
					}),
		});
	return () => {
		for (const [name, value] of before) {
			Reflect.deleteProperty(proto, name);
			if (value) Object.defineProperty(proto, name, value);
		}
	};
}

let f: HelperPage;
let b: ReturnType<typeof builderServer>;
let restore: () => void;
beforeAll(async () => {
	f = await helperPage();
	restore = layOut();
	Object.assign(globalThis, { ResizeObserver: Sizes });
});
afterEach(async () => {
	await f.reset();
	Object.assign(size, { room: 300, tall: 900 });
	top = 0;
	Sizes.all.clear();
});
afterAll(async () => {
	restore();
	await f.close();
});

const laidOut = () =>
	f.page.act(() => {
		for (const one of Sizes.all) one.look();
	});
/** What is in the log grows by so much. */
const grows = async (by: number) => {
	size.tall += by;
	await laidOut();
};
const scrolls = (to: number) =>
	f.page.act(() => {
		const log = f.find(LOG);
		if (log) log.scrollTop = to;
	});
const start = async (width = 390) => {
	b = builderServer();
	await f.start({ over: b, width });
	await f.enter();
	await f.tell("A page for my walks");
	await laidOut();
};

for (const width of [390, 1280])
	test(`what comes at the end stands clear above the box at ${width} px: the drawing, a failure, the steps, and what to do once it is up`, async () => {
		await start(width);
		b.draw();
		await f.told();
		await grows(500);
		expect(top).toBe(end());
		b.fail("not_working");
		await f.told();
		await grows(90);
		expect(top).toBe(end());
		await f.press("Try again");
		await f.settle(5);
		await grows(60);
		expect(top).toBe(end());
		b.live();
		await f.told();
		await grows(40);
		// Its two buttons come only once the page has the new version.
		await grows(44);
		expect(top).toBe(end());
	});

test("while he reads further up nothing moves, until he is at the end again", async () => {
	await start();
	await scrolls(120);
	b.draw();
	await f.told();
	await grows(500);
	expect(top).toBe(120);
	await scrolls(600);
	await grows(30);
	expect(top).toBe(600);
	await scrolls(end());
	await grows(80);
	expect(top).toBe(end());
});

test("what he opens himself in a drawing stays where he opened it", async () => {
	await start();
	const here = ["One", "Two", "Three", "Four", "Five", "Six", "Seven"];
	b.draw({ also: { pages: [], kinds: [], added: [], here } });
	await f.told();
	await grows(500);
	const was = top;
	expect(was).toBe(end());
	await f.page.click(f.find(".space-here summary"));
	await grows(400);
	expect(top).toBe(was);
});

test("opened again it stands at its end, also on a phone, where the panel is drawn only after its words", async () => {
	await start();
	await scrolls(0);
	await f.press("Back");
	await f.until(() => !f.find(".space-helper"), "away");
	size.room = 0;
	await f.enter();
	size.room = 300;
	await laidOut();
	expect(top).toBe(end());
});

test("a box that grows with his words does not cover the end", async () => {
	await start();
	size.room = 220;
	await laidOut();
	expect(top).toBe(end());
});
