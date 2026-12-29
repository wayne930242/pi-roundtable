import { isDeepStrictEqual } from "node:util";
import type { SQL, TransactionSQL } from "bun";
import { type Static, Type } from "typebox";
import { campaignRevision } from "../../domain/campaign-tools.ts";
import type { SessionContext, SessionTool } from "../../domain/sessions.ts";
import { checkSupport } from "../../domain/todo-runtime.ts";
import { lockOwner } from "../../identity/owner-lock.ts";
import { ToolRefusal, toolTurn } from "../../plugin-api/tool-turn.ts";
import { toolError, toolText } from "../../shared/tool-result.ts";
import {
	type Actor,
	assignmentGeneration,
	type Book,
	generation,
	type LedgerHost,
} from "./access.ts";
import { text } from "./commands.ts";
import { TaskLedgerError, type TaskLedgerView } from "./ledger.ts";
import type { TaskRow } from "./reads.ts";
import { recordReview } from "./standing-requests.ts";
import { draftText, schedule } from "./standing-review-tool.ts";
import { firstRuns, standingTimings } from "./standing-transfer.ts";
import { type CheckDraft, lockCheck } from "./task-check-records.ts";
import type { CheckGrant, CheckRunner } from "./task-check-runner.ts";

export const CHECK_TOOL = "task_check";
const field = Type.String({ minLength: 1 });
const parameters = Type.Object(
	{
		action: Type.String({ enum: ["search", "get", "submit"] }),
		query: Type.Optional(Type.String()),
		status: Type.Optional(
			Type.String({ enum: ["open", "completed", "archived"] }),
		),
		limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })),
		cursor: Type.Optional(field),
		id: Type.Optional(field),
		duplicateCheck: Type.Optional(field),
		document: Type.Optional(field),
		assignee: Type.Optional(field),
		schedules: Type.Optional(Type.Array(schedule, { minItems: 1 })),
		reason: Type.Optional(field),
	},
	{ additionalProperties: false },
);
type Input = Static<typeof parameters>;
const description =
	"For this one requested task only. action=search finds the owner's tasks (query, status; limit 1–100, default 10; repeat query and status with cursor while more is true). action=get reads one by id. action=submit gives the owner your findings once: duplicateCheck, document and assignee, for a standing task also schedules, and reason when you suggest another knight or other times than the owner chose. The owner decides; nothing starts.";
const gone = "This check is over. Stop here.";

type Reader = (
	authorize: () => Promise<(tx: TransactionSQL) => Promise<Actor>>,
	speakerId: string,
) => Pick<TaskLedgerView, "get" | "listPage">;

/** The coordinator's one tool in the turn that looks at a request. It reads the owner's tasks and leaves findings. */
export function checkTool(
	sql: SQL,
	host: LedgerHost,
	runner: Pick<CheckRunner, "current">,
	publish: (book: Book) => Promise<unknown>,
	read: Reader,
): SessionTool {
	/** Its own turn still runs, and the coordinator is the knight it was when the turn began. */
	async function verify(tx: TransactionSQL, grant: CheckGrant) {
		const { actor, stop } = grant;
		if (
			stop.signal.aborted ||
			(await generation(tx, host, actor.team, actor.agent)) !== actor.generation
		)
			throw new TaskLedgerError("denied");
		return actor;
	}
	function book(grant: CheckGrant) {
		return read(async () => {
			if ((await host.identity.tierOf(grant.actor.owner)) !== "owner")
				throw new TaskLedgerError("denied");
			return (tx) => verify(tx, grant);
		}, grant.speaker.id);
	}

	async function submit(grant: CheckGrant, draft: CheckDraft) {
		const { actor, id, lease, taskId } = grant;
		await sql.begin(async (tx) => {
			await verify(tx, grant);
			const [task]: TaskRow[] =
				await tx`SELECT t.* FROM ledger_tasks t WHERE t.team_id=${actor.team}
				AND t.owner_id=${actor.owner} AND t.id=${taskId} AND t.status='open' FOR UPDATE`;
			const check = task && (await lockCheck(tx, id));
			if (!task || !check?.open || check.lease !== lease || !check.live)
				throw new ToolRefusal(gone);
			if (task.version !== grant.seen)
				throw new ToolRefusal(
					`The task changed. Read ${taskId} with action=get, then submit again.`,
				);
			const { assignee, schedules, duplicateCheck, document, reason } = draft;
			if (!check.requestId && schedules)
				throw new ToolRefusal(
					"This is a one-off task. Submit without schedules.",
				);
			const chosen = check.fresh ? task.assignee : null;
			if (
				!reason &&
				((assignee && chosen && assignee !== chosen) ||
					(schedules &&
						check.schedules &&
						!isDeepStrictEqual(schedules, check.schedules)))
			)
				throw new ToolRefusal(
					"The owner chose this knight and these times. Keep them, or say in reason why others fit better.",
				);
			if (check.requestId)
				await recordReview(tx, actor, {
					kind: "review",
					host,
					id: check.requestId,
					version: 1,
					lockedTaskVersion: task.version,
					draft: {
						taskId,
						taskVersion: task.version,
						duplicateCheck,
						document,
						...(assignee && { assignee }),
						...(schedules && { schedules }),
					},
					...(reason && { reason }),
				});
			else {
				const birth = assignee
					? await assignmentGeneration(tx, host, actor.team, assignee)
					: null;
				await tx`UPDATE ledger_task_checks SET state='reviewed', version=version+1, lease=NULL, lease_until=NULL,
					agent=${actor.agent}, task_version=${task.version}, duplicate_check=${duplicateCheck},
					document=${document}, assignee=${assignee ?? null}, assignee_generation=${birth},
					reason=${reason ?? null} WHERE id=${id}`;
			}
			if (!(await lockOwner(tx, actor.owner)) || grant.stop.signal.aborted)
				throw new TaskLedgerError("denied");
		});
		await publish(actor);
		return "The owner has your findings. Nothing else is left to do here.";
	}

	async function invoke(grant: CheckGrant, input: Input) {
		function only(...fields: (keyof Input)[]) {
			if (
				Object.keys(input).some(
					(key) => key !== "action" && !fields.some((field) => field === key),
				)
			)
				throw new ToolRefusal("Use only the fields for this action.");
		}
		switch (input.action) {
			case "search": {
				only("query", "status", "limit", "cursor");
				const { query, limit = 10, cursor } = input;
				const status = (["open", "completed", "archived"] as const).find(
					(one) => one === input.status,
				);
				return JSON.stringify(
					await book(grant).listPage?.({ query, status, limit, cursor }),
				);
			}
			case "get": {
				only("id");
				const task = await book(grant).get(text(input.id ?? ""));
				if (!task) throw new ToolRefusal("No such task.");
				if (task.id === grant.taskId) grant.seen = task.version;
				return JSON.stringify(task);
			}
			case "submit": {
				only("duplicateCheck", "document", "assignee", "schedules", "reason");
				const { assignee, schedules, reason } = input;
				const timings = schedules && standingTimings(schedules);
				if (timings) firstRuns(timings);
				return submit(grant, {
					duplicateCheck: draftText(input.duplicateCheck),
					document: draftText(input.document),
					...(assignee !== undefined && { assignee: text(assignee) }),
					...(timings && { schedules: timings }),
					...(reason?.trim() && { reason: draftText(reason) }),
				});
			}
			default:
				throw new ToolRefusal("Unknown action.");
		}
	}

	/** The registration is no grant: the turn of this very check, and no session that merely has its key. */
	function inScope(grant: CheckGrant | undefined, session: SessionContext) {
		return (
			!!grant &&
			runner.current() === grant &&
			!grant.stop.signal.aborted &&
			session.kind === "agent" &&
			session.homeChannel === grant.channel &&
			session.turnChannel === grant.channel &&
			session.agent?.name === grant.actor.agent &&
			session.agent.session === grant.channel &&
			session.agent.home === grant.channel &&
			!session.agent.task &&
			!session.agent.group
		);
	}
	const contribution: SessionTool = {
		name: `tool:${CHECK_TOOL}`,
		phase: "tools",
		snapshot() {
			const grant = runner.current();
			return {
				revision: grant ? campaignRevision.item : campaignRevision.idle,
				groups: [],
				factory(session) {
					if (!grant || !inScope(grant, session)) return null;
					return (pi) => {
						pi.registerTool({
							name: CHECK_TOOL,
							label: CHECK_TOOL,
							description,
							parameters,
							executionMode: "sequential" as const,
							async execute(callId, input, signal) {
								const turn = toolTurn(session, signal, callId);
								const details = { privateTo: grant.actor.owner };
								try {
									if (
										!inScope(grant, session) ||
										signal?.aborted ||
										turn.provenance !== "handoff" ||
										turn.speaker?.tier !== "owner" ||
										turn.speaker.principalId !== grant.actor.owner
									)
										throw new ToolRefusal(gone);
									return { ...toolText(await invoke(grant, input)), details };
								} catch (error) {
									const why =
										error instanceof ToolRefusal
											? error.message
											: !(error instanceof TaskLedgerError)
												? "The check could not finish this call."
												: error.code === "invalid"
													? "Check the fields, the knight's name and that every time lies ahead."
													: gone;
									return { ...toolError(why), details };
								}
							},
						});
					};
				},
			};
		},
	};
	checkSupport.tools.add(contribution);
	return contribution;
}
