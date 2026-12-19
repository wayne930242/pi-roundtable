import { isDeepStrictEqual } from "node:util";
import type { TransactionSQL } from "bun";
import type { ChannelKey } from "../domain/conversation.ts";
import type {
	ManagedAccess,
	ManagedApprovals,
	ManagedCard,
	ManagedCheck,
	ManagedRef,
	ManagedSource,
} from "../plugin-api/managed-approvals.ts";
import { InvalidOperation } from "./approval-record.ts";
import { notifyDeclined } from "./extensions/gate-refusals.ts";
import { ManagedAuthority } from "./managed-authority.ts";
import { ManagedControls } from "./managed-controls.ts";
import { ManagedDispatch } from "./managed-dispatch.ts";
import { pinned } from "./managed-leases.ts";
import {
	type Captured,
	closeGrace,
	ManagedOrigins,
	retired,
} from "./managed-origin.ts";
import { present, type RecordOfCall } from "./managed-record.ts";
import type { SessionOwner } from "./managed-session.ts";

type Answer = Parameters<ManagedApprovals["decide"]>[1];
type Stop = Parameters<ManagedApprovals["stop"]>[1];

export class ManagedRuntime implements ManagedApprovals {
	readonly origins: ManagedOrigins;
	readonly #authority: ManagedAuthority;
	readonly #controls: ManagedControls;
	readonly #dispatch: ManagedDispatch;
	constructor(owner: SessionOwner) {
		const ports = owner.options.managed;
		if (!ports) throw new InvalidOperation();
		this.#authority = new ManagedAuthority(owner);
		this.#controls = new ManagedControls(() => ports.database());
		this.#dispatch = new ManagedDispatch(
			this.#controls,
			this.#authority,
			ports.queue,
		);
		this.origins = new ManagedOrigins((calls, signal) =>
			this.#publish(calls, signal),
		);
	}
	register(source: ManagedSource) {
		const registered = this.#authority.register(source);
		return {
			begin: (locator: { turnId: string; proof: string }) =>
				this.origins.begin(registered, locator),
		};
	}
	watch(invalidate: () => void) {
		return this.#controls.watch(invalidate);
	}
	async #publish(calls: Captured[], signal: AbortSignal) {
		if (!calls.length) return;
		const { store } = this.#controls;
		const committed = await this.#controls.transaction(async (tx) => {
			const inserted = [];
			for (const captured of calls) {
				if (retired(captured)) continue;
				const current = await this.#authority.publish(tx, captured, signal);
				if (!current) continue;
				const op = await store.publish(tx, captured.binding, async () =>
					current(),
				);
				if (!op && retired(captured)) continue;
				if (!op) throw new InvalidOperation();
				inserted.push({ op, captured, current });
			}
			// Per-call withdrawal is not an origin failure. A denied source, reset
			// or database error still rolls back publication of the entire turn.
			const live = new Map<Captured, RecordOfCall>();
			for (const { op, captured, current } of inserted) {
				if (retired(captured)) await store.close(tx, op.key, "withdraw");
				else if (!current()) throw new InvalidOperation();
				else live.set(captured, op);
			}
			if (
				signal.aborted ||
				this.#controls.closed ||
				inserted.some(
					({ captured, current }) => !retired(captured) && !current(),
				)
			)
				throw new InvalidOperation();
			return live;
		});
		for (const captured of calls) {
			const op = committed.get(captured);
			if (!op) {
				captured.hold.stop();
				closeGrace(captured.grace);
			} else if (signal.aborted || this.#controls.closed)
				await this.#controls.close(op, "withdraw");
			else this.#controls.bind(op, captured);
		}
		// A peer may have cancelled during the publication COMMIT reply.
		// A failed refresh cannot roll back an already published origin.
		if (calls.some((captured) => captured.grace))
			await this.#controls.candidates().catch(() => undefined);
		this.#controls.invalidate();
	}
	async has(key: ChannelKey, tx?: TransactionSQL) {
		if (!this.#authority.enabled) return false;
		if (this.origins.has(key)) return true;
		const rows = tx
			? await this.#controls.store.candidates(tx, key)
			: await this.#controls.candidates(key);
		for (const candidate of rows) {
			if (!this.#authority.source(candidate.binding)) continue;
			if (candidate.phase === "open") {
				if (this.#controls.valid(candidate)) return true;
				continue;
			}
			const check = (lock: TransactionSQL) =>
				this.#controls.read(lock, candidate);
			const op = await (tx ? check(tx) : this.#controls.transaction(check));
			if (!tx && op) this.#controls.observe(op);
			if (op && ["queued", "dispatched", "stopping"].includes(op.phase))
				return true;
		}
		return this.origins.has(key);
	}
	async list(admission: object) {
		const cards: ManagedCard[] = [];
		if (!this.#authority.enabled || this.#controls.closed) return cards;
		const { store, sql } = this.#controls;
		const views = [];
		for (const candidate of await this.#controls.candidates()) {
			if (candidate.phase !== "open") continue;
			const view = await this.#view(admission, candidate).catch(
				() => undefined,
			);
			if (view) views.push({ view, candidate });
		}
		if (!views.length) return cards;
		// A later source lookup can change a prior card's audience or leave it
		// queued. Refresh the rules together, then fence the snapshot in PostgreSQL.
		const checked = await Promise.all(
			views.map(async ({ view, candidate }) => {
				if (!view()) return;
				const policy = await this.#authority.sessions
					.inspect(candidate.binding)
					.catch(() => undefined);
				if (policy) return { view, policy };
			}),
		);
		const open = await store.openRefs(sql);
		for (const item of checked) {
			if (!item || item.policy.supersede?.aborted) continue;
			const card = item.view();
			if (card?.phase === "open" && open.has(card.ref)) cards.push(card);
		}
		return cards.sort(
			(a, b) => a.heldAt - b.heldAt || a.ref.localeCompare(b.ref),
		);
	}
	async #lookup(ref: string, generation?: string) {
		if (!this.#authority.enabled || this.#controls.closed) return;
		const op = await this.#controls.latest(ref);
		if (!op || (generation !== undefined && generation !== op.key.generation))
			return;
		return op;
	}
	async read(admission: object, ref: string) {
		const candidate = await this.#lookup(ref);
		if (candidate) return (await this.#view(admission, candidate))?.();
	}
	#present(op: RecordOfCall, access: ManagedAccess) {
		return present(op, access.stop === true && this.#controls.offersStop(op));
	}
	async #view(admission: object, candidate: RecordOfCall) {
		return this.#controls.transaction(async (tx) => {
			const auth = await this.#authority.admit(tx, candidate, {
				kind: "read",
				admission,
			});
			if (!auth) return;
			const op = await this.#controls.read(tx, candidate);
			if (!op) return;
			if (op.phase === "open" && !(await this.#inspect(op))) return;
			const observed = this.#controls.captured(op);
			return () => {
				if (this.#controls.closed || !auth.current()) return;
				if (
					op.phase === "open" &&
					(this.#controls.captured(op) !== observed ||
						!this.#controls.valid(op) ||
						!this.#authority.current(op.binding, auth.source))
				)
					return;
				return this.#present(op, auth.access);
			};
		});
	}
	async #inspect(op: RecordOfCall) {
		const source = this.#authority.source(op.binding);
		const valid = () =>
			source &&
			this.#controls.valid(op) &&
			this.#authority.current(op.binding, source);
		if (!valid()) return;
		const policy = await this.#authority.sessions.inspect(op.binding);
		if (policy && !policy.supersede?.aborted && valid()) {
			if (op.phase === "open") this.#controls.bind(op, { policy });
			return policy;
		}
	}
	async decide(
		admission: object,
		{ ref, generation, choice, requestId }: Answer,
	) {
		if (!generation || (choice !== "approve" && choice !== "decline")) return;
		const candidate = await this.#lookup(ref, generation);
		if (!candidate) return;
		const { store } = this.#controls;
		await using lease = this.#controls.prepare(ref);
		const check: ManagedCheck = {
			kind: "decide",
			admission,
			choice,
			requestId,
		};
		const committed = await this.#controls.transaction(async (tx) => {
			const auth = await this.#authority.admit(tx, candidate, check);
			if (!auth) return;
			const op = await this.#controls.read(tx, candidate);
			if (!op || !auth.current()) return;
			const { actor, access, source } = auth;
			if (
				access.approvedPrompt !== undefined &&
				access.approvedPrompt !== op.binding.payload.prompt
			)
				return;
			const policy = op.phase === "open" ? await this.#inspect(op) : undefined;
			const current = () =>
				auth.current() &&
				(op.phase !== "open" ||
					(!!policy &&
						!policy.supersede?.aborted &&
						this.#controls.valid(op) &&
						this.#authority.current(op.binding, source)));
			if (!current()) return;
			const result = await store.decide(
				tx,
				op.key,
				{
					actor: { principalId: actor.principalId, identity: actor.id },
					choice,
					requestId,
				},
				async (_, row) => isDeepStrictEqual(row, op) && current(),
			);
			if (!result) return;
			if (result.ticket) await lease.pin(tx, result.ticket.invocationId);
			if (!current()) throw new InvalidOperation();
			return { result, auth, policy };
		});
		if (!committed) return;
		const {
			result: { changed, current: op, ticket },
			auth,
			policy,
		} = committed;
		if (changed) {
			if (ticket)
				this.#dispatch.enqueue({
					ticket,
					op,
					check,
					authorization: auth,
					...lease.transfer(),
				});
			else {
				const captured = this.#controls.captured(op);
				if (
					auth.current() &&
					policy &&
					!policy.supersede?.aborted &&
					this.#controls.valid(op) &&
					this.#authority.current(op.binding, auth.source)
				)
					notifyDeclined(captured?.policy.onDeclined ?? policy.onDeclined);
				this.#controls.release(ref);
			}
			this.#controls.invalidate();
		}
		if (auth.current()) return this.#present(op, auth.access);
	}
	async #lockedControl(
		tx: TransactionSQL,
		candidate: RecordOfCall,
		event: ManagedCheck,
	) {
		const initial = await this.#authority.admit(tx, candidate, event);
		if (!initial) return;
		const op = await this.#controls.read(tx, candidate);
		if (!op || !initial.current()) return;
		// Waiting for the source lock may have changed an open card into a
		// queued invocation. Prove Stop for the actual request, under both locks.
		const auth =
			op.decision?.requestId === candidate.decision?.requestId
				? initial
				: await this.#authority.admit(tx, op, event);
		if (
			auth &&
			isDeepStrictEqual(initial.actor, auth.actor) &&
			initial.current() &&
			auth.current()
		)
			return { auth, op };
	}
	async control(admission: object, { ref, generation }: ManagedRef) {
		if (!generation) return;
		const candidate = await this.#lookup(ref, generation);
		if (!candidate) return;
		const locked = await this.#controls.transaction((tx) =>
			this.#lockedControl(tx, candidate, { kind: "control", admission }),
		);
		if (!locked?.auth.current()) return;
		const { op } = locked;
		if (this.#controls.offersStop(op)) return { target: op.key.controlId };
	}
	async stop(
		admission: object,
		{ ref, generation, requestId, target }: Stop,
		onUnavailable?: () => void,
	) {
		if (!generation) return;
		const candidate = await this.#lookup(ref, generation);
		if (!candidate || candidate.key.controlId !== target) return;
		const { store } = this.#controls;
		const committed = await this.#controls.transaction(async (tx) => {
			const locked = await this.#lockedControl(tx, candidate, {
				kind: "stop",
				admission,
				requestId,
			});
			if (!locked) return;
			const { auth, op } = locked;
			// A queued Stop writes a terminal row before the writer can signal.
			// Until the queue releases its pin, even a repeat needs the owner.
			const active =
				op.phase === "queued" ||
				op.phase === "dispatched" ||
				op.phase === "stopping" ||
				(op.phase === "stopped" && !op.dispatched && (await pinned(tx, ref)));
			const controller = active ? this.#controls.invocation(op) : undefined;
			if (active && !controller) return { auth, unavailable: true } as const;
			const { actor } = auth;
			const result = await store.stop(
				tx,
				candidate.key,
				{
					actor: { principalId: actor.principalId, identity: actor.id },
					requestId,
				},
				async () => auth.current(),
			);
			if (!result) return;
			if (!auth.current()) throw new InvalidOperation();
			return { auth, result, controller };
		});
		if (!committed) return;
		if (committed.unavailable) {
			if (committed.auth.current()) onUnavailable?.();
			return;
		}
		// Another Stop can see the write before its writer receives COMMIT.
		// Every positive reply on a live call must first deliver the same abort.
		if (committed.result.current.stop) committed.controller?.abort();
		if (committed.result.changed) this.#controls.end(ref);
		else this.#controls.observe(committed.result.current);
		if (committed.auth.current()) {
			const { phase, stoppedAt, decision } = present(
				committed.result.current,
				false,
			);
			return { ref, generation, phase, stoppedAt, decision };
		}
	}
	async reissue(admission: object, { ref, generation }: ManagedRef) {
		if (!generation) return;
		const prior = await this.#lookup(ref, generation);
		if (
			!prior ||
			prior.binding.payload.prompt ||
			!prior.binding.payload.proof.rebind
		)
			return;
		const { store } = this.#controls;
		const committed = await this.#controls.transaction(async (tx) => {
			const auth = await this.#authority.admit(tx, prior, {
				kind: "reissue",
				admission,
			});
			if (!auth) return;
			const policy = await this.#inspect(prior);
			if (!policy) return;
			const op = await store.reissue(
				tx,
				prior.key,
				async () =>
					auth.current() &&
					!policy.supersede?.aborted &&
					this.#authority.current(prior.binding, auth.source),
			);
			if (op) return { op, auth, policy };
		});
		if (!committed) return;
		this.#controls.bind(committed.op, { policy: committed.policy });
		this.#controls.invalidate();
		if (committed.auth.current() && this.#controls.valid(committed.op))
			return this.#present(committed.op, committed.auth.access);
	}
	async forget(key: ChannelKey) {
		this.origins.forget(key);
		if (this.#authority.enabled) await this.#controls.forget(key);
	}
	dispose() {
		this.origins.forget();
		this.#controls.dispose();
		this.#dispatch.dispose();
	}
}
