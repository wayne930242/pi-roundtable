import {
	type AgentDirectory,
	characterOf,
	isHelper,
	TaskLedgerError,
	type TaskLedgerView,
} from "pi-roundtable";
import { readCharacter } from "pi-roundtable/characters";
import type { TaskStatusCardView, TaskStatusView } from "../api-types.ts";
import type { Authenticated, Authenticator } from "../auth/authenticator.ts";
import type { Gate } from "../gate.ts";
import { json } from "../http.ts";
import { viewerOf } from "../web-app.ts";

/** Read the cards first: every task referenced by them already exists when we look up its title. */
export async function taskStatus(
	book: Pick<TaskLedgerView, "statusCards" | "list">,
	directory: Pick<AgentDirectory, "agents">,
	admission: Authenticated,
	auth: Pick<Authenticator, "recheck">,
	gate: Pick<Gate, "required">,
): Promise<Response> {
	const { actor, session, expiresAt, visitor } = admission;
	const principal = visitor.principal.id;
	const rows = await book.statusCards();
	const tasks = rows.length ? await book.list() : [];
	const titles = new Map(tasks.map(({ id, title }) => [id, title]));
	// Match the board's session order, not the order in which cards appeared.
	const numbers = new Map<string, number>();
	for (const task of tasks) {
		if (task.sessions.length < 2) continue;
		for (const [index, session] of task.sessions.entries())
			numbers.set(session.conversationId, index + 1);
	}
	const agents = new Map(
		directory.agents().map((agent) => [agent.name, agent]),
	);
	// Never spread a row or an agent into the wire format, even when the ledger grows new fields.
	const cards = rows.map((row): TaskStatusCardView => {
		const entry = agents.get(row.agent);
		const agent = entry && !isHelper(entry) ? entry : undefined;
		const character = agent && readCharacter(characterOf(agent));
		const conversationNumber = numbers.get(row.conversationId);
		return {
			conversationId: row.conversationId,
			taskId: row.taskId,
			agent: row.agent,
			...(agent?.displayName && { agentDisplayName: agent.displayName }),
			...(conversationNumber && { conversationNumber }),
			assignmentVersion: row.assignmentVersion,
			status: row.status,
			revision: row.revision,
			updatedAt: row.updatedAt.toISOString(),
			placedAt: row.placedAt.toISOString(),
			placement: row.placement,
			readOnly: row.readOnly,
			title: titles.get(row.taskId) ?? "",
			...(character ? { character } : {}),
		};
	});
	const checked = await auth.recheck({ actor, session });
	if (
		"refusal" in checked ||
		checked.visitor.tier !== "owner" ||
		checked.visitor.principal.id !== principal ||
		(await gate.required(viewerOf(checked.visitor))).length ||
		(expiresAt && expiresAt.getTime() <= Date.now())
	)
		throw new TaskLedgerError("denied");
	return json({ cards } satisfies TaskStatusView);
}
