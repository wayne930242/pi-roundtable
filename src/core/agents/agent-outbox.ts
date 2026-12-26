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

	/** Keeps the entry, returning its id. */
	async keep(entry: OutboxEntry): Promise<number> {
		// Siblings still waiting when this dispatch finishes must not regain its budget on restart.
		const rows: { id: string | number }[] = await this.#sql`
			WITH siblings AS (
				UPDATE agent_outbox SET payload = payload || jsonb_build_object(
					'helperMessages', GREATEST((payload->>'helperMessages')::int, ${entry.helperMessages ?? 0}::int),
					'messages', GREATEST((payload->>'messages')::int, ${entry.messages}::int))
				WHERE guild_id = ${this.#team} AND payload->>'chainId' = ${entry.chainId ?? null}::text
			)
			INSERT INTO agent_outbox (guild_id, channel, payload)
			VALUES (${this.#team}, ${entry.channel}, ${JSON.stringify(entry)}::text::jsonb)
			RETURNING id`;
		return Number(rows[0]?.id);
	}

	/** Count only start timeouts, never successful reattachments to a long-running job. */
	async timedOut(id: number): Promise<number | undefined> {
		const rows: { timeouts: number }[] = await this.#sql`
			UPDATE agent_outbox SET payload = jsonb_set(payload, '{timeouts}',
				to_jsonb(COALESCE((payload->>'timeouts')::int, 0) + 1))
			WHERE guild_id = ${this.#team} AND id = ${id}
			RETURNING (payload->>'timeouts')::int AS timeouts`;
		return rows[0]?.timeouts;
	}

	/** Every kept entry, oldest first. */
	async pending(jobsOnly = false): Promise<StoredOutboxEntry[]> {
		const rows: OutboxRow[] = await this.#sql`
			SELECT id, payload FROM agent_outbox WHERE guild_id = ${this.#team}
			AND (NOT ${jobsOnly}::boolean OR payload->>'kind' = 'job') ORDER BY id`;
		return rows.map((row) => ({
			...(typeof row.payload === "string"
				? (JSON.parse(row.payload) as OutboxEntry)
				: row.payload),
			id: Number(row.id),
		}));
	}

	/** Takes the entry out; false when another host or an earlier call already did. */
	async claim(id: number): Promise<boolean> {
		const rows: { id: string | number }[] = await this.#sql`
			DELETE FROM agent_outbox WHERE guild_id = ${this.#team} AND id = ${id} RETURNING id`;
		return rows.length > 0;
	}
}
