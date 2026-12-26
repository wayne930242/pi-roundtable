import {
	type Browser,
	launch,
	openPage,
	watch,
} from "../../frame/probe/cdp.mjs";
import type { Id } from "../../types.ts";
import type { CheckPage, Point, StepKey } from "../types.ts";

export const sleep = (ms: number) =>
	new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Something on the page gave no answer in time. */
export class Frozen extends Error {
	constructor() {
		super("the page gave no answer for ten seconds");
	}
}
const ANSWER_MS = 10_000;
async function within<T>(answer: Promise<T>): Promise<T> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const late = new Promise<never>((_, reject) => {
		timer = setTimeout(() => reject(new Frozen()), ANSWER_MS);
	});
	try {
		return await Promise.race([answer, late]);
	} finally {
		clearTimeout(timer);
	}
}

interface Context {
	id: number;
	session: string;
	frame: string;
}
/** The browser, and whose words are whose in it. */
export const trace: unknown[] = [];
export class Chromium {
	#browser: Browser | undefined;
	readonly #attached = new Set<string>();
	/** The own world of each frame, by the frame's id; the newest document's. */
	readonly contexts = new Map<string, Context>();

	async start(args: readonly string[]): Promise<void> {
		this.#browser = await launch({
			profile: "/tmp/profile",
			args: [
				// Nothing but this machine has a name in here.
				"--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
				...args,
			],
			listen: (method, params, session) => this.#hear(method, params, session),
		});
	}
	get #running(): Browser {
		if (!this.#browser) throw new Error("the browser was not started");
		return this.#browser;
	}
	#hear(
		method: string,
		params: Record<string, unknown>,
		session: string | undefined,
	): void {
		if (method === "Runtime.consoleAPICalled") {
			const text = (params.args as { value?: string }[])[0]?.value;
			if (typeof text === "string" && text.startsWith("TRACE "))
				trace.push(JSON.parse(text.slice(6)));
		}
		if (method === "Target.attachedToTarget") {
			const id = params.sessionId as string;
			if (this.#attached.has(id)) return;
			this.#attached.add(id);
			void watch(this.#running, id);
		} else if (method === "Runtime.executionContextCreated") {
			const { id, auxData } = params.context as {
				id: number;
				auxData?: { frameId?: string; isDefault?: boolean };
			};
			if (auxData?.isDefault && auxData.frameId && session)
				this.contexts.set(auxData.frameId, {
					id,
					session,
					frame: auxData.frameId,
				});
		}
	}
	send<T = Record<string, unknown>>(
		method: string,
		params: object = {},
		session?: string,
	): Promise<T> {
		return within(this.#running.send(method, params, session) as Promise<T>);
	}
	open(url: string) {
		return openPage(this.#running, url, this.#attached);
	}
	close(): Promise<void> {
		return this.#browser?.close() ?? Promise.resolve();
	}
}

const KEYS: Record<StepKey, { code: number; text?: string }> = {
	Enter: { code: 13, text: "\r" },
	Tab: { code: 9 },
	Escape: { code: 27 },
	ArrowLeft: { code: 37 },
	ArrowUp: { code: 38 },
	ArrowRight: { code: 39 },
	ArrowDown: { code: 40 },
};

export interface View {
	width: number;
	look: "day" | "night";
	data: "sample" | "empty";
}
const HEIGHT = 900;

/** The page of the check, open in one size and look. Whatever is done on it are real events. */
export class Tab {
	private constructor(
		readonly chromium: Chromium,
		readonly view: View,
		private readonly page: Awaited<ReturnType<Chromium["open"]>>,
	) {}

	static async open(chromium: Chromium, at: string, view: View): Promise<Tab> {
		const page = await chromium.open("about:blank");
		const tab = new Tab(chromium, view, page);
		await tab.send("Emulation.setTimezoneOverride", { timezoneId: "UTC" });
		await tab.send("Emulation.setDeviceMetricsOverride", {
			width: view.width,
			height: HEIGHT,
			deviceScaleFactor: 1,
			mobile: false,
		});
		await tab.send("Emulation.setEmulatedMedia", {
			features: [
				{
					name: "prefers-color-scheme",
					value: view.look === "night" ? "dark" : "light",
				},
				{ name: "prefers-reduced-motion", value: "reduce" },
			],
		});
		await tab.send("Page.navigate", { url: `${at}/?data=${view.data}` });
		return tab;
	}
	close(): Promise<unknown> {
		return this.page.close().catch(() => undefined);
	}
	send<T = Record<string, unknown>>(method: string, params: object = {}) {
		return this.chromium.send<T>(method, params, this.page.sessionId);
	}

	/** Asks the page's own script. */
	async ask<K extends keyof CheckPage>(
		what: K,
		...given: Parameters<CheckPage[K]>
	): Promise<ReturnType<CheckPage[K]>> {
		const { result, exceptionDetails } = await this.send<{
			result: { value?: unknown };
			exceptionDetails?: { exception?: { description?: string } };
		}>("Runtime.evaluate", {
			expression: `check.${what}(${given.map((one) => JSON.stringify(one)).join()})`,
			returnByValue: true,
		});
		if (exceptionDetails)
			throw new Error(
				`the page of the check failed at ${what}: ${exceptionDetails.exception?.description}`,
			);
		// SAFETY: the page is built from this very interface.
		return result.value as ReturnType<CheckPage[K]>;
	}
	/** Whether the page has drawn itself: before that there is nobody to ask. */
	async stands(): Promise<boolean> {
		const { result } = await this.send<{ result: { value?: unknown } }>(
			"Runtime.evaluate",
			{ expression: "typeof check", returnByValue: true },
		);
		return result.value === "object";
	}

	/** An unanswered change counts even before its buttons take a press. */
	async question(): Promise<boolean> {
		const { result } = await this.send<{ result: { value: boolean } }>(
			"Runtime.evaluate",
			{
				expression: '!!document.querySelector("dialog.space-ask[open]")',
				returnByValue: true,
			},
		);
		return result.value;
	}

	async click([x, y]: Point): Promise<void> {
		for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) {
			trace.push([Date.now(), this.view.width, type, x, y]);
			await this.send("Input.dispatchMouseEvent", {
				type,
				x,
				y,
				...(type !== "mouseMoved" && { button: "left", clickCount: 1 }),
			});
		}
	}
	async key(key: StepKey): Promise<void> {
		const { code, text } = KEYS[key];
		const about = { key, code: key, windowsVirtualKeyCode: code };
		await this.send("Input.dispatchKeyEvent", {
			type: text ? "keyDown" : "rawKeyDown",
			...about,
			...(text && { text }),
		});
		await this.send("Input.dispatchKeyEvent", { type: "keyUp", ...about });
	}
	async type(text: string): Promise<void> {
		await this.send("Input.insertText", { text });
	}

	/** The id of the frame that a part stands in; none where it has no frame. */
	async frameOf(el: Id): Promise<string | undefined> {
		const { result } = await this.send<{ result: { objectId?: string } }>(
			"Runtime.evaluate",
			{
				expression: `document.querySelector('[data-el="${el}"] iframe')`,
			},
		);
		if (!result.objectId) return undefined;
		const { node } = await this.send<{ node: { frameId?: string } }>(
			"DOM.describeNode",
			{ objectId: result.objectId },
		);
		return node.frameId;
	}
	/** A PNG of what is in view, as base64. */
	async picture(): Promise<string> {
		const { data } = await this.send<{ data: string }>(
			"Page.captureScreenshot",
			{ format: "png" },
		);
		return data;
	}
}

/** Asks until there is something, for as long as this. */
export async function until<T>(
	ask: () => Promise<T | undefined | false | "">,
	ms: number,
): Promise<T | undefined> {
	const end = Date.now() + ms;
	for (;;) {
		const value = await ask();
		if (value) return value;
		if (Date.now() > end) return undefined;
		await sleep(50);
	}
}
