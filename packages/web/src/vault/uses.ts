import { createHash } from "node:crypto";
import type { SQL, TransactionSQL } from "bun";
import { ToolRefusal } from "pi-roundtable";
import { missing } from "../app/task-http.ts";
import type { PocketAccess } from "../pocket/access.ts";
import { lockNote } from "../pocket/knight-store.ts";
import type { Scope } from "../pocket/store.ts";
import type { VaultCustody } from "./custody.ts";
import { validDestination, validOperation } from "./send.ts";
import { contentOf } from "./store.ts";
import type {
	VaultOperation,
	VaultResult,
	VaultUse,
	VaultUseState,
	VaultUsesPage,
} from "./types.ts";
import type { VaultWork } from "./work.ts";

export interface Use {
	work: VaultWork;
	id: string;
	note: string;
	version: number;
	host: string;
	op: VaultOperation;
	purpose: string;
	digest: string;
}
export interface Outcome {
	state: VaultUseState;
	why: string | null;
}
export interface Binding {
	host: string;
	version: number;
}
export type Decision = "once" | "work" | "decline";
export type Login = Pick<PocketAccess, "veto" | "check" | "recheck" | "close">;
export type Veto = () => string | undefined;

const taskOf = ({ view }: VaultWork) => (view.kind === "task" ? view.id : null);
const digestOf = ({
	work,
	note,
	version,
	host,
	op,
	purpose,
}: Omit<Use, "digest">) =>
	createHash("sha256")
		.update(
			JSON.stringify([
				work.scope.owner,
				work.agent,
				taskOf(work),
				work.assignment,
				note,
				version,
				host,
				op.method,
				op.path,
				op.contentType ?? null,
				op.body ?? null,
				purpose,
			]),
		)
		.digest("hex");
const refused = () =>
	new ToolRefusal(
		"This vault note cannot be used. Check its destination, content and permissions.",
	);
const waiting = () =>
	new ToolRefusal(
		"There are already three waiting requests. Wait for a decision.",
	);

/** No request text, paths, answers or grants in this ledger. */
export class Uses {
	readonly boot = crypto.randomUUID();
	constructor(
		readonly sql: SQL,
		private readonly custody: VaultCustody,
		private readonly consoleHost: string,
	) {}

	async recover(team: string) {
		const { sql } = this;
		await sql`UPDATE web_vault_uses SET state=CASE WHEN state='sending' THEN 'unknown' ELSE 'dropped' END,
			why='restart',ended_at=clock_timestamp() WHERE team_id=${team} AND boot<>${this.boot} AND state IN ('waiting','sending')`;
	}

	async create(
		work: VaultWork,
		note: string,
		op: VaultOperation,
		purpose: string,
		wide: Binding | undefined,
	) {
		const { team, owner } = work.scope;
		return this.sql.begin(async (tx) => {
			if (await work.lock(tx)) throw refused();
			// Serialize the waiting limit even when three different turns ask about different notes.
			await tx`SELECT pg_advisory_xact_lock(hashtextextended(${JSON.stringify([team, owner, "vault"])},0))`;
			const parent = await lockNote(tx, work.scope, note);
			if (parent.kind !== "vault" || parent.archived) throw refused();
			const row = await contentOf(tx, work.scope, note);
			const { host, contentVersion: version } = row;
			if (
				!host ||
				row.revoked ||
				!row.sendable ||
				!this.custody.hasKey(row.keyId) ||
				!validDestination(row, this.consoleHost)
			)
				throw refused();
			if (!validOperation(row, op))
				throw new ToolRefusal(
					"Invalid vault operation or writing not allowed. The path takes printable ASCII only; percent-encode everything else.",
				);
			if (wide && (host !== wide.host || version !== wide.version))
				throw refused();
			const [count] =
				await tx`SELECT count(*)::int AS n FROM web_vault_uses WHERE team_id=${team} AND owner_id=${owner} AND state='waiting' AND expires_at>clock_timestamp()`;
			if (count.n >= 3) throw waiting();
			const id = crypto.randomUUID();
			const use = { id, note, work, version, host, op, purpose };
			const digest = digestOf(use);
			await tx`INSERT INTO web_vault_uses (team_id,owner_id,id,note_id,content_version,boot,agent,task_id,assignment_version,method,host,digest,state,expires_at)
				VALUES (${team},${owner},${id},${note},${version},${this.boot},${work.agent},${taskOf(work)},${work.assignment},${op.method},${host},${digest},'waiting',clock_timestamp()+interval '5 minutes')`;
			return { ...use, digest };
		});
	}

	/** Lock order: assignment, role, original login, note, use. */
	async #check(tx: TransactionSQL, use: Use, login?: Login) {
		const { work, note, version, host } = use;
		const why = await work.lock(tx);
		if (why) return { why };
		if (login) {
			try {
				await login.check(tx);
			} catch {
				return { why: "login" };
			}
		}
		const parent = await lockNote(tx, work.scope, note);
		if (parent.archived) return { why: "archived" };
		const row = await contentOf(tx, work.scope, note);
		if (row.revoked) return { why: "revoked" };
		if (
			row.contentVersion !== version ||
			row.host !== host ||
			!row.sendable ||
			!this.custody.hasKey(row.keyId)
		)
			return { why: "changed" };
		return { row };
	}

	/** Returns the sealed bytes only to the caller that actually spent the waiting row. */
	decide(
		use: Use,
		login: Login | undefined,
		veto: Veto,
		decision: Decision | undefined,
		resolved = true,
	) {
		const { team, owner } = use.work.scope;
		return this.sql.begin(async (tx) => {
			const checked = await this.#check(tx, use, login);
			const [live] =
				await tx`SELECT state,why,digest,expires_at<=clock_timestamp() AS expired,
				boot=${this.boot} AS current_boot FROM web_vault_uses WHERE team_id=${team} AND owner_id=${owner} AND id=${use.id} FOR UPDATE`;
			if (live?.state !== "waiting")
				return {
					spent: false,
					state: live?.state as VaultUseState,
					why: live?.why as string | null,
				};
			const why =
				checked.why ??
				veto() ??
				(login?.veto()
					? "login"
					: !live.current_boot
						? "restart"
						: live.digest !== use.digest || digestOf(use) !== use.digest
							? "changed"
							: null);
			const state: VaultUseState = why
				? "dropped"
				: live.expired
					? "expired"
					: !decision
						? "waiting"
						: decision === "decline"
							? "declined"
							: resolved
								? "sending"
								: "failed";
			if (state !== "waiting")
				await tx`UPDATE web_vault_uses SET state=${state},why=${why},
				decided_at=CASE WHEN ${state} IN ('declined','sending','failed') THEN clock_timestamp() END,
				ended_at=CASE WHEN ${state}<>'sending' THEN clock_timestamp() END
				WHERE team_id=${team} AND owner_id=${owner} AND id=${use.id}`;
			return {
				spent:
					state === "sending" || state === "declined" || state === "failed",
				state,
				why,
				row: state === "sending" ? checked.row : undefined,
			};
		});
	}

	async current(use: Use, login: Login) {
		await login.recheck();
		return this.sql.begin(
			async (tx) => !(await this.#check(tx, use, login)).why && !login.veto(),
		);
	}

	async drop(
		use: Use,
		why: string,
		from: "waiting" | "sending" = "waiting",
	): Promise<Outcome | undefined> {
		const { sql } = this;
		const { team, owner } = use.work.scope;
		const [row]: Outcome[] =
			await sql`UPDATE web_vault_uses SET state='dropped',why=${why},ended_at=clock_timestamp()
			WHERE team_id=${team} AND owner_id=${owner} AND id=${use.id} AND boot=${this.boot} AND state=${from} RETURNING state,why`;
		return row;
	}

	/** Never return the service's answer across a changed assignment or note. */
	async finish(
		use: Use,
		login: Login,
		result: VaultResult,
		veto: Veto,
	): Promise<Outcome> {
		const { team, owner } = use.work.scope;
		const live = await login.recheck().then(
			() => true,
			() => false,
		);
		return this.sql.begin(async (tx) => {
			const checked = await this.#check(tx, use, login);
			const lost =
				checked.why ?? veto() ?? (!live || login.veto() ? "login" : null);
			const state =
				lost && (result.state === "answered" || result.state === "withheld")
					? "withheld"
					: result.state;
			const why = lost ?? (result.state === "withheld" ? result.why : null);
			const rows =
				await tx`UPDATE web_vault_uses SET state=${state},why=${why}, http_status=${"status" in result ? result.status : null},
				sent_at=CASE WHEN ${state}<>'failed' THEN decided_at END, ended_at=clock_timestamp()
				WHERE team_id=${team} AND owner_id=${owner} AND id=${use.id} AND boot=${this.boot} AND state='sending' RETURNING id`;
			if (!rows.length) return { state: "unknown" as const, why: "restart" };
			return { state, why };
		});
	}

	async page(
		{ team, owner }: Scope,
		filter: {
			note?: string;
			before?: { at: string; id: string };
			ids?: string[];
		},
	): Promise<VaultUsesPage> {
		const { sql } = this;
		const { note, before, ids } = filter;
		// Only a service answer supersedes an earlier warning. A decline or failed send does not.
		const rows: (Omit<VaultUse, "work"> & {
			task: string | null;
			sensitive: boolean | null;
		})[] =
			await sql`SELECT u.id::text, u.note_id::text AS note,n.title AS "noteTitle",u.agent,u.task_id AS task,
			u.host,u.method,u.state,u.why,u.http_status AS "httpStatus",
			CASE WHEN ${!!ids} AND u.state='waiting' THEN (
				SELECT p.state='withheld' AND p.why='sensitive' FROM web_vault_uses p
				WHERE (p.team_id,p.owner_id,p.note_id)=(u.team_id,u.owner_id,u.note_id)
				AND p.state IN ('answered','withheld') ORDER BY p.created_at DESC,p.id DESC LIMIT 1
			) END AS sensitive,
			to_char(u.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "createdAt",
			to_char(u.expires_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "expiresAt"
			FROM web_vault_uses u JOIN web_pocket_notes n ON (n.team_id,n.owner_id,n.id)=(u.team_id,u.owner_id,u.note_id)
			WHERE u.team_id=${team} AND u.owner_id=${owner}
			${ids ? sql`AND u.id=ANY(${sql.array(ids, "UUID")})` : sql`AND u.note_id=${note}`}
			${before ? sql`AND (u.created_at,u.id)<(${before.at}::timestamptz,${before.id}::uuid)` : sql``}
			ORDER BY u.created_at DESC,u.id DESC ${ids ? sql`` : sql`LIMIT 11`}`;
		const last = !ids && rows.length > 10 ? rows[9] : undefined;
		return {
			uses: rows
				.slice(0, ids ? rows.length : 10)
				.map(({ task, sensitive, ...row }) => ({
					...row,
					...(sensitive && { previousWithheld: true as const }),
					work: task
						? { kind: "task", id: task, title: "" }
						: { kind: "direct" },
				})),
			next: last ? `${last.createdAt}.${last.id}` : null,
		};
	}

	async get(scope: Scope, id: string) {
		const [row] = (await this.page(scope, { ids: [id] })).uses;
		if (!row) throw missing();
		return row;
	}
}
