import type { TransactionSQL } from "bun";
import { type TaskLedger, TaskLedgerError } from "pi-roundtable";
import type { Authenticated } from "../auth/authenticator.ts";
import { json } from "../http.ts";
import { bodyOf, HttpError } from "./api-http.ts";
import { ownerTask, sessionCheck } from "./owner-task.ts";
import {
	erasePushes,
	hasAddRequests,
	type PurgeHost,
	SegmentPurge,
} from "./segment-purge.ts";
import { missing, only, revision, taskUuid } from "./task-http.ts";
import type { PageAccess } from "./task-pages.ts";
import { segmentReference } from "./work-reference.ts";

type Access = PageAccess & { book: ReturnType<TaskLedger["forOwner"]> };
type Erase = Parameters<NonNullable<Access["book"]["purge"]>>[1]["erase"];
type ErasedTask = Parameters<Erase>[1];

const deleted = () => json({ ok: true });

/** Deletes for good what the owner archived: a task, or an ended conversation of a room. */
export class PurgeRoutes {
	readonly segments: SegmentPurge;
	readonly #app: PurgeHost;
	constructor(app: PurgeHost) {
		this.#app = app;
		this.segments = new SegmentPurge(app);
	}

	/** One flag for both deletes, so the page never offers one that this host refuses. */
	supports({ purge, detachSources }: Access["book"]): boolean {
		return !!(purge && detachSources && this.#app.host.agents.endedRooms);
	}

	async task(
		request: Request,
		admission: Authenticated,
		access: Access,
		id: string,
	): Promise<Response> {
		const { book } = access;
		if (!this.supports(book) || !book.purge || new URL(request.url).search)
			throw missing();
		const { guard } = ownerTask(
			request,
			admission,
			access,
			this.#app.host.origin,
			taskUuid(id),
		);
		const body = await bodyOf(request, 4096);
		only(body, "version");
		const version = revision(body.version);
		await guard.recheck();
		try {
			await book.purge(
				{ id, version },
				{
					checkSession: guard.checkSession,
					veto: guard.veto,
					erase: (tx, task) => this.#erase(tx, task, book),
				},
			);
		} catch (error) {
			if (error instanceof TaskLedgerError && error.busy)
				throw new HttpError(
					409,
					"Something of this task is still running or waiting. Try again when it has ended.",
				);
			throw error;
		}
		this.#app.host.changed();
		return deleted();
	}

	async segment(
		request: Request,
		admission: Authenticated,
		access: Access,
		room: string,
	): Promise<Response> {
		const { detachSources: detach } = access.book;
		if (!this.supports(access.book) || !detach) throw missing();
		if (request.headers.get("origin") !== this.#app.host.origin)
			throw new HttpError(403, "Foreign origin.");
		const link = segmentReference(request, room);
		const drafts = access.handoffs();
		const { witness } = await access.recheck(async () => {
			// A room moves in and out of the archive under the same generation.
			const kind = (await this.#app.rooms.resolve(room)) ? "room" : "archive";
			return drafts.draft({ source: { kind, ...link } });
		});
		if (!witness) throw missing();
		await drafts.confirm(witness);
		if (access.veto()) throw missing();
		await this.segments.purge(link, witness, {
			checkSession: sessionCheck(admission),
			veto: () => access.veto() || request.signal.aborted || witness.veto(),
			detach,
		});
		return deleted();
	}

	/** What the console keeps of a task. Notes and Spaces stay, and only lose their link to it. */
	async #erase(tx: TransactionSQL, task: ErasedTask, book: Access["book"]) {
		const { team, owner, taskId, conversations, channels } = task;
		const [asking] = await tx`SELECT 1 FROM web_vault_uses
			WHERE team_id=${team} AND owner_id=${owner} AND task_id=${taskId}
			AND state IN ('waiting','sending') AND expires_at > clock_timestamp() LIMIT 1`;
		const open = new Set<string>(channels);
		if (
			asking ||
			this.#app.desk.openFrames().some(({ room }) => open.has(room))
		)
			return false;
		// One that was open a moment ago is still being written.
		await this.#app.cards.settled();
		await book.detachSources?.(
			tx,
			{ team, owner },
			conversations.map((conversationId) =>
				JSON.stringify({ kind: "task", taskId, conversationId }),
			),
		);
		await tx`DELETE FROM web_pocket_links WHERE team_id=${team} AND owner_id=${owner} AND task_id=${taskId}`;
		await tx`DELETE FROM web_space_runs WHERE team_id=${team} AND owner_id=${owner} AND task_id=${taskId}`;
		if (!channels.length) return true;
		const rooms = tx.array([...channels], "TEXT");
		await tx`DELETE FROM web_room_cards WHERE room = ANY(${rooms})`;
		const pushes: { id: string }[] =
			await tx`SELECT id::text FROM web_push_outbox WHERE tag = ANY(${rooms})`;
		await erasePushes(
			tx,
			pushes.map(({ id }) => id),
		);
		if (await hasAddRequests(tx))
			await tx`DELETE FROM web_connector_add_requests WHERE conversation = ANY(${rooms})`;
		return true;
	}
}
