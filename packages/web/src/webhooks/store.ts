import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { SQL, TransactionSQL } from "bun";
import type { Migration, TaskLedger } from "pi-roundtable";
import type { WebhookView } from "./types.ts";

type EntryHooks = NonNullable<TaskLedger["entryHooks"]>;
type EntryTarget = Parameters<EntryHooks["receive"]>[0];
type Resolve = NonNullable<Awaited<ReturnType<EntryHooks["receive"]>>>;
type Recipient = Awaited<ReturnType<Resolve>>;

export interface EntryReader {
	id: string;
	check(tx: TransactionSQL): Promise<void>;
}

export interface EntrySetting {
	bind(
		tx: TransactionSQL,
		previous: EntryTarget | null,
	): Promise<EntryTarget | null>;
	check(): void;
}

export class WebhookGone extends Error {}
export class WebhookSettingsChanged extends Error {}

/** A webhook as the store keeps it; never its token, only the token's SHA-256. */
export interface StoredWebhook {
	id: string;
	agent: string;
	name: string;
	/** `owner`, or the name of the agent that made it. */
	createdBy: string;
	createdAt: Date;
	lastUsedAt: Date | undefined;
	expiresAt: Date | undefined;
	once: boolean;
	target: EntryTarget | null;
}

interface Row {
	id: string;
	agent: string;
	name: string;
	token_hash: string;
	created_by: string;
	created_at: Date;
	last_used_at: Date | null;
	expires_at: Date | null;
	once: boolean;
	task_target: EntryTarget | null;
}

const hashOf = (token: string): string =>
	createHash("sha256").update(token).digest("hex");

const stored = (row: Row): StoredWebhook => ({
	id: row.id,
	agent: row.agent,
	name: row.name,
	createdBy: row.created_by,
	createdAt: new Date(row.created_at),
	lastUsedAt: row.last_used_at ? new Date(row.last_used_at) : undefined,
	expiresAt: row.expires_at ? new Date(row.expires_at) : undefined,
	once: row.once,
	target: row.task_target,
});

/** What a list shows of a webhook: never the token or its hash. */
export const viewOf = (hook: StoredWebhook): WebhookView => ({
	id: hook.id,
	name: hook.name,
	createdBy: hook.createdBy,
	created: hook.createdAt.toISOString(),
	lastUsed: hook.lastUsedAt?.toISOString() ?? null,
	expiresAt: hook.expiresAt?.toISOString() ?? null,
	once: hook.once,
});

/**
 * The incoming webhooks of the agent rooms, in `web_webhooks`. A webhook is live until it is
 * revoked or its expiry passes; an expired one is marked revoked the next time the store is read.
 */
export class WebhookStore {
	readonly #sql: SQL;

	constructor(sql: SQL) {
		this.#sql = sql;
	}

	static readonly migration: Migration = {
		name: "web-webhooks",
		up: async (sql) => {
			await sql`
				CREATE TABLE IF NOT EXISTS web_webhooks (
					id text PRIMARY KEY,
					agent text NOT NULL,
					name text NOT NULL,
					token_hash text NOT NULL,
					created_by text NOT NULL,
					created_at timestamptz NOT NULL DEFAULT now(),
					last_used_at timestamptz,
					expires_at timestamptz,
					once boolean NOT NULL DEFAULT false,
					revoked_at timestamptz
				)`;
			await sql`CREATE INDEX IF NOT EXISTS web_webhooks_agent ON web_webhooks (agent) WHERE revoked_at IS NULL`;
		},
	};

	static readonly migrations: readonly Migration[] = [
		WebhookStore.migration,
		{
			name: "web-webhooks-entry-target",
			up: async (sql) => {
				await sql`ALTER TABLE web_webhooks ADD COLUMN IF NOT EXISTS task_target jsonb`;
			},
		},
	];

	/** Makes a webhook; the token is returned this once and only its hash is kept. */
	async create(
		hook: {
			agent: string;
			name: string;
			createdBy: string;
			expiresAt?: Date;
			once?: boolean;
		},
		setting?: EntrySetting,
	): Promise<{ hook: StoredWebhook; token: string }> {
		const id = randomBytes(9).toString("base64url");
		const token = randomBytes(32).toString("base64url");
		return this.#sql.begin(async (tx) => {
			const target = setting ? await setting.bind(tx, null) : null;
			const [row]: Row[] = await tx`
				INSERT INTO web_webhooks (id, agent, name, token_hash, created_by, expires_at, once, task_target)
				VALUES (${id}, ${hook.agent}, ${hook.name}, ${hashOf(token)}, ${hook.createdBy},
					${hook.expiresAt ?? null}, ${hook.once === true}, ${target}::jsonb)
				RETURNING *`;
			if (!row) throw new Error("the webhook was not stored");
			setting?.check();
			return { hook: stored(row), token };
		});
	}

	/** Keep the room and credential. Lock the same row as an in-flight receipt. */
	async configure(
		agent: string,
		id: string,
		setting: EntrySetting,
	): Promise<void> {
		await this.#sql.begin(async (tx) => {
			const [live]: Pick<Row, "task_target">[] =
				await tx`SELECT task_target FROM web_webhooks WHERE agent=${agent} AND id=${id}
				AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at>clock_timestamp()) FOR UPDATE`;
			if (!live) throw new WebhookGone();
			const target = await setting.bind(tx, live.task_target);
			const [saved] =
				await tx`UPDATE web_webhooks SET task_target=${target}::jsonb
				WHERE id=${id} AND agent=${agent} AND revoked_at IS NULL
				AND (expires_at IS NULL OR expires_at>clock_timestamp()) RETURNING 1`;
			if (!saved) throw new WebhookGone();
			setting.check();
		});
	}

	/** The agent's live webhooks, the oldest first. */
	async list(agent: string): Promise<StoredWebhook[]> {
		await this.sweep();
		const rows: Row[] = await this.#sql`
			SELECT * FROM web_webhooks WHERE agent = ${agent} AND revoked_at IS NULL
			ORDER BY created_at, id`;
		return rows.map(stored);
	}

	/** Every agent's live webhooks, by agent and then the oldest first. */
	async listAll(): Promise<StoredWebhook[]> {
		await this.sweep();
		const rows: Row[] = await this.#sql`
			SELECT * FROM web_webhooks WHERE revoked_at IS NULL
			ORDER BY agent, created_at, id`;
		return rows.map(stored);
	}

	/** Revokes one of the agent's webhooks; false when it has no live one of that id. */
	async revoke(agent: string, id: string): Promise<boolean> {
		const rows: Row[] = await this.#sql`
			UPDATE web_webhooks SET revoked_at = now()
			WHERE id = ${id} AND agent = ${agent} AND revoked_at IS NULL
			RETURNING *`;
		return rows.length > 0;
	}

	/** The live webhook whose id and token these are; undefined for any other, alike. */
	async verify(id: string, token: string): Promise<StoredWebhook | undefined> {
		const [row]: Row[] = await this.#sql`
			SELECT * FROM web_webhooks
			WHERE id = ${id} AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > now())`;
		const given = Buffer.from(hashOf(token), "hex");
		// A missing row is compared against a hash of its own, so both answers take the same work.
		const kept = Buffer.from(row?.token_hash ?? hashOf(`${token}.`), "hex");
		return timingSafeEqual(given, kept) && row ? stored(row) : undefined;
	}

	/** The tier lookup can need a separate connection. Do it before locking
	 * the URL, then check the exact binding and all durable facts under lock.
	 * Retry a changed setting once, never a write or a failed transaction. */
	async #withTarget<T>(
		hook: StoredWebhook,
		entry: EntryHooks | undefined,
		token: string | undefined,
		use: (
			tx: TransactionSQL,
			recipient: Recipient,
			live: StoredWebhook,
		) => Promise<T>,
	): Promise<T> {
		for (let attempt = 0; attempt < 2; attempt++) {
			const resolve = hook.target
				? await entry?.receive(hook.target, hook.agent)
				: undefined;
			const result = await this.#sql.begin(async (tx) => {
				const [row]: (Row & { bound: boolean })[] = await tx`
					SELECT *, task_target IS NOT NULL AS bound
					FROM web_webhooks WHERE id=${hook.id} AND agent=${hook.agent}
					${token === undefined ? tx`` : tx`AND token_hash=${hashOf(token)}`}
					AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at>clock_timestamp()) FOR UPDATE`;
				if (!row) throw new WebhookGone();
				const live = stored(row);
				if (!isDeepStrictEqual(live.target, hook.target))
					return { retry: true as const, live };
				const recipient = await resolve?.(tx);
				if (row.bound && !recipient)
					await tx`UPDATE web_webhooks SET task_target=NULL WHERE id=${live.id}`;
				return { retry: false as const, value: await use(tx, recipient, live) };
			});
			if (!result.retry) return result.value;
			hook = result.live;
		}
		throw new WebhookSettingsChanged();
	}

	/** A live target is private to the owners. The tools never request this projection. */
	async recipient(
		hook: StoredWebhook,
		entry: EntryHooks | undefined,
		viewer?: EntryReader,
	) {
		if (hook.target === null) return;
		try {
			return await this.#withTarget(
				hook,
				entry,
				undefined,
				async (tx, recipient, live) => {
					if (!recipient || !viewer) return;
					await viewer.check(tx);
					return {
						displayName: recipient.displayName,
						isMe: live.target?.owner === viewer.id,
					};
				},
			);
		} catch (error) {
			if (!(error instanceof WebhookGone)) throw error;
		}
	}

	/** A role or service can disappear for an entire boot without a single post. */
	async reconcile(entry: EntryHooks | undefined) {
		const rows: Row[] = await this.#sql`SELECT * FROM web_webhooks
			WHERE revoked_at IS NULL AND task_target IS NOT NULL AND (expires_at IS NULL OR expires_at>now())`;
		for (const row of rows) await this.recipient(stored(row), entry);
	}

	/** Do not take a once URL or leave a task if the room write fails. */
	async accept<T>(
		hook: StoredWebhook,
		token: string,
		entry: EntryHooks | undefined,
		record: (tx: TransactionSQL, recipient: Recipient) => Promise<T>,
	): Promise<T> {
		return this.#withTarget(hook, entry, token, async (tx, recipient) => {
			const result = await record(tx, recipient);
			const [taken] =
				await tx`UPDATE web_webhooks SET last_used_at=clock_timestamp(),
				revoked_at=CASE WHEN once THEN clock_timestamp() END WHERE id=${hook.id}
				AND (expires_at IS NULL OR expires_at>clock_timestamp()) RETURNING 1`;
			if (!taken) throw new WebhookGone();
			return result;
		});
	}

	/** Marks the webhooks whose expiry passed as revoked; how many. */
	async sweep(): Promise<number> {
		const rows: Row[] = await this.#sql`
			UPDATE web_webhooks SET revoked_at = expires_at
			WHERE revoked_at IS NULL AND expires_at IS NOT NULL AND expires_at <= now()
			RETURNING *`;
		return rows.length;
	}
}
