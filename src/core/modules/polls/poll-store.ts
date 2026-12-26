import type { SQL } from "bun";
import type { PollResults } from "../../contract/polls.ts";
import type { Migration } from "../../db/migrations.ts";
import type { ChannelKey } from "../../domain/conversation.ts";
import type { Tier } from "../../identity/speakers.ts";

/**
 * Where a poll stands: `open` takes votes; `ending` is claimed by the process that ends it and
 * reads its results; `ended` has its results stored, its turn not yet run; `reported` is done.
 */
export type PollStatus = "open" | "ending" | "ended" | "reported";

/** Why a poll ended: its deadline, its starter or an owner ended it, or its message was deleted. */
export type PollEndReason = "deadline" | "starter" | "owner" | "gone";

/** What ending a poll found: its count, its message gone, or nothing readable within the hour. */
export type PollFinding =
	| { kind: "results"; results: PollResults }
	| { kind: "gone" }
	| { kind: "unreadable"; error: string };

/** The person who started a poll, as their turn named them, at the tier they held then. */
export interface PollStarter {
	principalId: string;
	id: string;
	name: string;
	tier: Tier;
}

export interface NewPoll {
	helperHandoff?: true;
	channel: ChannelKey;
	starter: PollStarter;
	question: string;
	answers: readonly string[];
	multi: boolean;
	closesAt: Date;
	/** When it was started, by the clock of the process that started it. */
	createdAt: Date;
}

export interface Poll extends NewPoll {
	id: number;
	/** The surface's own id of the posted poll; absent until it is posted. */
	surfacePollId?: string;
	status: PollStatus;
	endReason?: PollEndReason;
	finding?: PollFinding;
	/** How its result turn ended, once reported. */
	outcome?: string;
	/** Raised by every claim of an unfinished poll; a write by an older claim is refused. */
	attempt: number;
	/** When ending began, from which reading its results is retried for a while. */
	endingSince?: Date;
	/** When a process began running its result turn; another leaves it to that one for a while. */
	reportingAt?: Date;
}

/** The polls, as the poll service keeps them. */
export interface PollStore {
	/**
	 * Stores an open poll, unless the channel has `maxOpen` open or ending already: then that count.
	 * A poll never posted and started before `unpostedBefore` is not counted: its process stopped.
	 */
	create(
		poll: NewPoll,
		maxOpen: number,
		unpostedBefore: Date,
	): Promise<{ created: Poll } | { reached: number }>;
	/** Records the surface's id once the poll is posted; false when its row is no longer open and unposted. */
	posted(id: number, surfacePollId: string): Promise<boolean>;
	/** Deletes an open poll that was never posted; one posted meanwhile stays. */
	discard(id: number): Promise<void>;
	get(id: number): Promise<Poll | undefined>;
	/** The channel's posted polls still open, oldest first. */
	openIn(channel: ChannelKey): Promise<Poll[]>;
	/** Every poll not yet reported, oldest first. */
	unfinished(): Promise<Poll[]>;
	/** Takes an open, posted poll to end it; undefined when it is no longer open. */
	claimEnd(
		id: number,
		reason: PollEndReason,
		now: Date,
	): Promise<Poll | undefined>;
	/**
	 * Takes an ending or ended poll again, as seen; undefined when another claim took it meanwhile,
	 * or when it is ended and its result turn was claimed at or after `staleBefore`.
	 */
	resume(poll: Poll, staleBefore: Date): Promise<Poll | undefined>;
	/** Stores what ending found, for the claim that holds it; undefined when it no longer does. */
	finish(poll: Poll, finding: PollFinding): Promise<Poll | undefined>;
	/** Marks the ended poll's result turn as running from `now`; undefined when the claim no longer holds it. */
	claimReport(poll: Poll, now: Date): Promise<Poll | undefined>;
	/** Takes that mark off again, for a turn the stopping host did not run. */
	releaseReport(poll: Poll): Promise<void>;
	/** Records how the result turn ended, for the claim that holds it; false when it no longer does. */
	report(poll: Poll, outcome: string): Promise<boolean>;
	/** Deletes the polls reported before `before`; resolves how many. */
	prune(before: Date): Promise<number>;
}

interface Row {
	id: string | number;
	channel_key: ChannelKey;
	surface_poll_id: string | null;
	helper_handoff: boolean;
	starter_principal_id: string;
	starter_id: string;
	starter_name: string;
	starter_tier: Tier;
	question: string;
	answers: string;
	multi: boolean;
	closes_at: Date;
	status: PollStatus;
	end_reason: PollEndReason | null;
	finding: string | null;
	outcome: string | null;
	attempt: number;
	created_at: Date;
	ending_since: Date | null;
	reporting_at: Date | null;
}

function toPoll(row: Row): Poll {
	return {
		id: Number(row.id),
		channel: row.channel_key,
		...(row.helper_handoff && { helperHandoff: true }),
		starter: {
			principalId: row.starter_principal_id,
			id: row.starter_id,
			name: row.starter_name,
			tier: row.starter_tier,
		},
		question: row.question,
		// pi-lens-ignore: unchecked-throwing-call — this store wrote the JSON; a corrupt row should fail loudly
		answers: JSON.parse(row.answers) as string[],
		multi: row.multi,
		closesAt: row.closes_at,
		status: row.status,
		attempt: Number(row.attempt),
		createdAt: row.created_at,
		...(row.surface_poll_id ? { surfacePollId: row.surface_poll_id } : {}),
		...(row.end_reason ? { endReason: row.end_reason } : {}),
		...(row.finding
			? // pi-lens-ignore: unchecked-throwing-call — this store wrote the JSON; a corrupt row should fail loudly
				{ finding: JSON.parse(row.finding) as PollFinding }
			: {}),
		...(row.outcome ? { outcome: row.outcome } : {}),
		...(row.ending_since ? { endingSince: row.ending_since } : {}),
		...(row.reporting_at ? { reportingAt: row.reporting_at } : {}),
	};
}

/** The polls, in the database: one row each, kept a while after its result turn ran. */
export class PgPollStore implements PollStore {
	readonly #sql: SQL;

	private constructor(sql: SQL) {
		this.#sql = sql;
	}

	/** The polls' table; the host runs it before the store attaches. */
	static readonly migration: Migration = {
		name: "roundtable-polls",
		up: async (sql) => {
			await sql`
				CREATE TABLE IF NOT EXISTS roundtable_polls (
					id bigserial PRIMARY KEY,
					channel_key text NOT NULL,
					surface_poll_id text,
					starter_principal_id text NOT NULL,
					starter_id text NOT NULL,
					starter_name text NOT NULL,
					starter_tier text NOT NULL,
					question text NOT NULL,
					answers text NOT NULL,
					multi boolean NOT NULL,
					closes_at timestamptz NOT NULL,
					status text NOT NULL DEFAULT 'open'
						CHECK (status IN ('open', 'ending', 'ended', 'reported')),
					end_reason text,
					finding text,
					outcome text,
					attempt integer NOT NULL DEFAULT 0,
					created_at timestamptz NOT NULL DEFAULT now(),
					ending_since timestamptz,
					ended_at timestamptz,
					reported_at timestamptz
				)`;
			await sql`CREATE INDEX IF NOT EXISTS roundtable_polls_channel ON roundtable_polls (channel_key, status)`;
			await sql`CREATE INDEX IF NOT EXISTS roundtable_polls_unfinished ON roundtable_polls (status) WHERE status <> 'reported'`;
		},
	};

	static migrations(): Migration[] {
		return [
			PgPollStore.migration,
			{
				// Polls stored before have no running result turn marked: one ended is reported at once.
				name: "roundtable-polls-reporting",
				up: async (sql) => {
					await sql`ALTER TABLE roundtable_polls ADD COLUMN IF NOT EXISTS reporting_at timestamptz`;
				},
			},
			{
				name: "roundtable-polls-helper-handoff",
				up: async (sql) => {
					await sql`ALTER TABLE roundtable_polls ADD COLUMN IF NOT EXISTS helper_handoff boolean NOT NULL DEFAULT false`;
				},
			},
		];
	}

	/** The store over the host's migrated pool. */
	static attach(sql: SQL): PgPollStore {
		return new PgPollStore(sql);
	}

	/** Counts and inserts under a lock on the channel, so polls started at once stay within the limit. */
	async create(
		poll: NewPoll,
		maxOpen: number,
		unpostedBefore: Date,
	): Promise<{ created: Poll } | { reached: number }> {
		return this.#sql.begin(async (tx) => {
			await tx`SELECT pg_advisory_xact_lock(hashtextextended(${`roundtable-polls/channel:${poll.channel}`}, 0))`;
			const [count]: { count: string | number }[] = await tx`
				SELECT count(*) AS count FROM roundtable_polls
				WHERE channel_key = ${poll.channel} AND status IN ('open', 'ending')
					AND NOT (surface_poll_id IS NULL AND created_at < ${unpostedBefore})`;
			const open = Number(count?.count ?? 0);
			if (open >= maxOpen) return { reached: open };
			const { starter } = poll;
			const rows: Row[] = await tx`
				INSERT INTO roundtable_polls (channel_key, starter_principal_id, starter_id, starter_name,
					starter_tier, question, answers, multi, closes_at, created_at, helper_handoff)
				VALUES (${poll.channel}, ${starter.principalId}, ${starter.id}, ${starter.name},
					${starter.tier}, ${poll.question}, ${JSON.stringify(poll.answers)}, ${poll.multi},
					${poll.closesAt}, ${poll.createdAt}, ${!!poll.helperHandoff})
				RETURNING *`;
			const [row] = rows;
			if (!row) throw new Error("the poll insert returned no row");
			return { created: toPoll(row) };
		});
	}

	async posted(id: number, surfacePollId: string): Promise<boolean> {
		const rows: unknown[] = await this.#sql`
			UPDATE roundtable_polls SET surface_poll_id = ${surfacePollId}
			WHERE id = ${id} AND status = 'open' AND surface_poll_id IS NULL
			RETURNING id`;
		return rows.length > 0;
	}

	async discard(id: number): Promise<void> {
		await this.#sql`
			DELETE FROM roundtable_polls
			WHERE id = ${id} AND status = 'open' AND surface_poll_id IS NULL`;
	}

	async get(id: number): Promise<Poll | undefined> {
		const rows: Row[] = await this
			.#sql`SELECT * FROM roundtable_polls WHERE id = ${id}`;
		return rows[0] ? toPoll(rows[0]) : undefined;
	}

	async openIn(channel: ChannelKey): Promise<Poll[]> {
		const rows: Row[] = await this.#sql`
			SELECT * FROM roundtable_polls
			WHERE channel_key = ${channel} AND status = 'open' AND surface_poll_id IS NOT NULL
			ORDER BY id`;
		return rows.map(toPoll);
	}

	async unfinished(): Promise<Poll[]> {
		const rows: Row[] = await this.#sql`
			SELECT * FROM roundtable_polls WHERE status <> 'reported' ORDER BY id`;
		return rows.map(toPoll);
	}

	async claimEnd(
		id: number,
		reason: PollEndReason,
		now: Date,
	): Promise<Poll | undefined> {
		const rows: Row[] = await this.#sql`
			UPDATE roundtable_polls
			SET status = 'ending', end_reason = ${reason}, ending_since = ${now}, attempt = attempt + 1
			WHERE id = ${id} AND status = 'open' AND surface_poll_id IS NOT NULL
			RETURNING *`;
		return rows[0] ? toPoll(rows[0]) : undefined;
	}

	async resume(poll: Poll, staleBefore: Date): Promise<Poll | undefined> {
		const rows: Row[] = await this.#sql`
			UPDATE roundtable_polls SET attempt = attempt + 1, reporting_at = NULL
			WHERE id = ${poll.id} AND attempt = ${poll.attempt}
				AND (status = 'ending' OR (status = 'ended'
					AND (reporting_at IS NULL OR reporting_at < ${staleBefore})))
			RETURNING *`;
		return rows[0] ? toPoll(rows[0]) : undefined;
	}

	async claimReport(poll: Poll, now: Date): Promise<Poll | undefined> {
		const rows: Row[] = await this.#sql`
			UPDATE roundtable_polls SET reporting_at = ${now}
			WHERE id = ${poll.id} AND status = 'ended' AND attempt = ${poll.attempt}
			RETURNING *`;
		return rows[0] ? toPoll(rows[0]) : undefined;
	}

	async releaseReport(poll: Poll): Promise<void> {
		await this.#sql`
			UPDATE roundtable_polls SET reporting_at = NULL
			WHERE id = ${poll.id} AND status = 'ended' AND attempt = ${poll.attempt}`;
	}

	async finish(poll: Poll, finding: PollFinding): Promise<Poll | undefined> {
		const rows: Row[] = await this.#sql`
			UPDATE roundtable_polls
			SET status = 'ended', finding = ${JSON.stringify(finding)}, ended_at = now(),
				end_reason = CASE WHEN ${finding.kind} = 'gone' THEN 'gone' ELSE end_reason END
			WHERE id = ${poll.id} AND status = 'ending' AND attempt = ${poll.attempt}
			RETURNING *`;
		return rows[0] ? toPoll(rows[0]) : undefined;
	}

	async report(poll: Poll, outcome: string): Promise<boolean> {
		const rows: unknown[] = await this.#sql`
			UPDATE roundtable_polls
			SET status = 'reported', outcome = ${outcome}, reported_at = now()
			WHERE id = ${poll.id} AND status = 'ended' AND attempt = ${poll.attempt}
			RETURNING id`;
		return rows.length > 0;
	}

	async prune(before: Date): Promise<number> {
		const rows: unknown[] = await this.#sql`
			DELETE FROM roundtable_polls WHERE status = 'reported' AND reported_at < ${before}
			RETURNING id`;
		return rows.length;
	}
}
