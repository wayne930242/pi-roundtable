import type { SQL } from "bun";
import type { Speaker } from "../../identity/speakers.ts";
import type { Logger } from "../../kernel/log.ts";
import type { Service } from "../../plugin-api/plugin.ts";
import type { Book, LedgerHost } from "./access.ts";
import { type Delivery, prepareDelivery } from "./inbox-delivery.ts";
import { incomingHook, type Target } from "./inbox-hooks.ts";
import { TaskLedgerError, type TaskLedgerView } from "./ledger.ts";
import { mainTurn } from "./main-turn.ts";

/** One wake per dirty task. Rows, not wakeups, are the source of truth: a
 * different host can have accepted the post or finished the previous run. */
export function taskInbox(
	sql: SQL,
	host: LedgerHost,
	publish: (book: Book) => Promise<unknown>,
	recover: () => Promise<void>,
	manager: (speaker: Speaker, delivery: Delivery) => TaskLedgerView,
) {
	const active = new Map<string, Promise<void>>();
	const dirty = new Set<string>();
	let logger: Logger | undefined;
	let timer: ReturnType<typeof setInterval> | undefined;
	let pending: Promise<void> | undefined;
	const stopping = () => !timer;
	const teamId = () => host.server.team.teamId ?? host.server.team.guildId;
	const warn = () =>
		logger?.warn(
			"Task inbox dispatch not completed; unread posts remain queued.",
		);

	async function deliver(target: Target) {
		const open = host.server.team.taskConversation;
		if (!open?.withSubmission || target.team !== teamId()) return;
		const speaker = await host.identity.speakerFor(target.owner);
		if (
			speaker.tier !== "owner" ||
			speaker.principalId !== target.owner ||
			stopping()
		)
			return;
		const batch = await sql.begin((tx) => prepareDelivery(tx, host, target));
		if (!batch || stopping()) return;
		const { taskId, conversationId, version } = batch;
		const book = manager(speaker, batch);
		const requestId = crypto.randomUUID();
		const recheck = async () => {
			if (stopping()) throw new TaskLedgerError("denied");
		};
		await open.withSubmission(
			speaker,
			book,
			{
				taskId,
				conversationId,
				version,
				requestId,
				resume: false,
				requireUnclosed: true,
				recheck,
				veto: stopping,
			},
			async () => {
				const conversation = await open(speaker, book, conversationId);
				await conversation.handoff(batch.message, recheck, stopping, requestId);
			},
		);
		return true;
	}

	function wake(target: Target) {
		if (stopping()) return;
		const key = JSON.stringify([target.team, target.owner, target.taskId]);
		dirty.add(key);
		if (active.has(key)) return;
		async function drain() {
			while (!stopping() && dirty.delete(key)) {
				if (await deliver(target)) dirty.add(key);
			}
		}
		active.set(
			key,
			drain()
				.catch(warn)
				.finally(() => {
					active.delete(key);
					if (dirty.has(key)) wake(target);
				}),
		);
	}
	function scan() {
		const team = teamId();
		if (!team || stopping()) return;
		pending ??= (async () => {
			const tasks: Target[] =
				await sql`SELECT DISTINCT h.team_id AS team,h.owner_id AS owner,h.task_id AS "taskId"
				FROM ledger_task_inbox i JOIN ledger_task_webhooks h ON h.id=i.hook_id
				JOIN ledger_tasks t ON t.team_id=h.team_id AND t.owner_id=h.owner_id AND t.id=h.task_id
				WHERE i.dispatched IS NULL AND i.stopped_by IS NULL AND h.team_id=${team} AND t.assignee IS NOT NULL AND t.status='open'`;
			// A peer may have died while its main was working, after this host booted.
			if (tasks.length) await recover();
			for (const task of tasks) wake(task);
		})()
			.catch(warn)
			.finally(() => {
				pending = undefined;
			});
	}
	function stop() {
		clearInterval(timer);
		timer = undefined;
		dirty.clear();
	}
	function service(log: Logger): Service {
		return {
			name: "task-inbox",
			start() {
				logger = log;
				timer = setInterval(scan, 3000);
				scan();
			},
			beginDrain: stop,
			async stop() {
				stop();
				await pending;
				await Promise.all(active.values());
			},
		};
	}
	return {
		incoming: incomingHook(sql, host, wake, publish),
		service,
		main: mainTurn(sql, wake),
		scan,
	};
}
