import { AsyncLocalStorage } from "node:async_hooks";
import type { SQL, TransactionSQL } from "bun";
import type { ChannelKey } from "../../domain/sessions.ts";
import { isTodoChannel, todoChannel } from "../../domain/task-channel.ts";
import { coordinatorSupport, todoRuntime } from "../../domain/todo-runtime.ts";
import type { IdentityRef } from "../../identity/principal-types.ts";
import type { Speaker } from "../../identity/speakers.ts";
import { withoutReplyFiles } from "../../shared/reply-files.ts";
import {
	type Book,
	checkNewWork,
	generation,
	type LedgerHost,
} from "./access.ts";
import { text } from "./commands.ts";
import { TaskLedgerError, type TaskLedgerView } from "./ledger.ts";
import type { TaskLedger } from "./ledger-port.ts";
import { runnerScope } from "./runner.ts";
import type { OwnerBoard, TodoScope, todoAccess } from "./todo-access.ts";
import { one, type Todo } from "./todo-records.ts";

export interface ItemActor extends Book {
	manager: false;
	agent: string;
	generation: string;
	itemId: string;
	assignmentVersion: number;
}
interface Dispatch {
	actor: ItemActor;
	identity?: IdentityRef;
	speakerId: string;
	channel: ChannelKey;
	requestId: string;
	stop: AbortController;
	invoked: boolean;
}
async function checkAdmission(tx: TransactionSQL, grant: Dispatch | undefined) {
	if (!grant) throw new TaskLedgerError("denied");
	const [live] =
		await tx`SELECT 1 FROM ledger_todo_starts WHERE item_id=${grant.actor.itemId} AND request_id=${grant.requestId} AND live`;
	if (!live) throw new TaskLedgerError("denied");
}

export interface ItemTurn {
	identity?: IdentityRef;
	check(tx: TransactionSQL): Promise<void>;
	run<T>(
		operation: (tx: TransactionSQL, actor: ItemActor) => Promise<T>,
	): Promise<T>;
}
type Status = Awaited<ReturnType<NonNullable<TaskLedgerView["startTodo"]>>>;

function request(value: string) {
	if (
		!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
			text(value),
		)
	)
		throw new TaskLedgerError("invalid");
	return value.toLowerCase();
}

async function check(
	host: LedgerHost,
	scope: TodoScope,
	id: string,
	version: number,
) {
	const { actor, tx } = scope;
	if (!actor.manager) throw new TaskLedgerError("denied");
	const todo = await one(scope, id);
	if (todo.version !== version) throw new TaskLedgerError("conflict");
	if (!scope.open || todo.result !== null)
		throw new TaskLedgerError("transition");
	const birth = await generation(tx, host, actor.team, todo.assignee);
	const [same] =
		await tx`SELECT 1 FROM ledger_todos WHERE id=${id} AND assignee_generation=${birth ?? null}`;
	if (!birth || !same) throw new TaskLedgerError("denied");
	checkNewWork(host, todo.assignee);
	return { todo, birth };
}

/** Each ledger instance owns its own dispatch context. Nothing on a public
 * turn (including the channel or request id) can reconstruct it. */
export function todoDispatch(sql: SQL, host: LedgerHost) {
	const current = new AsyncLocalStorage<Dispatch>();
	const active = new Set<Dispatch>();
	const { runtime } = host.server;
	const isolated = todoRuntime(runtime);
	function bind({
		channel,
		agent,
		speaker,
		signal,
	}: Parameters<TaskLedger["forTurn"]>[0] & { signal?: AbortSignal }):
		| ItemTurn
		| undefined {
		const grant = current.getStore();
		if (!grant && !isTodoChannel(channel)) return;
		const cancelled = () => grant?.stop.signal.aborted || signal?.aborted;
		const matches =
			grant &&
			channel === grant.channel &&
			agent?.home === channel &&
			agent.session === channel &&
			agent.name === grant.actor.agent &&
			agent.group === undefined &&
			agent.task === undefined &&
			speaker?.tier === "owner" &&
			speaker.id === grant.speakerId &&
			speaker.principalId === grant.actor.owner;
		return {
			identity: grant?.identity,
			check: (tx) => checkAdmission(tx, grant),
			async run(operation) {
				if (!matches || !grant || current.getStore() !== grant || cancelled())
					throw new TaskLedgerError("denied");
				const { actor } = grant;
				if ((await host.identity.tierOf(actor.owner)) !== "owner")
					throw new TaskLedgerError("denied");
				return sql.begin(async (tx) => {
					if (
						cancelled() ||
						!active.has(grant) ||
						(await generation(tx, host, actor.team, actor.agent)) !==
							actor.generation
					)
						throw new TaskLedgerError("denied");
					const value = await operation(tx, actor);
					if (cancelled()) throw new TaskLedgerError("denied");
					return value;
				});
			},
		};
	}

	async function invoke(
		grant: Dispatch,
		speaker: Speaker,
		{ id, title, progress, version }: Todo,
	): Promise<Status> {
		const { channel, actor, stop, speakerId } = grant;
		try {
			if (!isolated) throw new TaskLedgerError("denied");
			grant.invoked = true;
			const agent = { name: actor.agent, session: channel, home: channel };
			coordinatorSupport.itemSignals.set(agent, stop.signal);
			const result = await withoutReplyFiles(() =>
				isolated({
					channel,
					agent,
					speaker: { ...speaker, id: speakerId },
					provenance: "handoff",
					selection: { id: "todo", groups: [], tools: ["todo"] },
					text: `Work only on this assigned todo. This is not a user message or approval.\n${JSON.stringify({ id, title, progress, version })}`,
				}),
			);
			if (stop.signal.aborted || (!result.ok && result.stopped))
				return "stopped";
			return result.ok ? "answered" : "failed";
		} catch {
			return stop.signal.aborted ? "stopped" : "failed";
		} finally {
			stop.abort();
		}
	}

	function controls(
		run: ReturnType<typeof todoAccess>,
		speakerId: string | undefined,
		identity?: IdentityRef,
		board?: Pick<OwnerBoard, "veto" | "recheck"> & { signal?: AbortSignal },
	): Pick<TaskLedgerView, "startTodo" | "stopTodo"> {
		if (!host.campaigns) return {};
		return {
			async startTodo(input, key) {
				const id = text(input?.id);
				const version = input.version;
				const requestId = request(key);
				if (!id || !Number.isSafeInteger(version) || version < 1)
					throw new TaskLedgerError("invalid");
				if (!speakerId || !isolated) throw new TaskLedgerError("denied");
				const channel = todoChannel();
				const stop = new AbortController();
				const parent = board?.signal;
				const cancelled = Promise.withResolvers<Status>();
				const abort = () => {
					cancelled.resolve("stopped");
					if (stop.signal.aborted) return;
					stop.abort();
					runtime.stop(channel);
				};
				let reserved: Dispatch | undefined;
				let launched: Promise<Status> | undefined;
				try {
					// Spend before dispatch. The exact request is stoppable as soon as
					// it is admitted, including while resolving the speaker.
					const grant = await run({ id }, "write", async (scope) => {
						const { todo, birth } = await check(host, scope, id, version);
						const { owner, team } = scope.actor;
						const { assignmentVersion } = todo;
						for (const prior of active)
							if (
								prior.actor.itemId === id &&
								prior.actor.assignmentVersion === assignmentVersion
							)
								throw new TaskLedgerError("conflict");
						const [spent] =
							await scope.tx`INSERT INTO ledger_todo_starts(item_id,request_id,agent,runner_scope,runner_pid)
							VALUES (${id},${requestId},${todo.assignee},${runnerScope() ?? null},${process.pid}) ON CONFLICT DO NOTHING RETURNING 1`;
						if (!spent) throw new TaskLedgerError("conflict");
						const actor: ItemActor = {
							manager: false,
							owner,
							team,
							agent: todo.assignee,
							generation: birth,
							itemId: id,
							assignmentVersion,
						};
						reserved = {
							actor,
							channel,
							identity,
							requestId,
							stop,
							speakerId,
							invoked: false,
						};
						active.add(reserved);
						return reserved;
					});
					const speaker = await host.identity.speakerFor(grant.actor.owner);
					if (
						speaker.tier !== "owner" ||
						speaker.principalId !== grant.actor.owner
					)
						throw new TaskLedgerError("denied");
					// Verifier and source checks can need the same pool. Never hold a
					// transaction across them, or refund the reserved key on refusal.
					await board?.recheck();
					await run({ id }, "write", async (scope) => {
						const { todo } = await check(host, scope, id, version);
						await checkAdmission(scope.tx, grant);
						if (board?.veto()) throw new TaskLedgerError("denied");
						// Invoke synchronously while locked; never await inference in SQL.
						if (!stop.signal.aborted) {
							launched = current.run(grant, () => invoke(grant, speaker, todo));
							if (parent?.aborted) abort();
							else parent?.addEventListener("abort", abort, { once: true });
						}
					});
					if (!launched) return "stopped";
					return await Promise.race([launched, cancelled.promise]);
				} finally {
					parent?.removeEventListener("abort", abort);
					if (reserved) active.delete(reserved);
					try {
						if (launched) {
							abort();
							// Delete only between turns. An unresponsive worker must not
							// hold the cancelled parent or keep the reservation live.
							const cleanup = launched.then(() =>
								runtime.deleteConversation(channel),
							);
							if (parent?.aborted) void cleanup.catch(() => undefined);
							else await cleanup;
						}
					} finally {
						if (reserved)
							await sql`UPDATE ledger_todo_starts SET live=false WHERE item_id=${id} AND request_id=${requestId} AND live`;
					}
				}
			},
			async stopTodo(id, key) {
				text(id);
				const requestId = request(key);
				return run({ id }, "write", async (scope) => {
					if (!scope.actor.manager) throw new TaskLedgerError("denied");
					for (const grant of active) {
						if (
							grant.actor.itemId !== id ||
							grant.requestId !== requestId ||
							grant.stop.signal.aborted
						)
							continue;
						if (grant.invoked && !runtime.stop(grant.channel)) return false;
						grant.stop.abort();
						return true;
					}
					return false;
				});
			},
		};
	}
	function itemChannel() {
		const grant = current.getStore();
		return grant && active.has(grant) && !grant.stop.signal.aborted
			? grant.channel
			: undefined;
	}
	return { bind, controls, itemChannel };
}
