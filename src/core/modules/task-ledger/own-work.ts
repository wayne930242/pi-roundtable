import type { SQL, TransactionSQL } from "bun";
import { lockOwner } from "../../identity/owner-lock.ts";
import { SYSTEM_PRINCIPAL } from "../../identity/principal-store.ts";
import type { LedgerHost } from "./access.ts";
import type { TaskLedger } from "./ledger-port.ts";
import { findPlace } from "./task-places.ts";

type Generated = Parameters<NonNullable<TaskLedger["excludeGeneratedWork"]>>[0];

/** A session link alone says nothing about who assigned the work. */
export function ownWork(
	sql: SQL,
	host: LedgerHost,
): Pick<TaskLedger, "ownWork" | "excludeGeneratedWork"> {
	const exclusions = new Set<Generated>();
	return {
		excludeGeneratedWork(check) {
			exclusions.add(check);
		},
		async ownWork({ speaker, agent, channel }) {
			const owner = speaker?.principalId;
			if (
				!owner ||
				owner === SYSTEM_PRINCIPAL ||
				speaker.tier !== "owner" ||
				!agent?.task ||
				agent.group !== undefined ||
				agent.home !== channel ||
				agent.session !== channel
			)
				return;
			const {
				name,
				task: { taskId, conversationId },
			} = agent;
			async function check(tx: TransactionSQL, lock: boolean) {
				const place = await findPlace(tx, host, channel, owner, lock);
				if (
					typeof place === "string" ||
					place.closed ||
					place.agent !== name ||
					place.taskId !== taskId ||
					place.conversationId !== conversationId
				)
					return;
				const { team, assignmentVersion } = place;
				// Use the assigning event, not the author of the latest change or session link.
				// Starting a draft confirms only the assignment the owner saw on that draft.
				const [assigned] =
					await tx`SELECT 1 FROM ledger_tasks t JOIN ledger_events e
					ON (e.team_id,e.owner_id,e.task_id,e.version)=(t.team_id,t.owner_id,t.id,t.assignment_version)
					WHERE t.team_id=${team} AND t.owner_id=${owner} AND t.id=${taskId}
					AND t.assignment_version=${assignmentVersion} AND (e.agent IS NULL OR
					(t.work->'initial'->>'assignmentVersion')::integer=t.assignment_version)`;
				if (!assigned || !(await lockOwner(tx, place.owner))) return;
				for (const generated of exclusions)
					if (await generated(tx, { team, owner: place.owner, taskId })) return;
				return place;
			}
			const result = await sql.begin((tx) => check(tx, false));
			if (!result) return;
			const { title, assignmentVersion, team } = result;
			return {
				taskId,
				title,
				assignmentVersion,
				async lock(tx) {
					const current = await check(tx, true);
					return (
						current?.team === team &&
						current.assignmentVersion === assignmentVersion
					);
				},
			};
		},
	};
}
