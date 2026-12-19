import type { TransactionSQL } from "bun";
import type { ChannelKey } from "pi-roundtable";
import type { ArchivedSegment, TaskWorkSource } from "../api-types.ts";
import type { Authenticated } from "../auth/authenticator.ts";
import type { OwnerAppOptions } from "./app-options.ts";
import { sessionCheck } from "./owner-task.ts";
import type { SegmentRoom } from "./segment-log.ts";
import { missing } from "./task-http.ts";

export type RoomLink = Extract<TaskWorkSource, ArchivedSegment>;
/** An independent task needs no ancestor. A prepared task carries the same
 * concrete room proof as the draft at the end of its chain. */
export type SourceProof = true | { link: RoomLink; room: SegmentRoom };

/** Revalidate only the exact facts from the authorized read. A verifier or
 * another pool checkout cannot run inside a ledger transaction. */
export class WorkWitness {
	#excluded?: (() => boolean) | undefined;
	#parent?: (() => boolean) | undefined;
	constructor(
		private readonly host: OwnerAppOptions,
		private readonly admission: Authenticated,
		private readonly proof: Exclude<SourceProof, true>,
	) {}

	veto() {
		return !!this.#excluded?.() || !!this.#parent?.();
	}

	async lock(tx: TransactionSQL) {
		const { room, link } = this.proof;
		const { actor, visitor } = this.admission;
		const { agents, sourceVeto } = this.host;
		if (
			!(await agents.lockWorkSource?.(tx, {
				ownerId: visitor.principal.id,
				identity: actor
					? { provider: actor.provider, subject: actor.subject }
					: null,
				definition:
					room.kind === "thread"
						? null
						: {
								kind: room.kind ?? "agent",
								name: room.name,
								createdAt: room.born,
								status: link.kind === "archive" ? "archived" : "active",
							},
			}))
		)
			return false;
		if (room.kind === "thread") {
			if (!room.opened || !room.origin) return false;
			const [thread] = await tx`SELECT 1 FROM web_threads WHERE id=${room.name}
				AND created_at=${room.opened}::timestamptz AND parent=${room.origin} FOR SHARE`;
			if (!thread) return false;
			this.#parent = await sourceVeto?.(room.origin as ChannelKey, tx);
		}
		// Segment ids name the first non-divider row.
		const [first] =
			await tx`SELECT 1 FROM web_room_messages WHERE id=${link.segment} AND room=${link.room} FOR SHARE`;
		if (!first) return false;
		this.#excluded = await sourceVeto?.(room.room as ChannelKey, tx);
		return !this.veto();
	}

	/** Run after the last asynchronous login check, not in place of it. Keep
	 * status witnesses in one transaction so no sibling outlives its lock. */
	static async confirm(
		host: OwnerAppOptions,
		admission: Authenticated,
		sources: Iterable<WorkWitness>,
	) {
		const stale = new Set<WorkWitness>();
		await host.database.begin(async (tx) => {
			if (!(await sessionCheck(admission)(tx))) throw missing();
			for (const source of sources) {
				if (!(await source.lock(tx))) stale.add(source);
			}
		});
		return stale;
	}
}
