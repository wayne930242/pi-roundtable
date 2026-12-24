/** The parts of an `<iframe>` and of the page's window that a hosted part uses: no DOM is needed. */
export interface FrameElement {
	readonly contentWindow: {
		postMessage(
			message: string,
			options: { targetOrigin: string; transfer: MessagePort[] },
		): void;
	} | null;
	/** Set by the host, so that the browser can tell the page which frame kept it waiting. */
	name: string;
	getBoundingClientRect(): { readonly top: number };
	addEventListener(type: "load", listener: () => void): void;
	removeEventListener(type: "load", listener: () => void): void;
}
export interface FrameMessage {
	readonly source: unknown;
	readonly origin: string;
	readonly data: unknown;
}
interface PageEvents {
	message: FrameMessage;
	keydown: { readonly key: string };
	focusin: { readonly target: unknown };
	focusout: { readonly target: unknown };
	pointerdown: { readonly target: unknown };
}
export interface PageWindow {
	readonly document: { readonly activeElement: unknown };
	readonly navigator: { readonly userActivation?: Activation };
	/** Chromium's, which names the frame a long piece of work was done in. */
	readonly PerformanceObserver?: new (
		told: (list: { getEntries(): readonly unknown[] }) => void,
	) => { observe(options: { type: string }): void; disconnect(): void };
	addEventListener<K extends keyof PageEvents>(
		type: K,
		listener: (event: PageEvents[K]) => void,
		capture?: boolean,
	): void;
	removeEventListener<K extends keyof PageEvents>(
		type: K,
		listener: (event: PageEvents[K]) => void,
		capture?: boolean,
	): void;
}
export interface Activation {
	readonly isActive: boolean;
}

export interface Clock {
	now(): number;
	/** Runs `work` after `ms`, and returns what cancels it. */
	after(ms: number, work: () => void): () => void;
}
export const realClock: Clock = {
	now: () => performance.now(),
	after(ms, work) {
		const timer = setTimeout(work, ms);
		return () => clearTimeout(timer);
	},
};
