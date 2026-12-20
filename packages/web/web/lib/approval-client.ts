import {
	APPROVAL_PRINCIPAL,
	type ApprovalDecision,
	type ApprovalDetail,
	type ApprovalSnapshot,
	type ApprovalStop,
	type StopReceipt,
} from "../../src/api-types.ts";
import { ApiFailure, request } from "./api.ts";
import { ApprovalBook, validRef } from "./approval-book.ts";
import {
	type ApprovalIndex,
	emptyIndex,
	isOpen,
	nativeAnswer,
	sourceRoom,
} from "./approval-index.ts";
import type { Action, CardState, RoomsState } from "./rooms-types.ts";

interface Login {
	owner: string;
	controller: AbortController;
}
const stoppable = (card: ApprovalDetail) =>
	card.kind === "managed" &&
	card.target &&
	!card.stoppedAt &&
	(card.phase === "open" ||
		card.phase === "queued" ||
		card.phase === "dispatched");
export function canStop(card: ApprovalDetail) {
	return !!stoppable(card);
}

/** One client for the socket's lifetime, not one per route or rendered copy. Only opaque
 * identities survive a disconnect; an answer, including a late one, belongs to one login. */
export class ApprovalClient {
	#login?: Login;
	#owner?: string;
	#book = new ApprovalBook();
	#reads = 0;
	#retry?: ReturnType<typeof setTimeout>;
	#expiry?: ReturnType<typeof setTimeout>;
	#delay = 1000;
	readonly #pending = new Set<string>();
	readonly #verify = new Set<string>();
	readonly #watch = new Map<string, number>();
	readonly #follow = new Set<string>();
	readonly #recent = new Set<string>();
	constructor(
		private readonly state: () => RoomsState,
		private readonly publish: (index: ApprovalIndex | undefined) => void,
	) {}

	receive(action: Action) {
		const state = this.state();
		if (action.type === "ready") {
			if (this.#owner !== action.principal) {
				if (this.#owner !== undefined) this.#watch.clear();
				this.#owner = action.principal;
				this.#book = new ApprovalBook();
				this.#follow.clear();
				this.#recent.clear();
				this.#verify.clear();
			}
			this.#reset(action.approvals === true);
			return;
		}
		if (!state.approvals) return;
		switch (action.type) {
			case "connection":
			case "gate":
			case "forbidden":
				this.#reset(true);
				break;
			case "focused":
				if (action.room) this.refresh();
				break;
			case "prompt_closed":
				this.#book.close(action.prompt);
				this.#pending.delete(action.prompt);
				this.refresh(true);
				break;
			case "prompt": {
				const projection = state.approvals.byPrompt.get(action.prompt.id);
				if (
					projection &&
					isOpen(projection) &&
					(action.prompt.kind !== "approval" ||
						action.room !== sourceRoom(projection))
				)
					this.refresh(true);
				else if (action.prompt.kind === "approval") this.refresh();
				break;
			}
			case "history_loaded":
				for (const card of action.cards ?? [])
					if (card.frame.kind === "approval") this.#book.close(card.frame.id);
				if (
					action.cards?.some((c) => state.approvals?.byPrompt.has(c.frame.id))
				)
					this.refresh(true);
				break;
			case "refused":
				if (action.prompt && this.#pending.delete(action.prompt))
					this.refresh(true);
				break;
			case "changed":
			case "task_status_changed":
			case "room_changed":
			case "list_changed":
			case "approvals_changed":
				this.refresh(true);
				break;
		}
	}
	#reset(enabled: boolean) {
		this.#login?.controller.abort();
		this.#login = undefined;
		this.#book.disconnect();
		clearTimeout(this.#retry);
		clearTimeout(this.#expiry);
		// A reconnect can lose the acknowledgement after a successful claim.
		for (const key of this.#pending) {
			const ref = key.replace(/^stop:/, "");
			if (this.#follow.has(ref)) this.#verify.add(ref);
		}
		this.#pending.clear();
		this.#delay = 1000;
		if (!enabled) {
			this.publish(undefined);
			return;
		}
		const { connection, forbidden, gate, principal } = this.state();
		if (connection !== "open" || forbidden || gate?.length || !principal) {
			this.publish(emptyIndex("unavailable"));
			return;
		}
		this.#login = { owner: principal.id, controller: new AbortController() };
		this.refresh(true);
	}
	#request<T>(
		login: Login,
		path: string,
		body?: ApprovalDecision | ApprovalStop,
	) {
		return request<T>(`approvals${path}`, {
			mode: "same-origin",
			cache: "no-store",
			redirect: "error",
			signal: login.controller.signal,
			headers: { [APPROVAL_PRINCIPAL]: encodeURIComponent(login.owner) },
			...(body && { method: "POST", body: JSON.stringify(body) }),
		});
	}
	#show(next: ApprovalIndex) {
		clearTimeout(this.#expiry);
		if (next.open.length) {
			const expiry = Math.min(...next.open.map((c) => Date.parse(c.expiresAt)));
			this.#expiry = setTimeout(
				() => this.refresh(true),
				Math.min(2147483647, Math.max(0, expiry - Date.now())),
			);
		}
		this.publish({ ...next, pending: new Set(this.#pending) });
	}
	/** Pin a dialog's exact locator, even before a cold start has received its first list. */
	watch(ref: string) {
		if (!validRef(ref)) return;
		this.#watch.set(ref, (this.#watch.get(ref) ?? 0) + 1);
		if (!this.state().approvals?.byRef.has(ref)) this.refresh();
		return () => {
			const count = this.#watch.get(ref) ?? 0;
			if (count > 1) this.#watch.set(ref, count - 1);
			else this.#watch.delete(ref);
		};
	}
	refresh(purge = false) {
		const login = this.#login;
		if (!login) return;
		clearTimeout(this.#retry);
		if (purge) this.#show(emptyIndex("checking"));
		const read = ++this.#reads;
		// A replay can bring every native prompt in the same turn.
		queueMicrotask(() => {
			if (this.#login === login && read === this.#reads)
				void this.#read(login, read);
		});
	}
	async #read(login: Login, read: number) {
		const current = () => this.#login === login && read === this.#reads;
		const later = () => {
			this.#retry = setTimeout(() => this.refresh(), this.#delay);
			this.#delay = Math.min(30000, this.#delay * 2);
		};
		try {
			const list = await this.#request<ApprovalSnapshot>(login, "");
			if (!current()) return;
			// Even a stale open list must not unlock a lost submission. Require a fresh detail
			// of that generation as well, or an independently authorized terminal receipt.
			const confirmed = new Map<string, ApprovalDetail>();
			let retry = false;
			await Promise.all(
				[...this.#verify].map(async (ref) => {
					try {
						const detail = await this.#request<ApprovalDetail>(
							login,
							`/${ref}`,
						);
						if (detail?.ref === ref) confirmed.set(ref, detail);
					} catch (error) {
						if (temporary(error)) retry = true;
					}
				}),
			);
			if (!current()) return;
			const cards = list.cards.filter((card) => {
				if (!this.#verify.has(card.ref)) return true;
				const detail = confirmed.get(card.ref);
				return (
					detail &&
					isOpen(detail) &&
					detail.kind === card.kind &&
					detail.generation === card.generation
				);
			});
			const next = this.#book.snapshot({ ...list, cards }, this.state());
			const missing = new Set([
				...this.#follow,
				...this.#recent,
				...this.#watch.keys(),
			]);
			for (const card of next.open) {
				missing.delete(card.ref);
				this.#follow.add(card.ref);
			}
			this.#show({ ...next, status: missing.size ? "checking" : "ready" });
			for (const ref of this.#verify) {
				missing.delete(ref);
				const detail = confirmed.get(ref);
				if (!detail) continue;
				if (next.byRef.has(ref) || this.#receipt(login, ref, detail))
					this.#verify.delete(ref);
			}
			if (!current()) return;
			await Promise.all(
				[...missing].map(async (ref) => {
					try {
						const detail = await this.#request<ApprovalDetail>(
							login,
							`/${ref}`,
						);
						if (!current()) return;
						if (detail && detail.ref === ref && isOpen(detail)) return;
						if (detail && this.#receipt(login, ref, detail)) return;
					} catch (error) {
						if (!current()) return;
						if (temporary(error)) {
							retry = true;
							return;
						}
					}
					this.#follow.delete(ref);
					this.#recent.delete(ref);
				}),
			);
			if (!current()) return;
			const index = this.state().approvals;
			if (index?.status === "checking")
				this.#show({ ...index, status: "ready" });
			if (retry) later();
			else this.#delay = 1000;
		} catch (error) {
			if (!current()) return;
			this.#show(emptyIndex("unavailable"));
			if (temporary(error)) later();
		}
	}
	#receipt(login: Login, ref: string, card: ApprovalDetail) {
		const index = this.state().approvals;
		const next = index && this.#book.receipt(index, login.owner, ref, card);
		if (!next) return false;
		if (
			card.kind === "managed" &&
			["queued", "dispatched", "stopping"].includes(card.phase)
		)
			this.#follow.add(ref);
		else {
			this.#follow.delete(ref);
			// Recheck only a short tail of completed rows, never a global history.
			this.#recent.add(ref);
			const first = this.#recent.values().next();
			if (this.#recent.size > 12 && !first.done)
				this.#recent.delete(first.value);
		}
		this.#show(next);
		return true;
	}

	/** The ordinary socket path remains native. Lock all copies until close or refusal. */
	native(card: CardState, send: () => boolean, negotiated: boolean) {
		const state = this.state(),
			index = state.approvals;
		const id = card.frame.id;
		if (!index) return !negotiated && send();
		if (!negotiated) return false;
		if (
			!this.#login ||
			card.outcome ||
			state.cards[id] !== card ||
			!nativeAnswer(index, id) ||
			!send()
		)
			return false;
		this.#pending.add(id);
		this.#show(index);
		return true;
	}
	decide(card: ApprovalDetail, choice: ApprovalDecision["choice"]) {
		if (!isOpen(card) || Date.parse(card.expiresAt) <= Date.now()) return;
		return this.#post(card, {
			generation: card.generation,
			requestId: crypto.randomUUID(),
			choice,
			...(card.kind === "live" && { revision: card.revision }),
		});
	}
	stop(card: ApprovalDetail) {
		if (
			card.kind !== "managed" ||
			!card.target ||
			!canStop(card) ||
			(isOpen(card) && Date.parse(card.expiresAt) <= Date.now())
		)
			return;
		return this.#post(card, {
			generation: card.generation,
			requestId: crypto.randomUUID(),
			target: card.target,
		});
	}
	async #post(card: ApprovalDetail, body: ApprovalDecision | ApprovalStop) {
		const { ref } = card,
			login = this.#login,
			index = this.state().approvals;
		const read = this.#reads,
			stop = "target" in body;
		const lock = stop ? `stop:${ref}` : ref;
		if (
			!login ||
			!index ||
			index.byRef.get(ref) !== card ||
			this.#pending.has(lock) ||
			this.#pending.has(`stop:${ref}`)
		)
			return;
		this.#pending.add(lock);
		this.#show(index);
		let taken = false;
		try {
			const result = await this.#request<ApprovalDetail | StopReceipt>(
				login,
				`/${ref}/${stop ? "stop" : "decision"}`,
				body,
			);
			if (
				this.#login !== login ||
				result.ref !== ref ||
				result.generation !== card.generation
			)
				return;
			if (stop && "stoppedAt" in result && result.stoppedAt)
				this.#book.stopped(ref);
			if ("kind" in result && !isOpen(result)) this.#book.retire(ref);
			if (!stop && "kind" in result && read === this.#reads)
				taken = this.#receipt(login, ref, result);
		} catch {
			// A missing acknowledgement is not a decline. Read back this exact operation, never resubmit.
		} finally {
			if (this.#login === login) {
				this.#pending.delete(lock);
				const held = this.state().approvals;
				if (taken && held) this.#show(held);
				else {
					this.#follow.add(ref);
					this.#verify.add(ref);
					this.refresh(true);
				}
			}
		}
	}
}
function temporary(error: unknown) {
	return (
		!(error instanceof ApiFailure) ||
		!error.status ||
		error.status >= 500 ||
		error.status === 408 ||
		error.status === 429
	);
}
