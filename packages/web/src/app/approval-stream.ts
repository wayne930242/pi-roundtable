import type { ApprovalSnapshot } from "../api-types.ts";
import { ApprovalProjection } from "./approval-projection.ts";
import { cardLogin } from "./socket-cards.ts";
import { type SocketRouteOptions, viewerOfSocket } from "./socket-options.ts";
import type { AppSocket } from "./sockets.ts";

interface Watch {
	off(): void;
	reading: boolean;
	dirty: boolean;
	seen: Map<string, string>;
}

/** Runtime invalidations are global. Never turn another reader's activity into a
 * signal. Keep only authorized keys and phases, including calls still executing. */
export class ApprovalStream {
	#watch?: Watch;
	#closed = false;
	constructor(
		private readonly connection: AppSocket,
		private readonly options: SocketRouteOptions,
	) {}
	sync() {
		const { desk } = this.options;
		const api = desk.managed?.runtime;
		const live = desk.liveApprovals;
		if (this.#closed || !api || !live || this.connection.gated)
			return this.#release();
		if (this.#watch) return;
		const changed = () => this.refresh();
		const off = api.watch(changed);
		const unwatch = live.watch(changed);
		this.#watch = {
			off: () => {
				off();
				unwatch();
			},
			reading: false,
			dirty: false,
			seen: new Map(),
		};
		this.refresh();
	}
	refresh() {
		const watch = this.#watch;
		if (!watch || !this.connection.started) return;
		if (watch.reading) {
			watch.dirty = true;
			return;
		}
		watch.reading = true;
		this.#check(watch)
			.catch(() => {
				// On a lost proof, invalidate only a previously visible snapshot.
				this.#update(watch, new Map());
			})
			.finally(() => {
				watch.reading = false;
				if (this.#watch === watch && watch.dirty) {
					watch.dirty = false;
					this.refresh();
				}
			});
	}
	async #check(watch: Watch) {
		const {
			connection,
			options: { desk },
		} = this;
		const web = desk.managed,
			api = web?.runtime;
		if (!web || !api) return;
		const login = {
			who: { ...viewerOfSocket(connection), actor: connection.actor },
			...cardLogin(connection),
		};
		const states = await web.withAdmission(login, async (proof) => {
			const projection = new ApprovalProjection(web, api, proof, web.ledger);
			const active = await Promise.all(
				[...watch.seen.keys()].map((ref) => projection.read(ref)),
			);
			return projection.list(desk, login, ({ cards }: ApprovalSnapshot) => {
				const states = new Map<string, string>();
				for (const view of active) {
					const card = view?.();
					if (card && ["queued", "dispatched", "stopping"].includes(card.phase))
						states.set(card.ref, card.phase);
				}
				for (const card of cards) states.set(card.ref, card.generation);
				return states;
			});
		});
		this.#update(watch, states ?? new Map());
	}
	#update(watch: Watch, states: Map<string, string>) {
		const { connection } = this;
		if (
			this.#watch !== watch ||
			connection.gated ||
			!connection.started ||
			!connection.recheck
		)
			return;
		const changed =
			states.size !== watch.seen.size ||
			[...states].some(([ref, status]) => watch.seen.get(ref) !== status);
		watch.seen = states;
		if (changed)
			this.options.sockets.deliver(
				{ type: "approvals_changed" },
				{ connection },
			);
	}
	#release() {
		const watch = this.#watch;
		this.#watch = undefined;
		watch?.off();
	}
	stop() {
		this.#closed = true;
		this.#release();
	}
}
