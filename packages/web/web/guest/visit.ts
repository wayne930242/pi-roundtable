import type { SpaceCard, SpacesView } from "../../src/api-types.ts";
import type { GuestMe, GuestSignedOut } from "../../src/guests/api-types.ts";
import { ApiFailure } from "../lib/api-failure.ts";
import { keyOf, keysOf, local, SPACES } from "../lib/pocket-device.ts";
import { signal } from "../lib/signal.ts";
import { Device } from "../space/device.ts";
import { OpenSpace } from "../space/open-space.ts";

export type RequestPage = (
	path: string,
	init: RequestInit,
) => Promise<Response>;
const wanted = () => /^#\/([\da-f-]{36})$/.exec(location.hash)?.[1];
const mark = (id?: string) =>
	history.replaceState(
		null,
		"",
		`${location.pathname}${location.search}${id ? `#/${id}` : ""}`,
	);

/** A login owns the book, its pending answers and its notices. Only an explicit logout erases words. */
export class Visit {
	readonly #signal = signal();
	readonly subscribe = this.#signal.subscribe;
	revision = 0;
	me?: GuestMe;
	cards?: SpaceCard[];
	space?: OpenSpace;
	endedBy?: string;
	expired = false;
	away = false;
	stopped = false;
	left = false;
	#session = new AbortController();
	#device?: Device;
	#open = new Map<string, OpenSpace>();
	#reading?: Promise<void>;
	#checking?: Promise<void>;
	#identifying = false;
	#generation = 0;
	constructor(
		private readonly request: RequestPage = (path, init) => fetch(path, init),
	) {}
	#emit() {
		this.revision++;
		this.#signal.emit();
	}
	#drop() {
		this.#generation++;
		this.#session.abort();
		this.#session = new AbortController();
		this.#open.clear();
		this.#device = undefined;
		this.space = undefined;
		this.cards = undefined;
		this.me = undefined;
		this.expired = false;
		this.away = false;
		this.stopped = false;
	}
	async #read<T>(path: string, method = "GET", body?: unknown): Promise<T> {
		const me = this.me;
		const signal = this.#session.signal;
		const response = await this.request(path, {
			method,
			cache: "no-store",
			signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]),
			headers: {
				...(me && path !== "/api/me" && { "x-space-guest": me.id }),
				...(body !== undefined && { "content-type": "application/json" }),
			},
			...(body !== undefined && { body: JSON.stringify(body) }),
		});
		const answer = await response.json().catch(() => undefined);
		signal.throwIfAborted();
		if (response.status === 401) {
			const code = (answer as GuestSignedOut | undefined)?.code;
			if (code === "ended") {
				this.endedBy = me?.ownerName ?? "";
				this.#drop();
				mark();
			} else if (code === "expired" && me) {
				this.#identifying = false;
				this.expired = true;
				this.away = false;
			} else if (path === "/api/me" && !this.expired) {
				this.#drop();
				this.left = true;
				mark();
			} else if (!this.expired) {
				// Hide the old page while checking. The replacement read must not wait on itself.
				if (!this.#checking) {
					this.#identifying = true;
					this.#emit();
					this.#checking = this.#identify(true).finally(() => {
						this.#checking = undefined;
					});
				}
				if (this.#identifying) await this.#checking;
				else {
					this.#drop();
					this.away = true;
				}
			}
			this.#emit();
		}
		if (!response.ok || answer === undefined)
			throw new ApiFailure(
				"Request failed",
				undefined,
				response.status,
				answer,
			);
		return answer as T;
	}
	get checking() {
		return this.#identifying;
	}
	async #identify(replacing = false) {
		try {
			const me = await this.#read<GuestMe>("/api/me");
			if (this.endedBy !== undefined || this.expired) return;
			if (replacing) {
				this.#drop();
				mark();
			}
			this.#identifying = false;
			this.me = me;
			this.#device = new Device(me.id);
			this.#emit();
			await this.#shelf();
		} catch {
			this.#identifying = false;
			if (!this.left && this.endedBy === undefined && !this.expired) {
				if (replacing) this.#drop();
				this.away = true;
				this.#emit();
			}
		}
	}
	refresh(): Promise<void> {
		if (this.left || this.endedBy !== undefined || this.expired)
			return Promise.resolve();
		if (this.#checking) return this.#checking;
		this.#reading ??= (this.me ? this.#shelf() : this.#identify()).finally(
			() => {
				this.#reading = undefined;
			},
		);
		return this.#reading;
	}
	async #shelf() {
		const generation = this.#generation;
		try {
			const { spaces } = await this.#read<SpacesView>("/api/spaces");
			if (generation !== this.#generation || this.expired) return;
			this.cards = spaces;
			for (const id of this.#open.keys())
				if (!spaces.some((card) => card.id === id)) this.#open.delete(id);
			this.away = false;
			const id =
				wanted() ??
				(!this.stopped && spaces.length === 1 ? spaces[0]?.id : undefined);
			if (id && !spaces.some((card) => card.id === id)) {
				this.#stop(id);
				return;
			}
			if (!id) {
				this.space = undefined;
				this.#emit();
				return;
			}
			await this.open(id);
		} catch {
			if (generation === this.#generation && !this.expired) {
				this.away = true;
				this.#emit();
			}
		}
	}
	#stop(id: string) {
		this.#open.delete(id);
		this.cards = this.cards?.filter((card) => card.id !== id);
		this.space = undefined;
		this.stopped = true;
		mark();
		this.#emit();
	}
	async open(id: string) {
		const device = this.#device;
		const me = this.me;
		if (!device || !me || !this.cards?.some((card) => card.id === id)) return;
		const ended = this.#session.signal;
		const server = {
			ask: async <T>(
				path: string,
				{ method, body }: { method?: string; body?: unknown } = {},
			) => {
				ended.throwIfAborted();
				if (this.expired) throw new ApiFailure("Expired", undefined, 401);
				try {
					return await this.#read<T>(`/api/${path}`, method, body);
				} catch (error) {
					if (
						!ended.aborted &&
						error instanceof ApiFailure &&
						error.status === 404 &&
						this.space?.id === id
					)
						this.#stop(id);
					throw error;
				}
			},
		};
		const space =
			this.#open.get(id) ??
			new OpenSpace(id, { server, device, guest: me.id, ended });
		this.#open.set(id, space);
		this.space = space;
		this.stopped = false;
		mark(id);
		this.#emit();
		space.follow();
		await space.load();
	}
	back() {
		this.space = undefined;
		mark();
		this.#emit();
	}
	preview() {
		for (const space of this.#open.values())
			for (const key of space.held()) {
				const [, part, el] = key.split("/");
				if (part !== "words" || !el) continue;
				const words = space.words(el);
				for (const id of words.kinds()) {
					const text = Object.values(words.typed(id))
						.filter(Boolean)
						.join(" / ");
					if (text) return `${space.kind(id)?.name ?? ""} ${text}`;
				}
			}
		return undefined;
	}
	hasWords() {
		return (
			[...this.#open.values()].some((space) => space.held().length > 0) ||
			!!this.#device?.names().some((name) => /\/(words|kept)\//.test(name))
		);
	}
	async logout() {
		const me = this.me;
		if (!me) return;
		await this.#read("/auth/logout", "POST");
		if (me !== this.me) return;
		const storage = local();
		this.#drop();
		this.left = true;
		mark();
		if (storage) {
			const prefix = keyOf(me.id, "", SPACES);
			for (const key of keysOf(storage))
				if (key.startsWith(prefix)) storage.removeItem(key);
		}
		this.#emit();
	}
	watch() {
		const check = () => {
			if (document.visibilityState !== "hidden") void this.refresh();
		};
		check();
		const timer = setInterval(check, 30000);
		document.addEventListener("visibilitychange", check);
		window.addEventListener("hashchange", check);
		window.addEventListener("pageshow", check);
		return () => {
			clearInterval(timer);
			document.removeEventListener("visibilitychange", check);
			window.removeEventListener("hashchange", check);
			window.removeEventListener("pageshow", check);
		};
	}
}
