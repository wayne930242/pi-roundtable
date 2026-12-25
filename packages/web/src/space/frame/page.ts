/** The parts of an `<iframe>` and of the page's window that a hosted part uses: no DOM is needed. */
export interface FrameElement {
	readonly contentWindow: {
		postMessage(
			message: string,
			options: { targetOrigin: string; transfer: MessagePort[] },
		): void;
	} | null;
	getAttribute(name: string): string | null;
	getAttributeNames(): readonly string[];
	getBoundingClientRect(): { readonly top: number };
	addEventListener(type: "load", listener: () => void): void;
	removeEventListener(type: "load", listener: () => void): void;
}
export interface FrameMessage {
	readonly source: unknown;
	readonly origin: string;
	readonly data: unknown;
}
export interface KeyPress {
	readonly key: string;
	/** True once the page took the key for itself, which any of its listeners may still do. */
	readonly defaultPrevented: boolean;
}
interface PageEvents {
	message: FrameMessage;
	keydown: KeyPress;
	focusin: { readonly target: unknown };
	focusout: { readonly target: unknown };
	pointerdown: { readonly target: unknown };
}
export interface PageWindow {
	readonly document: { readonly activeElement: unknown };
	readonly navigator: { readonly userActivation?: Activation };
	/** Chromium tells of each long piece of work by it. */
	readonly PerformanceObserver?: new (
		told: (list: {
			getEntries(): readonly { readonly duration: number }[];
		}) => void,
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
