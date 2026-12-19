import {
	TaskLedgerError,
	type TaskLedgerView,
	type TaskSummary,
} from "pi-roundtable";
import type {
	ArchivedSegment,
	TaskDraftStartInput,
	TaskTurnView,
	TaskWorkInput,
	TaskWorkSource,
	TaskWorkView,
} from "../api-types.ts";
import type { Authenticated } from "../auth/authenticator.ts";
import { Gate } from "../gate.ts";
import { json } from "../http.ts";
import { viewerOf } from "../web-app.ts";
import { bodyOf } from "./api-http.ts";
import type { OwnerAppOptions } from "./app-options.ts";
import { archiveAccess } from "./archive-access.ts";
import { sessionCheck } from "./owner-task.ts";
import type { RoomLog } from "./room-log.ts";
import type { Rooms } from "./rooms.ts";
import { SegmentLog, type SegmentRoom } from "./segment-log.ts";
import {
	invalid,
	missing,
	only,
	revision,
	sessionView,
	type TaskGuard,
	taskUuid,
} from "./task-http.ts";
import { workAccess } from "./work-access.ts";
import { storedSource } from "./work-reference.ts";
import {
	type RoomLink,
	type SourceProof,
	WorkWitness,
} from "./work-witness.ts";

export interface HandoffHost {
	host: OwnerAppOptions;
	rooms: Rooms;
	log: RoomLog;
}

/** A recheck of the original speaker alone cannot catch a changed proxy assertion, or
 * a different principal on a live web session. Return the verifier's full admission:
 * the same speaker may now have different roles. Do not reuse the console gate memo. */
export async function workLogin(
	host: OwnerAppOptions,
	request: Request,
	admission: Authenticated,
) {
	const { actor, session, visitor } = admission;
	if (
		(await new Gate({ registry: host.registry }).required(viewerOf(visitor)))
			.length
	)
		throw missing();
	if (host.authMode === "oidc") {
		if (!actor || !session || !admission.watchSession) throw missing();
		const [valid] = await host.database`SELECT 1 FROM web_sessions
			WHERE id_hash=${Buffer.from(session, "hex")} AND expires_at>now()
			AND principal_id=${visitor.principal.id} AND actor->>'provider'=${actor.provider}
			AND actor->>'subject'=${actor.subject}`;
		if (!valid) throw missing();
	} else if (host.authMode === "verifier") {
		const current = await host.authenticator.authenticate(request);
		if (
			"refusal" in current ||
			current.visitor.tier !== "owner" ||
			current.visitor.principal.disabled ||
			current.visitor.principal.id !== visitor.principal.id ||
			current.visitor.speakerId !== visitor.speakerId ||
			current.actor?.provider !== actor?.provider ||
			current.actor?.subject !== actor?.subject
		)
			throw missing();
		return current;
	}
}

type TaskLink = Exclude<TaskWorkSource, ArchivedSegment>;

/** A reserved link, saved message or status card does not prove dispatch. */
export function needsSource(
	task: TaskSummary,
): task is TaskSummary & { work: { source: string } } {
	return (
		task.work?.source !== undefined &&
		!task.work.initial &&
		!task.admittedBranch
	);
}

/** Scope all resolutions to a single admitted request. Never open a room or a task turn
 * to check a reference. Each call gets fresh grants; no lookup survives a confirmation. */
export class WorkHandoff {
	constructor(
		private readonly app: HandoffHost,
		private readonly request: Request,
		private readonly admission: Authenticated,
		private readonly book: TaskLedgerView,
		private readonly paged = false,
		// Browser downloads and the owner status feed also support cookie-only GETs.
		private readonly pin: "required" | "optional" = "required",
	) {}

	async #rooms(links: RoomLink[], selection?: TaskWorkInput["selection"]) {
		const allowed = new Map<RoomLink, SegmentRoom>();
		const kind = links[0]?.kind;
		if (!kind) return allowed;
		const { host, rooms, log } = this.app;
		const { request, admission } = this;
		const policy = host.archivedHistory;
		const active =
			kind === "room"
				? workAccess(host, rooms, request, admission, undefined, this.pin)
				: undefined;
		const archived =
			kind === "archive" && policy?.owner === admission.visitor.principal.id
				? archiveAccess(host, policy, request, admission, this.pin)
				: undefined;
		const access = active ?? archived;
		if (!access) return allowed;
		const scope = async (
			final: boolean,
		): Promise<ReadonlyMap<string, SegmentRoom>> => {
			if (active) return active.scope(final || undefined);
			if (archived) return archived.scope(undefined, final);
			throw missing();
		};
		try {
			const original = await scope(false);
			const logReader = new SegmentLog(host.database, log);
			const found = await logReader.linked(
				original,
				links,
				selection && typeof selection.message === "number"
					? { message: selection.message, text: selection.text }
					: undefined,
			);
			const current = await scope(true);
			access.veto();
			for (const link of links) {
				const { room, segment, generation } = link;
				const live = current.get(room);
				if (
					found.get(segment) === room &&
					original.get(room)?.generation === generation &&
					live?.generation === generation
				)
					allowed.set(link, live);
			}
			return allowed;
		} finally {
			access.close();
		}
	}

	async #ledger(links: TaskLink[], selection?: TaskWorkInput["selection"]) {
		const allowed = new Map<TaskWorkSource, SourceProof>();
		const first = links[0];
		if (!first) return allowed;
		if (selection) {
			await this.requireTask(first.taskId);
			let after: string | undefined;
			do {
				const page = await this.book.history(first.conversationId, {
					limit: 50,
					...(after && { after }),
				});
				if (
					page?.session.taskId !== first.taskId ||
					page.session.conversationId !== first.conversationId
				)
					return allowed;
				const picked = page.messages.find(
					(message) => message.id === selection.message,
				);
				if (picked) {
					const proof = await this.requireTask(first.taskId);
					if (picked.text.includes(selection.text))
						allowed.set(first, proof ?? true);
					return allowed;
				}
				after = page.next;
			} while (after);
			return allowed;
		}
		// Keep the original bulk read for an unpaged board. A page can reference
		// sources outside its window; resolve just those distinct tasks by id.
		const ids = new Set(links.map((link) => link.taskId));
		const tasks =
			this.paged || ids.size === 1
				? await Promise.all([...ids].map((id) => this.book.get(id)))
				: await this.book.list();
		const sources = new Map<string, { id: string; proof: SourceProof }>();
		for (const task of tasks) {
			if (!task || !ids.has(task.id)) continue;
			const proof = needsSource(task)
				? await this.#source(task.work.source)
				: true;
			if (!proof) continue;
			for (const session of task.sessions)
				if (task.id === session.taskId)
					sources.set(session.conversationId, { id: task.id, proof });
		}
		for (const link of links) {
			const source = sources.get(link.conversationId);
			if (source?.id === link.taskId) allowed.set(link, source.proof);
		}
		return allowed;
	}

	async #readable(
		links: TaskWorkSource[],
		selection?: TaskWorkInput["selection"],
	) {
		const ledger: TaskLink[] = [],
			active: RoomLink[] = [],
			archived: RoomLink[] = [];
		for (const link of links) {
			if (link.kind === "task") ledger.push(link);
			else if (link.kind === "archive") archived.push(link);
			else active.push(link);
		}
		const allowed = await this.#ledger(ledger, selection);
		for (const group of [active, archived])
			for (const [link, room] of await this.#rooms(group, selection))
				allowed.set(link, { link, room });
		return allowed;
	}

	async draft({ source, selection }: TaskWorkInput) {
		if (!source) return { work: {}, witness: undefined };
		const proof = (await this.#readable([source], selection)).get(source);
		if (!proof) throw missing();
		return {
			work: { source: JSON.stringify(source) },
			witness: this.#witness(proof),
		};
	}

	/** A saved room can have moved in or out of the archive. Resolve only the same
	 * generation and segment, through the corresponding current authorization path. */
	async #link(encoded: string) {
		const source = storedSource(encoded);
		if (source && source.kind !== "task")
			source.kind = (await this.app.rooms.resolve(source.room))
				? "room"
				: "archive";
		return source;
	}

	/** A task source may itself be a prepared draft. Stop at the first independent
	 * parent, without exposing or copying any ancestor into the child's link. */
	async #source(encoded: string): Promise<SourceProof | undefined> {
		let link = await this.#link(encoded);
		const seen = new Set<string>();
		while (link?.kind === "task") {
			if (seen.has(link.taskId)) return;
			seen.add(link.taskId);
			const scope = await this.book.workScope?.(
				link.taskId,
				link.conversationId,
			);
			if (!scope) return;
			if (scope.draftSource === undefined) return true;
			link = await this.#link(scope.draftSource);
		}
		if (!link) return;
		const room = (await this.#rooms([link])).get(link);
		if (room) return { link, room };
	}

	/** A campaign read needs no work fields or full task history. */
	private async requireTask(taskId: string) {
		const scope = await this.book.workScope?.(taskId);
		if (!scope) throw missing();
		if (scope.draftSource === undefined) return;
		const proof = await this.#source(scope.draftSource);
		if (!proof) throw missing();
		if (proof !== true) return proof;
	}

	#witness(proof: SourceProof) {
		if (proof !== true)
			return new WorkWitness(this.app.host, this.admission, proof);
	}

	async sessionSource(taskId: string) {
		return this.#witness((await this.requireTask(taskId)) ?? true);
	}

	async confirm(source: WorkWitness) {
		const stale = await WorkWitness.confirm(this.app.host, this.admission, [
			source,
		]);
		if (stale.has(source) || source.veto()) throw missing();
	}

	/** Recheck the original login on both sides of the read, then confirm
	 * its exact source. Only reads may be repeated by the guard. */
	async checkTask<T>(
		taskId: string,
		guard: TaskGuard,
		read?: () => Promise<T>,
	) {
		const { source, result } = await guard.recheck(async () => ({
			source: await this.sessionSource(taskId),
			result: await read?.(),
		}));
		if (source) await this.confirm(source);
		if (guard.veto()) throw missing();
		return result;
	}

	async #resolve(tasks: TaskSummary[]) {
		const sources = new Map<string, TaskWorkSource>();
		for (const task of tasks) {
			if (task.work?.source === undefined) continue;
			const source = await this.#link(task.work.source);
			if (source) sources.set(task.id, source);
		}
		const allowed = await this.#readable([...sources.values()]);
		const witnesses = new Map<string, WorkWitness>();
		for (const [id, link] of sources) {
			const proof = allowed.get(link);
			if (!proof) {
				sources.delete(id);
				continue;
			}
			const witness = this.#witness(proof);
			if (witness) witnesses.set(id, witness);
		}
		return { sources, witnesses };
	}

	/** Confirm every link in one transaction after the final login, including
	 * links through prepared sessions. Only the immediate link goes on the wire. */
	async #verifiedSources(tasks: TaskSummary[], guard: TaskGuard) {
		const { sources, witnesses } = await guard.recheck(() =>
			this.#resolve(tasks),
		);
		if (witnesses.size) {
			const stale = await WorkWitness.confirm(
				this.app.host,
				this.admission,
				witnesses.values(),
			);
			for (const [id, witness] of witnesses)
				if (stale.has(witness) || witness.veto()) sources.delete(id);
		}
		if (guard.veto()) throw missing();
		return { sources, witnesses };
	}

	async visibleSources(tasks: TaskSummary[], guard: TaskGuard) {
		return (await this.#verifiedSources(tasks, guard)).sources;
	}

	/** Keep the proof from this read, not a fresh resolution after the task wait.
	 * Links on independent tasks are optional and cannot veto their own edits. */
	async changeGuard(
		task: TaskSummary,
		guard: TaskGuard,
	): Promise<Parameters<TaskLedgerView["change"]>[2]> {
		const { sources, witnesses } = await this.#verifiedSources([task], guard);
		if (!needsSource(task)) return;
		if (!sources.has(task.id)) throw missing();
		const source = witnesses.get(task.id);
		const login = sessionCheck(this.admission);
		return {
			lock: async (tx) =>
				(await login(tx)) && (!source || (await source.lock(tx))),
			veto: () => guard.veto() || !!source?.veto(),
		};
	}

	async views(tasks: TaskSummary[], guard: TaskGuard) {
		const sources = await this.visibleSources(tasks, guard);
		const views = new Map<string, TaskWorkView>();
		for (const task of tasks) {
			const { id, work } = task;
			if (!work) continue;
			const view: TaskWorkView = {};
			const source = sources.get(id);
			if (source) view.source = source;
			// A draft still needs source access. Once started, the child is an independent task.
			else if (needsSource(task)) continue;
			if (work.initial) {
				const { version, assignmentVersion, agent, conversationId, document } =
					work.initial;
				view.initial = {
					version,
					assignmentVersion,
					agent,
					conversationId,
					document,
				};
			}
			views.set(id, view);
		}
		return views;
	}

	async readTask(task: TaskSummary, guard: TaskGuard) {
		const work = (await this.views([task], guard)).get(task.id);
		if (!work) throw missing();
		return work;
	}

	async start(id: string, guard: TaskGuard, repeatStanding = false) {
		const body = await bodyOf(this.request);
		only(
			body,
			"version",
			"assignmentVersion",
			"requestId",
			"confirmStandingOnce",
		);
		const { confirmStandingOnce } = body;
		if (
			confirmStandingOnce !== undefined &&
			(repeatStanding ||
				typeof confirmStandingOnce !== "string" ||
				!/^[a-f0-9]{64}$/.test(confirmStandingOnce))
		)
			throw invalid();
		const { version, assignmentVersion, requestId }: TaskDraftStartInput = {
			version: revision(body.version),
			assignmentVersion: revision(body.assignmentVersion),
			requestId: taskUuid(body.requestId),
		};
		await guard.recheck();
		const task = await this.book.get(id);
		if (!task?.work || (repeatStanding && !task.standing)) throw missing();
		const start = repeatStanding
			? this.book.startNextCampaign
			: this.book.startDraft;
		if (!start) throw missing();
		// Resolve the original draft outside SQL, even after work.initial commits.
		// This opening must still pin its source at reservation and dispatch.
		const login = sessionCheck(this.admission);
		let source: WorkWitness | undefined;
		const recheck = async () => {
			source = await guard.recheck(async () => {
				if (!needsSource(task)) return;
				const proof = await this.#source(task.work.source);
				if (!proof) throw missing();
				return this.#witness(proof);
			});
		};
		await recheck();
		try {
			if (
				Boolean(task.work.initial) !== repeatStanding ||
				version !== task.version ||
				assignmentVersion !== task.assignmentVersion ||
				(!repeatStanding && task.standingReview !== confirmStandingOnce)
			)
				throw new TaskLedgerError("conflict");
			const result = await start.call(
				this.book,
				{ id, version, assignmentVersion },
				{
					requestId,
					recheck,
					veto: () => guard.veto() || !!source?.veto(),
					checkSession: async (tx) =>
						(await login(tx)) && (!source || (await source.lock(tx))),
					...(task.standing && !repeatStanding && { confirmStandingOnce }),
				},
			);
			return json({
				session: sessionView(result.session),
				version: result.version,
				status: result.status,
			} satisfies TaskTurnView);
		} catch (error) {
			if (error instanceof TaskLedgerError) {
				// Only these two errors are already indistinguishable from a hidden task.
				if (error.code === "denied" || error.code === "not-found") throw error;
				// Both preflight and reservation can reveal the revision or draft state.
				if (needsSource(task)) {
					await guard.recheck();
					if (source) await this.confirm(source);
					if (guard.veto() || source?.veto()) throw missing();
				}
				throw error;
			}
			// No runtime text or details in the receipt, including a late refusal.
			throw missing();
		}
	}
}
