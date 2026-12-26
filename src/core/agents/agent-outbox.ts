import type { SQL } from "bun";
import type { Migration } from "../db/migrations.ts";
import type { ChannelKey } from "../domain/conversation.ts";
import type { TurnCause } from "../domain/turn.ts";
import type { Speaker } from "../identity/speakers.ts";

/**
 * An agent message the host stopped before it could deliver. `message` is the request to the
 * target; `reply` is the follow-up turn that carries the target's answer back to the sender. Each
 * is kept with the chain it belonged to, so the replayed turn counts against the same limit.
 */
interface OutboxFields {
	/** The agent that asked. */
	sender: string;
	/** The agent whose turn the entry starts. */
	target: string;
	/** The target's conversation: where the entry runs and posts. */
	channel: ChannelKey;
	/** What the turn is given: the request, or the sender's follow-up text. */
	text: string;
	/** For a `message`, the sender's conversation, where the answer returns. */
	origin?: ChannelKey;
	speaker: Speaker;
	/** A handoff remains one after a restart. Older entries have no provenance. */
	provenance?: "handoff";
	helperHandoff?: true;
	/** What started the chain when no person did. Older entries have none. */
	cause?: TurnCause;
	/** The messages the chain had sent when the entry was stored. */
	messages: number;
	helperMessages?: number;
	chainId?: string;
}

export interface JobEntry extends OutboxFields {
	kind: "job";
	/** Unlike the outbox row number, the plugin's UUID is known before insertion. */
	jobId: string;
	via: "room";
	knightDisplayName: string;
	on?: string;
	timeouts?: number;
}

export type OutboxEntry =
	| (OutboxFields & { kind: "message" | "reply" })
	| JobEntry;

/** A stored entry and its id, which orders the replay and makes it happen once. */
export type StoredOutboxEntry = OutboxEntry & { id: number };

interface OutboxRow {
	id: string | number;
	payload: OutboxEntry | string;
}

/** The table of undelivered agent messages, created after the guild scoping so it carries its guild from the start. */
export const outboxMigration = (): Migration => ({
	name: "agent-outbox",
	up: async (sql) => {
		await sql`
			CREATE TABLE IF NOT EXISTS agent_outbox (
				id bigserial PRIMARY KEY,
				guild_id text NOT NULL,
				channel text NOT NULL,
				payload jsonb NOT NULL,
				created_at timestamptz NOT NULL DEFAULT now()
			)`;
		await sql`CREATE INDEX IF NOT EXISTS agent_outbox_guild ON agent_outbox (guild_id, id)`;
	},
});

/**
 * Agent messages and follow-ups the host refused while it stopped, kept for the next start.
 * A row is removed by whoever claims it, so two hosts replaying the same table deliver each once.
 */
export class AgentOutbox {
	readonly #sql: SQL;
	readonly #team: string;

	constructor(sql: SQL, teamId: string) {
		this.#sql = sql;
		this.#team = teamId;
	}

	#scope() {
		return this.#sql`guild_id = ${this.#team}`;
	}

	/** Keeps the entry, returning its id. */
	async keep(entry: OutboxEntry, holder?: string): Promise<number> {
		// Siblings still waiting when this dispatch finishes must not regain its budget on restart.
		const rows: { id: string | number }[] = await this.#sql`
			WITH siblings AS (
				UPDATE agent_outbox SET payload = payload || jsonb_build_object(
					'helperMessages', GREATEST((payload->>'helperMessages')::int, ${entry.helperMessages ?? 0}::int),
					'messages', GREATEST((payload->>'messages')::int, ${entry.messages}::int))
				WHERE ${this.#scope()} AND payload->>'chainId' = ${entry.chainId ?? null}::text
			)
			INSERT INTO agent_outbox (guild_id, channel, payload)
			VALUES (${this.#team}, ${entry.channel}, ${JSON.stringify(entry)}::text::jsonb ||
				CASE WHEN ${holder ?? null}::text IS NULL THEN '{}'::jsonb ELSE
				jsonb_build_object('holder',${holder ?? null}::text,'leaseUntil',now()+interval '2 minutes') END)
			RETURNING id`;
		return Number(rows[0]?.id);
	}

	/** Compare and set on the row, not on the possibly stale snapshot read by pending. */
	async takeJob(id: number, holder: string): Promise<boolean> {
		const rows = await this
			.#sql`UPDATE agent_outbox SET payload=payload || jsonb_build_object(
			'holder',${holder}::text,'leaseUntil',now()+interval '2 minutes')
			WHERE ${this.#scope()} AND id=${id} AND payload->>'kind'='job'
			AND (payload->>'leaseUntil' IS NULL OR (payload->>'leaseUntil')::timestamptz<=now()) RETURNING id`;
		return rows.length > 0;
	}

	/** Remember only cards the surface accepted, so even a different host can close one. */
	async sent(
		id: number,
		holder: string,
		card: { displayName: string; private?: boolean },
	) {
		await this
			.#sql`UPDATE agent_outbox SET payload=payload || jsonb_build_object(
			'cardName',${card.displayName}::text,'cardPrivate',${card.private === true}::boolean)
			WHERE ${this.#scope()} AND id=${id} AND payload->>'holder'=${holder}`;
	}

	/** Only the holder that removes the row may finish a job. Read the card at that same instant. */
	async finishJob(id: number, holder: string) {
		const rows: { name: string | null; private: boolean | null }[] = await this
			.#sql`
			DELETE FROM agent_outbox WHERE ${this.#scope()} AND id=${id} AND payload->>'holder'=${holder}
			RETURNING payload->>'cardName' AS name,(payload->>'cardPrivate')::boolean AS private`;
		return rows[0];
	}

	/** Also renew reports waiting for the knight's queue. A displaced holder never wins one back. */
	async renewJobs(holder: string, jobs: string[]) {
		if (!jobs.length) return false;
		const rows = await this
			.#sql`UPDATE agent_outbox SET payload=jsonb_set(payload,'{leaseUntil}',to_jsonb(now()+interval '2 minutes'))
			WHERE ${this.#scope()} AND payload->>'holder'=${holder}
			AND payload->>'jobId' IN (SELECT jsonb_array_elements_text(${JSON.stringify(jobs)}::text::jsonb)) RETURNING id`;
		return rows.length > 0;
	}

	/** A clean shutdown lets another host resume immediately, without waiting for expiry. */
	async releaseJobs(holder: string) {
		await this
			.#sql`UPDATE agent_outbox SET payload=payload-'holder'-'leaseUntil'
			WHERE ${this.#scope()} AND payload->>'holder'=${holder}`;
	}

	/** Count only start timeouts, never successful reattachments to a long-running job. */
	async timedOut(id: number, holder: string): Promise<number | undefined> {
		const rows: { timeouts: number }[] = await this.#sql`
			UPDATE agent_outbox SET payload = jsonb_set(payload, '{timeouts}',
				to_jsonb(COALESCE((payload->>'timeouts')::int, 0) + 1))
			WHERE ${this.#scope()} AND id = ${id} AND payload->>'holder'=${holder}
			RETURNING (payload->>'timeouts')::int AS timeouts`;
		return rows[0]?.timeouts;
	}

	/** Every kept entry, oldest first. */
	async pending(
		jobsOnly = false,
		availableOnly = false,
	): Promise<StoredOutboxEntry[]> {
		const rows: OutboxRow[] = await this.#sql`
			SELECT id, payload-'holder'-'leaseUntil' AS payload FROM agent_outbox WHERE ${this.#scope()}
			AND (NOT ${jobsOnly}::boolean OR payload->>'kind' = 'job')
			AND (NOT ${availableOnly}::boolean OR payload->>'leaseUntil' IS NULL OR (payload->>'leaseUntil')::timestamptz<=now()) ORDER BY id`;
		return rows.map((row) => ({
			...(typeof row.payload === "string"
				? (JSON.parse(row.payload) as OutboxEntry)
				: row.payload),
			id: Number(row.id),
		}));
	}

	/** Takes the entry out; false when another host or an earlier call already did. */
	async claim(id: number, holder?: string): Promise<boolean> {
		const rows: { id: string | number }[] = await this.#sql`
			DELETE FROM agent_outbox WHERE ${this.#scope()} AND id = ${id}
			AND payload->>'holder' IS NOT DISTINCT FROM ${holder ?? null}::text RETURNING id`;
		return rows.length > 0;
	}
}
