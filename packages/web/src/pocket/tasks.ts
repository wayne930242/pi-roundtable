import {
	TaskLedgerError,
	type TaskLedgerView,
	type TaskSummary,
} from "pi-roundtable";
import { HttpError } from "../app/api-http.ts";
import { missing, nextRunOf } from "../app/task-http.ts";
import { checkOf } from "../app/task-views.ts";
import { needsSource, type WorkHandoff } from "../app/work-handoff.ts";
import type { PocketAccess } from "./access.ts";
import type { Cowriting } from "./cowrite.ts";
import {
	DuplicateRequest,
	type Paper,
	type PocketStore,
	type Receipt,
} from "./store.ts";
import type {
	PocketFromTaskInput,
	PocketNote,
	PocketTask,
	PocketTaskInput,
	PocketTaskReceipt,
} from "./types.ts";

/** The link stores no snapshot and confers no authority. Reuse the task board's
 * source rules for drafts and project only the public summary fields. */
export class PocketTasks {
	constructor(
		private readonly store: PocketStore,
		private readonly book: TaskLedgerView,
		private readonly drafts: WorkHandoff,
		private readonly access: PocketAccess,
		private readonly beside: Pick<Cowriting, "view">,
	) {}

	async #task(id: string) {
		try {
			return await this.book.get(id);
		} catch (error) {
			if (
				error instanceof TaskLedgerError &&
				(error.code === "denied" || error.code === "not-found")
			)
				return undefined;
			throw error;
		}
	}

	async notes(rows: Paper[]): Promise<PocketNote[]> {
		const ids = new Set(rows.flatMap((row) => row.links));
		const tasks: TaskSummary[] = [];
		for (const id of ids) {
			const task = await this.#task(id);
			if (task && task.id === id) tasks.push(task);
		}
		const drafts = tasks.filter(needsSource);
		const readable = drafts.length
			? await this.drafts.visibleSources(drafts, this.access)
			: undefined;
		const views = new Map<string, PocketTask>();
		for (const task of tasks) {
			if (needsSource(task) && !readable?.has(task.id)) continue;
			const { id, title, status, assignee, progress } = task;
			const { standingPending, standingDecision, check } = task;
			views.set(id, {
				id,
				title,
				status,
				assignee,
				progress,
				...(standingPending && { standingPending }),
				...(standingDecision && { standingDecision }),
				...(check && { check: checkOf(check) }),
				...nextRunOf(task),
			});
		}
		const beside = await this.beside.view(this.access, rows);
		return rows.map((paper) => {
			const { links, guest: _guest, ...row } = paper;
			return {
				...row,
				tasks: links.flatMap((id) => views.get(id) ?? []),
				...beside(paper),
			};
		});
	}

	async note(row: Paper) {
		const [note] = await this.notes([row]);
		if (!note) throw missing();
		return note;
	}

	async #once(requestId: string, run: () => Promise<void>) {
		let receipt = await this.store.receipt(requestId);
		if (!receipt) {
			await this.access.recheck();
			try {
				await run();
			} catch (error) {
				if (!(error instanceof DuplicateRequest)) throw error;
			}
			receipt = await this.store.receipt(requestId);
		}
		if (!receipt) throw missing();
		return receipt;
	}

	async #read(link: Receipt) {
		const note = await this.note(await this.store.get(link.note));
		const task = note.tasks.find((row) => row.id === link.task);
		if (!task) throw missing();
		return { note, task };
	}

	async create(
		id: string,
		{ requestId, title, assignee, description }: PocketTaskInput,
	): Promise<PocketTaskReceipt> {
		await this.store.get(id);
		const link = await this.#once(requestId, async () => {
			// Never infer a description from the private note or attach it as a source.
			await this.book.create(
				{ title, assignee, ...(description !== undefined && { description }) },
				(tx, taskId) => this.store.recordCreated(tx, requestId, id, taskId),
			);
		});
		if (link.fromTask || link.note !== id) throw reused();
		return this.#read(link);
	}

	async fromTask({ requestId, taskId: id }: PocketFromTaskInput) {
		const link = await this.#once(requestId, async () => {
			const task = await this.#task(id);
			if (!task || task.id !== id) throw missing();
			const proof = needsSource(task)
				? await this.drafts.changeGuard(task, this.access)
				: undefined;
			await this.access.recheck();
			await this.store.fromTask(requestId, task, async (tx) => {
				if (proof && (!(await proof.lock(tx)) || proof.veto())) throw missing();
			});
		});
		if (!link.fromTask || link.task !== id) throw reused();
		return (await this.#read(link)).note;
	}
}

const reused = () =>
	new HttpError(409, "That request ID already belongs to a different link.");
