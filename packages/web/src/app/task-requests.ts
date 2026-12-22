import type { LedgerTask, Migration, TaskLedgerView } from "pi-roundtable";
import { missing } from "./task-http.ts";

/** Which task each request made. The id is the page's own and names nothing but that request. */
export const taskRequestsMigration: Migration = {
	name: "web-task-requests",
	async up(sql) {
		await sql`CREATE TABLE IF NOT EXISTS web_task_requests (
			owner_id text NOT NULL, request_id uuid NOT NULL, task_id text NOT NULL,
			made_at timestamptz NOT NULL DEFAULT clock_timestamp(),
			PRIMARY KEY (owner_id, request_id)
		)`;
	},
};

class MadeBefore extends Error {}

/** Makes a task, or with the id of a request that already made one returns that task as it is now. */
export function createOnce(
	book: Pick<TaskLedgerView, "create" | "get">,
	owner: string,
	requestId: string | undefined,
): TaskLedgerView["create"] {
	if (requestId === undefined) return book.create.bind(book);
	return async (input, check): Promise<LedgerTask> => {
		let before: string | undefined;
		try {
			return await book.create(input, async (tx, taskId) => {
				if (!taskId || (check && !(await check(tx, taskId)))) return false;
				const [mine] =
					await tx`INSERT INTO web_task_requests (owner_id, request_id, task_id)
					VALUES (${owner}, ${requestId}, ${taskId}) ON CONFLICT DO NOTHING RETURNING 1`;
				if (mine) return true;
				const [first]: { id: string }[] =
					await tx`SELECT task_id AS id FROM web_task_requests
					WHERE owner_id = ${owner} AND request_id = ${requestId}`;
				before = first?.id;
				// This task goes with the transaction; the first one stands.
				throw new MadeBefore();
			});
		} catch (error) {
			if (!(error instanceof MadeBefore)) throw error;
		}
		const task = before && (await book.get(before));
		if (!task) throw missing();
		return task;
	};
}
