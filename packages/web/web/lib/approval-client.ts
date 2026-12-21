import {
	APPROVAL_PRINCIPAL,
	type ApprovalDecision,
	type ApprovalDetail,
	type ApprovalStop,
	type StopReceipt,
} from "../../src/api-types.ts";
import { ApiFailure, request } from "./api.ts";
import { ReceiptChecks, temporary } from "./approval-batch.ts";
import { ApprovalBook, validRef } from "./approval-book.ts";
import { pastDeadline, scheduleExpiry } from "./approval-expiry.ts";
import {
	type ApprovalIndex,
	emptyIndex,
	isOpen,
	nativeAnswer,
	originalPrompt,
	recheckOpen,
	removeOpen,
	removeRefs,
	sourceRoom,
} from "./approval-index.ts";
import { ApprovalRead } from "./approval-read.ts";
import type { Action, CardState, RoomsState } from "./rooms-types.ts";

interface Login {
	owner: string;
	controller: AbortController;
	reading: boolean;
	active?: ApprovalRead;
	dirty: boolean;
	deferred: string[];
	/** Whether the refused ref was still listed. Only an actual reappearance wakes it. */
	denied: Map<string, boolean>;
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
	/** A POST retains its exact ref even if a concurrent read stops following it. */
	readonly #pending = new Map<string, string | null>();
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
				this.#dropSlot(action.prompt);
				break;
			case "prompt": {
				const projection = state.approvals.byPrompt.get(action.prompt.id);
				if (
					projection &&
					isOpen(projection) &&
					(action.prompt.kind !== "approval" ||
						action.room !== sourceRoom(projection))
				)
					this.#dropSlot(action.prompt.id);
				else if (action.prompt.kind === "approval") this.refresh();
				break;
			}
			case "history_loaded":
				for (const { frame } of action.cards ?? []) {
					if (frame.kind !== "approval") continue;
					this.#book.close(frame.id);
					if (state.approvals.byPrompt.has(frame.id)) this.#dropSlot(frame.id);
				}
				break;
			case "refused":
				if (action.prompt && this.#pending.delete(action.prompt))
					this.refresh();
				break;
			case "changed":
			case "task_status_changed":
			case "room_changed":
			case "list_changed":
			case "approvals_changed":
				this.refresh();
				break;
		}
	}
	#dropSlot(prompt: string) {
		const index = this.state().approvals;
		if (index?.byPrompt.has(prompt)) {
			this.#reads++;
			this.#login?.active?.abort();
			this.#show(recheckOpen(index, (card) => originalPrompt(card) === prompt));
		}
		this.refresh();
	}
	#reset(enabled: boolean) {
		const login = this.#login;
		login?.active?.abort();
		login?.controller.abort();
		this.#login = undefined;
		this.#book.disconnect();
		clearTimeout(this.#retry);
		clearTimeout(this.#expiry);
		// A reconnect can lose the acknowledgement after a successful claim.
		if (login?.owner === this.#owner) {
			for (const ref of this.#pending.values()) if (ref) this.#verify.add(ref);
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
		this.#login = {
			owner: principal.id,
			controller: new AbortController(),
			reading: false,
			dirty: false,
			deferred: [],
			denied: new Map(),
		};
		this.#show(emptyIndex("checking"));
		this.refresh();
	}
	#request<T>(
		owner: string,
		path: string,
		signal: AbortSignal,
		body?: ApprovalDecision | ApprovalStop,
	) {
		return request<T>(`approvals${path}`, {
			mode: "same-origin",
			cache: "no-store",
			redirect: "error",
			signal,
			headers: { [APPROVAL_PRINCIPAL]: encodeURIComponent(owner) },
			...(body && { method: "POST", body: JSON.stringify(body) }),
		});
	}
	#show(next: ApprovalIndex) {
		clearTimeout(this.#expiry);
		if (next.open.length) {
			this.#expiry = scheduleExpiry(
				next,
				() => this.state().approvals,
				(index) => this.#show(index),
				() => this.refresh(),
			);
		}
		const pending = new Set(this.#pending.keys());
		for (const ref of this.#verify) pending.add(`stop:${ref}`);
		this.publish({ ...next, pending, verifying: new Set(this.#verify) });
	}
	/** Pin a dialog's exact locator, even before a cold start has received its first list. */
	watch(ref: string) {
		if (!validRef(ref)) return;
		this.#watch.set(ref, (this.#watch.get(ref) ?? 0) + 1);
		this.#login?.denied.delete(ref);
		if (!this.state().approvals?.byRef.has(ref)) this.refresh();
		return () => {
			const count = this.#watch.get(ref) ?? 0;
			if (count > 1) this.#watch.set(ref, count - 1);
			else {
				this.#watch.delete(ref);
				if (!this.#verify.has(ref)) this.#login?.denied.delete(ref);
			}
		};
	}
	/** Invalidation carries no content: keep the last authorized view mounted. A burst
	 * can queue one more read but cannot starve the one already in flight. */
	refresh() {
		const login = this.#login;
		if (!login) return;
		clearTimeout(this.#retry);
		if (login.reading) {
			login.dirty = true;
			return;
		}
		login.reading = true;
		queueMicrotask(() => {
			if (this.#login !== login) return;
			login.dirty = false;
			void this.#read(login, ++this.#reads).finally(() => {
				login.reading = false;
				if (this.#login === login && login.dirty) this.refresh();
			});
		});
	}
	async #read(login: Login, read: number) {
		const current = () => this.#login === login && read === this.#reads;
		const later = () => {
			this.#retry = setTimeout(() => this.refresh(), this.#delay);
			this.#delay = Math.min(30000, this.#delay * 2);
		};
		const batch = new ApprovalRead((path, signal) =>
			this.#request(login.owner, path, signal),
		);
		login.active = batch;
		try {
			const list = await batch.list();
			if (!current()) return;
			let next = this.#book.snapshot(list, this.state());
			const missing = new Set([
				...this.#follow,
				...this.#recent,
				...this.#watch.keys(),
			]);
			const lookups = new ReceiptChecks(this.#watch.keys(), next, this.#verify);
			// An omitted open card cannot be answered while we fetch its receipt.
			// Keep the existing expiry timer until this batch publishes its snapshot.
			const held = this.state().approvals;
			if (held)
				this.publish(recheckOpen(held, (card) => !next.byRef.has(card.ref)));
			if (!current()) return;
			for (const card of next.open) {
				missing.delete(card.ref);
				this.#follow.add(card.ref);
			}
			// Never unlock an uncertain submission on a list alone.
			for (const ref of this.#verify) missing.add(ref);
			// A refusal suspends the lookup, not the submission lock. Repeating the
			// same list or keeping a dialog mounted is not a new request for proof.
			for (const [ref, listed] of login.denied) {
				const open = next.byRef.has(ref);
				if (open && !listed) login.denied.delete(ref);
				else {
					missing.delete(ref);
					if (!open && listed) login.denied.set(ref, false);
				}
			}
			// Give refs that never got a slot before the deadline first turn now.
			const checks = new Set(login.deferred.filter((ref) => missing.has(ref)));
			for (const ref of missing) checks.add(ref);
			const { confirmed, retry, deferred } = await batch.details(
				checks,
				temporary,
				(ref) => {
					if (!current()) return;
					this.#follow.delete(ref);
					const refusal = lookups.deny(ref, this.state().approvals);
					if (refusal) this.publish(refusal);
					if (!current()) return;
					this.#recent.delete(ref);
					if (this.#verify.has(ref) || this.#watch.has(ref))
						login.denied.set(ref, next.byRef.has(ref));
					const held = this.state().approvals;
					if (held?.byRef.has(ref))
						this.#show(removeRefs(held, new Set([ref])));
				},
			);
			if (!current()) return;
			login.deferred = deferred;
			// Validate against current slots again. On verification use the newer
			// detail, not an earlier list's Stop target. The book checks the binding.
			if (missing.size) {
				const cards = list.cards.map((card) => {
					const detail = confirmed.get(card.ref);
					return next.byRef.get(card.ref) === card && detail && isOpen(detail)
						? detail
						: card;
				});
				next = this.#book.snapshot({ ...list, cards }, this.state());
			}
			// Publish successful replies together so a watched receipt stays mounted.
			next = removeOpen(next, (card) => {
				if (pastDeadline(card) || pastDeadline(confirmed.get(card.ref)))
					return true;
				if (!this.#verify.has(card.ref)) return false;
				if (confirmed.get(card.ref) !== card) return true;
				this.#verify.delete(card.ref);
				return false;
			});
			for (const [ref, detail] of confirmed) {
				const receipt = this.#receipt(login, ref, detail, next);
				if (!receipt) continue;
				this.#verify.delete(ref);
				next = receipt;
			}
			const recheck = lookups.settle(
				missing,
				confirmed,
				next,
				this.state().approvals,
				(card) => this.#book.locallyExpired(card, login.owner),
			);
			if (recheck && !retry)
				this.#retry = setTimeout(() => this.refresh(), 1000);
			this.#show(next);
			if (!current()) return;
			if (retry) later();
			else this.#delay = 1000;
		} catch (error) {
			if (!current()) return;
			const previous = this.state().approvals;
			const next =
				temporary(error) && previous ? previous : emptyIndex("unavailable");
			// A failed shared read is not a native close. Keep only the classification
			// needed to count known ordinary prompts; unavailable never permits a press.
			const native = new Map(
				[...(previous?.native ?? [])].filter(
					([, hint]) => hint.kind === "ordinary",
				),
			);
			this.#show({ ...next, native, status: "unavailable" });
			if (!current()) return;
			if (
				temporary(error) ||
				(error instanceof ApiFailure && error.status === 404)
			) {
				// Only a list failure defers queued signals. An unrelated detail
				// failure must not hold a new card behind its retry delay.
				login.dirty = false;
				later();
			}
		} finally {
			batch.finish();
			login.active = undefined;
		}
	}
	#receipt(
		login: Login,
		ref: string,
		card: ApprovalDetail,
		index: ApprovalIndex,
	) {
		const next = this.#book.receipt(index, login.owner, ref, card);
		if (!next) return;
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
		return next;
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
		this.#pending.set(id, null);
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
			index?.status !== "ready" ||
			index.byRef.get(ref) !== card ||
			index.pending.has(lock) ||
			index.pending.has(`stop:${ref}`)
		)
			return;
		this.#pending.set(lock, ref);
		this.#show(index);
		let taken: ApprovalIndex | undefined;
		try {
			const result = await this.#request<ApprovalDetail | StopReceipt>(
				login.owner,
				`/${ref}/${stop ? "stop" : "decision"}`,
				login.controller.signal,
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
			const held = this.state().approvals;
			if (
				!stop &&
				"kind" in result &&
				read === this.#reads &&
				held?.byRef.get(ref) === card
			)
				taken = this.#receipt(login, ref, result, held);
		} catch {
			// A missing acknowledgement is not a decline. Read back this exact operation, never resubmit.
		} finally {
			if (this.#login === login) {
				this.#pending.delete(lock);
				// An older list may still be in flight. A write, unlike a content-free
				// signal, fences that read before it can undo the known result.
				if (login.reading) {
					this.#reads++;
					login.active?.abort();
					login.dirty = true;
				}
				if (taken) this.#show(taken);
				else {
					this.#follow.add(ref);
					this.#verify.add(ref);
					login.denied.delete(ref);
					const held = this.state().approvals;
					if (held) this.#show(held);
					this.refresh();
				}
			}
		}
	}
}
