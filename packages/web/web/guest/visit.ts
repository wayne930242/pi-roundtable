import type { SpaceCard, SpacesView } from "../../src/api-types.ts";
import type { GuestMe, GuestSignedOut } from "../../src/guests/api-types.ts";
import { ApiFailure } from "../lib/api-failure.ts";
import { signal } from "../lib/signal.ts";
import type { Device } from "../space/device.ts";
import { OpenSpace } from "../space/open-space.ts";
import {
	discard,
	endOnDevice,
	hasEnded,
	openDevice,
	remaining,
} from "./drafts.ts";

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

/** A login owns the book, its pending answers and its notices. Only a confirmed discard or the end of that invitation erases words. */
export class Visit {
	readonly #signal = signal();
	readonly subscribe = this.#signal.subscribe;
	revision = 0;
	me?: GuestMe;
	cards?: SpaceCard[];
	space?: OpenSpace;
	endedBy?: string;
	endedLook?: Pick<GuestMe, "look" | "locale">;
	unsaved = "";
	#discarding: { pending: boolean } | undefined;
	expired = false;
	resumed = false;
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
	#drop(clear = false) {
		this.#device?.close();
		if (clear && this.me) discard(this.me.id);
		this.#discarding = undefined;
		this.#generation++;
		this.#session.abort();
		this.#session = new AbortController();
		this.#open.clear();
		this.#device = undefined;
		this.space = undefined;
		this.cards = undefined;
		this.me = undefined;
		this.expired = false;
		this.resumed = false;
		this.away = false;
		this.stopped = false;
	}
	#end(id: string, ownerName: string) {
		this.endedBy = ownerName;
		// A fresh page has no open drafts to show. Never open another account's copies here.
		if (this.me?.id === id)
			this.unsaved = remaining(this.#open.values(), this.#device);
		this.#drop();
		mark();
	}
	async #read<T>(path: string, method = "GET", body?: unknown): Promise<T> {
		const me = this.me;
		// A late answer to an earlier request cannot settle a newer sign-out.
		const failed =
			this.#discarding?.pending === false ? this.#discarding : undefined;
		const signal = this.#session.signal;
		const response = await this.request(path, {
			method,
			cache: "no-store",
			signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]),
			headers: {
				// A return check may discover a new login, but must not spend its ending.
				...(me && { "x-space-guest": me.id }),
				...(body !== undefined && { "content-type": "application/json" }),
			},
			...(body !== undefined && { body: JSON.stringify(body) }),
		});
		const answer = await response.json().catch(() => undefined);
		signal.throwIfAborted();
		if (
			response.status === 200 &&
			failed &&
			this.#discarding === failed &&
			(path !== "/api/me" || (answer as GuestMe | undefined)?.id === me?.id)
		)
			this.stay();
		if (response.status === 401) {
			const notice = answer as GuestSignedOut | undefined;
			if (notice?.code === "ended") {
				if (notice.look && notice.locale)
					this.endedLook = { look: notice.look, locale: notice.locale };
				this.#end(notice.id, notice.ownerName);
				endOnDevice(notice.id);
			} else if (notice?.code === "signed_out" && me && hasEnded(me.id)) {
				// This tab still has its own words, even after another tab erased storage.
				this.#end(me.id, me.ownerName);
			} else if (notice?.code === "expired" && me) {
				this.#identifying = false;
				this.expired = true;
				this.#device?.share("resume", true);
				this.away = false;
			} else if (path === "/api/me" && !this.expired) {
				this.#drop(!!this.#discarding);
				this.left = true;
				mark();
			} else if (!this.expired) {
				// Hide the old page while checking. The replacement read must not wait on itself.
				if (!this.#checking) {
					this.#identifying = true;
					this.#emit();
					this.#checking = this.#identify("replace").finally(() => {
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
	async #identify(reason: "open" | "replace" | "return" = "open") {
		const replacing = reason !== "open";
		try {
			const me = await this.#read<GuestMe>("/api/me");
			if (this.endedBy !== undefined || (this.expired && reason !== "return"))
				return;
			if (replacing && this.me?.id !== me.id) {
				this.#drop(!!this.#discarding);
				mark();
			}
			this.#identifying = false;
			this.expired = false;
			this.me = me;
			if (!this.#device) {
				const device = openDevice(me.id);
				this.#device = device;
				device.onEdit = (source) => {
					if (source === "custom" && this.#discarding?.pending) return;
					if (device === this.#device) this.stay();
				};
			}
			if (this.#device.shared("resume")) {
				this.resumed = this.hasWords();
				this.#device.share("resume", false);
			}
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
		if (this.#checking) return this.#checking;
		if (this.left || this.endedBy !== undefined || this.expired)
			return Promise.resolve();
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
		return remaining(this.#open.values(), this.#device, true);
	}
	hasWords() {
		return (
			[...this.#open.values()].some((space) => space.held().length > 0) ||
			!!this.#device?.names().some((name) => /\/(words|kept)\//.test(name))
		);
	}
	stay() {
		this.#discarding = undefined;
	}
	async logout() {
		const me = this.me;
		if (!me) return;
		const attempt = { pending: true };
		this.#discarding = attempt;
		try {
			await this.#read("/auth/logout", "POST");
		} catch (error) {
			attempt.pending = false;
			throw error;
		}
		if (me !== this.me) return;
		this.#drop(this.#discarding === attempt);
		this.left = true;
		mark();
		this.#emit();
	}
	watch() {
		const check = () => {
			if (document.visibilityState !== "hidden") void this.refresh();
		};
		check();
		const returned = () => {
			if (document.visibilityState === "hidden") return;
			if (!this.expired) return check();
			this.#checking ??= this.#identify("return").finally(() => {
				this.#checking = undefined;
			});
		};
		let timer: ReturnType<typeof setInterval> | undefined;
		const poll = () => {
			if (this.expired || this.left || this.endedBy !== undefined) {
				clearInterval(timer);
				timer = undefined;
			} else timer ??= setInterval(check, 30000);
		};
		poll();
		const stop = this.subscribe(poll);
		const storage = () => {
			const me = this.me;
			if (!me || !hasEnded(me.id)) return;
			this.#end(me.id, me.ownerName);
			this.#emit();
		};
		window.addEventListener("storage", storage);
		document.addEventListener("visibilitychange", returned);
		window.addEventListener("hashchange", check);
		window.addEventListener("pageshow", returned);
		return () => {
			stop();
			window.removeEventListener("storage", storage);
			clearInterval(timer);
			document.removeEventListener("visibilitychange", returned);
			window.removeEventListener("hashchange", check);
			window.removeEventListener("pageshow", returned);
		};
	}
}
