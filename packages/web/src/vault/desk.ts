import {
	type InboundMessage,
	type PluginContext,
	type PrivateToolTurn,
	ToolRefusal,
	type TurnHandle,
} from "pi-roundtable";
import { bad } from "../app/api-http.ts";
import type { OwnerAppOptions } from "../app/app-options.ts";
import { missing } from "../app/task-http.ts";
import { teamOf } from "../pocket/access.ts";
import type { Scope } from "../pocket/store.ts";
import type { PocketSync } from "../pocket/sync.ts";
import type { VaultCustody } from "./custody.ts";
import { resolveVault, sendVault } from "./send.ts";
import type { VaultOperation, VaultResult, VaultUse } from "./types.ts";
import {
	type Decision,
	type Login,
	type Outcome,
	type Use,
	Uses,
} from "./uses.ts";
import { vaultWork } from "./work.ts";

interface Turn {
	busy: boolean;
	ended: boolean;
	cards: number;
	declined: Set<string>;
	grants: Map<string, Grant>;
}
interface Grant {
	turn: Turn;
	root: Use;
	login: Login;
	requests: NonNullable<VaultUse["consent"]>["requests"];
}
interface Pending {
	use: Use;
	turn: Turn;
	auto: Grant | undefined;
	/** The reading consent that this request opened or runs under. */
	grant?: Grant | undefined;
	sending: boolean;
	invalid?: string;
	interrupted?: true;
	ready: ReturnType<typeof Promise.withResolvers<void>>;
	answer: ReturnType<typeof Promise.withResolvers<string>>;
}
const matches = (scope: Scope, use: Use) =>
	scope.owner === use.work.scope.owner && scope.team === use.work.scope.team;
const reads = (op: VaultOperation) =>
	op.method === "GET" || op.method === "HEAD";
const declined = "The owner declined. Do not ask again in this turn.";
const unknown = "The request may have arrived. Check before asking again.";
function answerOf(outcome: Outcome, result?: VaultResult) {
	switch (outcome.state) {
		case "answered":
			return result?.state === "answered"
				? `HTTP ${result.status}\n${JSON.stringify(result.headers)}\n${result.text}`
				: unknown;
		case "withheld":
			return `${result && "status" in result && ["sensitive", "too-large", "not-text"].includes(outcome.why ?? "") ? `HTTP ${result.status}. ` : ""}Answer withheld: ${outcome.why ?? "unavailable"}.`;
		case "failed":
			return "The request was not sent.";
		case "expired":
			return "No answer in time. Nothing was sent.";
		case "declined":
			return declined;
		case "dropped":
			return `Nothing was sent: ${outcome.why}.`;
		default:
			return unknown;
	}
}

/** Grants, operation text and delivery callbacks live only as long as their turn. */
export class VaultDesk {
	readonly uses: Uses;
	readonly #turns = new WeakMap<TurnHandle, Turn>();
	readonly #pending = new Map<string, Pending>();
	readonly #grants = new Map<string, Grant>();
	readonly #off: (() => void)[] = [];
	#timer?: ReturnType<typeof setInterval>;
	#stopped = false;
	#checking = false;
	constructor(
		private readonly host: OwnerAppOptions,
		private readonly sync: PocketSync,
		private readonly custody: VaultCustody,
		private readonly consoleHost: string,
	) {
		this.uses = new Uses(host.database, custody, consoleHost);
	}

	observe(context: PluginContext) {
		if (!this.custody.state().ready) return;
		for (const surface of [this.host.surface, "agenttask"])
			this.#off.push(
				context.observe({ surface }, (message) => this.#message(message)),
			);
	}
	#message(message: Readonly<InboundMessage>) {
		const owns = ({ work }: Use) =>
			work.channel === message.channel &&
			(message.authorId === work.scope.owner ||
				message.authorId === work.identity ||
				(message.actor &&
					`${message.actor.provider}:${message.actor.subject}` ===
						work.identity));
		for (const grant of this.#grants.values())
			if (owns(grant.root)) this.#close(grant);
		for (const item of this.#pending.values())
			if (owns(item.use)) item.interrupted = true;
	}
	async recover() {
		const team = teamOf(this.host);
		if (team) await this.uses.recover(team);
		if (this.custody.state().ready)
			this.#timer = setInterval(() => {
				if (this.#checking || !(this.#pending.size || this.#grants.size))
					return;
				this.#checking = true;
				void this.#refresh()
					.catch(() => this.host.logger.warn("vault status check failed"))
					.finally(() => {
						this.#checking = false;
					});
			}, 1000);
	}
	stop() {
		this.#stopped = true;
		clearInterval(this.#timer);
		for (const off of this.#off.splice(0)) off();
		for (const grant of this.#grants.values()) this.#close(grant);
		for (const p of this.#pending.values()) {
			p.invalid = "restart";
			this.#settle(p, {
				state: p.sending ? "unknown" : "dropped",
				why: "restart",
			});
		}
	}
	#notify(use: Use) {
		this.sync.changed(use.work.scope, [use.note], false, true);
	}
	#close(grant: Grant) {
		if (!this.#grants.delete(grant.root.id)) return;
		grant.turn.grants.delete(grant.root.note);
		this.#release(grant);
		this.#notify(grant.root);
	}
	/** An ended consent keeps its login until its last request is over: a login closed earlier
	 * would read as a sign-out, and one never checked would hide a real one. */
	#release(grant: Grant) {
		if (this.#grants.has(grant.root.id)) return;
		for (const item of this.#pending.values()) if (item.grant === grant) return;
		grant.login.close();
	}
	/** He pressed Stop: nothing further goes out, and what is out is not given over. */
	stopConsent(scope: Scope, id: string) {
		const grant = this.#grants.get(id);
		if (!grant || !matches(scope, grant.root)) return;
		for (const item of this.#pending.values())
			if (item.grant === grant) item.invalid ??= "stopped";
		this.#close(grant);
	}
	invalidate(scope: Scope, note: string, why: string) {
		for (const grant of this.#grants.values())
			if (matches(scope, grant.root) && grant.root.note === note)
				this.#close(grant);
		for (const item of this.#pending.values())
			if (matches(scope, item.use) && item.use.note === note) {
				item.invalid = why;
				if (!item.sending) void this.#cancel(item, why);
			}
	}

	#turn(handle: TurnHandle) {
		const prior = this.#turns.get(handle);
		if (prior) return prior;
		const turn: Turn = {
			busy: false,
			ended: false,
			cards: 0,
			declined: new Set(),
			grants: new Map(),
		};
		this.#turns.set(handle, turn);
		handle.onEnd(async () => {
			turn.ended = true;
			for (const grant of turn.grants.values()) this.#close(grant);
			for (const item of this.#pending.values())
				if (item.turn === turn) await this.#cancel(item, "ended");
		});
		return turn;
	}

	async ask(
		turn: PrivateToolTurn,
		note: string,
		op: VaultOperation,
		purpose: string,
	) {
		const work = await vaultWork(this.host, turn);
		const state = this.#turn(work.handle);
		if (this.#stopped || state.ended || work.veto() || !turn.waitForOwner)
			throw new ToolRefusal("The turn ended.");
		if (state.declined.has(note)) throw new ToolRefusal(declined);
		if (state.busy)
			throw new ToolRefusal("Another request is waiting in this turn.");
		const auto = reads(op) ? state.grants.get(note) : undefined;
		if (!auto && state.cards >= 10)
			throw new ToolRefusal("This turn already asked for ten cards.");
		state.busy = true;
		try {
			if (
				auto &&
				(auto.root.work.agent !== work.agent ||
					!matches(work.scope, auto.root) ||
					auto.root.work.assignment !== work.assignment ||
					!(await this.uses.current(auto.root, auto.login).catch(() => false)))
			) {
				this.#close(auto);
				throw new ToolRefusal("The work or login changed. Nothing was sent.");
			}
			const use = await this.uses.create(work, note, op, purpose, auto?.root);
			const item: Pending = {
				turn: state,
				use,
				auto,
				grant: auto,
				sending: false,
				ready: Promise.withResolvers<void>(),
				answer: Promise.withResolvers<string>(),
			};
			this.#pending.set(use.id, item);
			const abort = () => void this.#cancel(item, "stopped");
			turn.signal?.addEventListener("abort", abort, { once: true });
			try {
				const why = this.#veto(item);
				if (why) await this.#cancel(item, why);
				else if (auto) await this.#spend(item, auto.login, "once");
				else {
					state.cards++;
					this.#notify(use);
					await turn.waitForOwner(() => item.ready.promise);
				}
				return await item.answer.promise;
			} finally {
				turn.signal?.removeEventListener("abort", abort);
				if (this.#pending.has(use.id)) await this.#cancel(item, "stopped");
			}
		} finally {
			state.busy = false;
		}
	}
	#veto(item: Pending) {
		return (
			item.invalid ??
			item.use.work.veto() ??
			(this.#stopped
				? "restart"
				: item.turn.ended
					? "ended"
					: !item.sending && item.auto && !this.#grants.has(item.auto.root.id)
						? "stopped"
						: undefined)
		);
	}
	async #cancel(item: Pending, why: string) {
		item.invalid = why;
		if (item.sending) return;
		try {
			const outcome =
				(await this.uses.drop(item.use, why)) ??
				(await this.uses.get(item.use.work.scope, item.use.id));
			if (outcome.state !== "sending") this.#settle(item, outcome);
		} catch {
			this.#settle(item, { state: "unknown", why: null });
		}
	}
	#settle(item: Pending, outcome: Outcome, result?: VaultResult) {
		const { use, turn } = item;
		if (!this.#pending.delete(use.id)) return;
		if (outcome.state === "declined") turn.declined.add(use.note);
		const grant = turn.grants.get(use.note);
		if (grant) {
			const request = grant.requests.find((r) => r.id === use.id);
			if (request) request.state = outcome.state;
			if (
				grant.requests.length >= 20 ||
				["withheld", "declined", "dropped", "unknown"].includes(outcome.state)
			)
				this.#close(grant);
		}
		if (item.grant) this.#release(item.grant);
		item.ready.resolve();
		item.answer.resolve(answerOf(outcome, result));
		this.#notify(use);
	}

	async press(
		scope: Scope,
		id: string,
		decision: Decision,
		digest: string,
		login: () => Login,
	) {
		const item = this.#pending.get(id);
		if (
			!item ||
			item.sending ||
			item.auto ||
			!matches(scope, item.use) ||
			item.use.digest !== digest
		)
			return false;
		if (decision === "work" && !reads(item.use.op))
			throw bad("A write needs its own consent.");
		const access = login();
		try {
			return await this.#spend(item, access, decision);
		} catch (error) {
			access.close();
			throw error;
		}
	}

	async #spend(item: Pending, login: Login, decision: Decision) {
		const { use, auto, turn } = item;
		const pin =
			decision === "decline"
				? undefined
				: await resolveVault(use.host, this.consoleHost).catch(() => undefined);
		const signedIn = await login.recheck().then(
			() => true,
			() => false,
		);
		const veto = () =>
			this.#veto(item) ?? (!signedIn || login.veto() ? "login" : undefined);
		const outcome = await this.uses.decide(use, login, veto, decision, !!pin);
		const why = veto();
		if (!outcome.spent || !outcome.row || !pin || why) {
			if (!auto) login.close();
			if (outcome.spent && outcome.state === "sending") {
				await this.uses.drop(use, why ?? "stopped", "sending");
				this.#settle(item, { state: "dropped", why: why ?? "stopped" });
				return false;
			}
			if (
				outcome.state !== "sending" &&
				outcome.state !== "waiting" &&
				(!item.sending || outcome.spent)
			)
				this.#settle(item, outcome);
			return outcome.spent;
		}
		// No await from commit to the start of the pinned TLS request.
		const row = outcome.row;
		const sent = this.custody.use(row, row, (value) =>
			sendVault(pin, row, use.op, value),
		);
		item.sending = true;
		let grant = auto;
		if (decision === "work" && !item.interrupted) {
			grant = { root: use, login, turn, requests: [] };
			turn.grants.set(use.note, grant);
			this.#grants.set(use.id, grant);
			item.grant = grant;
		}
		grant?.requests.push({
			id: use.id,
			method: use.op.method,
			path: use.op.path,
			state: "sending",
		});
		item.ready.resolve();
		this.#notify(use);
		void this.#deliver(item, login, sent, grant);
		return true;
	}
	async #deliver(
		item: Pending,
		login: Login,
		sent: Promise<VaultResult>,
		grant?: Grant,
	) {
		try {
			const result = await sent.catch((): VaultResult => ({ state: "failed" }));
			const outcome = await this.uses.finish(item.use, login, result, () =>
				this.#veto(item),
			);
			this.#settle(item, outcome, result);
		} catch {
			this.host.logger.warn("vault delivery could not be confirmed");
			this.#settle(item, { state: "unknown", why: null });
		} finally {
			if (!grant) login.close();
		}
	}

	async #refresh(scope?: Scope) {
		for (const item of this.#pending.values()) {
			if (item.sending || item.auto || (scope && !matches(scope, item.use)))
				continue;
			const result = await this.uses.decide(
				item.use,
				undefined,
				() => this.#veto(item),
				undefined,
			);
			if (
				result.state !== "waiting" &&
				result.state !== "sending" &&
				!item.sending
			)
				this.#settle(item, result);
		}
		for (const grant of this.#grants.values()) {
			if (scope && !matches(scope, grant.root)) continue;
			if (
				!(await this.uses.current(grant.root, grant.login).catch(() => false))
			)
				this.#close(grant);
		}
	}
	#view(row: VaultUse): VaultUse {
		const item = this.#pending.get(row.id);
		const grant = this.#grants.get(row.id);
		const use = item?.use ?? grant?.root;
		if (!use) return row;
		const { path, body, contentType } = use.op;
		return {
			...row,
			work: use.work.view,
			...(row.state === "waiting" &&
				item &&
				!item.auto && {
					ask: {
						path,
						body: body ?? null,
						contentType: contentType ?? null,
						purpose: use.purpose,
						digest: use.digest,
					},
				}),
			...(grant && { consent: { requests: grant.requests } }),
		};
	}
	async one(scope: Scope, id: string) {
		const row = await this.uses.get(scope, id);
		if (row.id !== id) throw missing();
		return this.#view(row);
	}
	async live(scope: Scope) {
		await this.#refresh(scope);
		const ids = new Set<string>();
		for (const grant of this.#grants.values())
			if (matches(scope, grant.root)) ids.add(grant.root.id);
		for (const item of this.#pending.values())
			if (matches(scope, item.use) && !item.auto) ids.add(item.use.id);
		if (!ids.size) return { uses: [], next: null };
		const rows = await this.uses.page(scope, { ids: [...ids] });
		return {
			uses: rows.uses
				.map((row) => this.#view(row))
				.filter((row) => row.ask || row.consent || row.state === "sending"),
			next: null,
		};
	}
}
