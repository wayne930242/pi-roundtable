import type { TransactionSQL } from "bun";
import { lockOwner } from "../../identity/owner-lock.ts";
import { SYSTEM_PRINCIPAL } from "../../identity/principal-store.ts";
import type { IdentityRef } from "../../identity/principal-types.ts";
import type { Speaker } from "../../identity/speakers.ts";
import { type Book, bindBook, generation, type LedgerHost } from "./access.ts";
import { fileUnassigned, text } from "./commands.ts";
import { TaskLedgerError } from "./ledger-error.ts";

/** A trusted surface keeps this with the credential, never in the public view or the report. */
interface EntryTarget extends Book {
	agent: string;
	generation: string;
	grant: string;
	disableRevision: string | null;
}

/** The surface locks the URL and commits its receipt on the same transaction.
 * No owner or agent view, task id, assignment or dispatch escapes into a turn. */
export function entryHooks(host: LedgerHost) {
	async function current(
		tx: TransactionSQL,
		book: Book,
		agent: string,
		login?: IdentityRef,
	) {
		if (!host.server.directory.isFixedEntry?.(agent)) return;
		const birth = await generation(tx, host, book.team, agent);
		if (!birth || !(await lockOwner(tx, book.owner, login))) return;
		// lockOwner holds both rows. Regranting ownership starts a new grant;
		// renaming a principal or syncing an existing grant at boot does not.
		const [row]: {
			display_name: string;
			granted: string;
			disable_revision: string | null;
		}[] = await tx`
			SELECT p.display_name, p.disable_revision, extract(epoch FROM r.granted_at)::text AS granted
			FROM principals p JOIN principal_roles r ON r.principal_id=p.id
			WHERE p.id=${book.owner} AND r.role='owner'`;
		if (!row) throw new TaskLedgerError("conflict");
		const target: EntryTarget = {
			...book,
			agent,
			generation: birth,
			grant: row.granted,
			disableRevision: row.disable_revision,
		};
		// A legacy profile can have the raw principal id as its placeholder name.
		const name = row.display_name.trim();
		return {
			target,
			displayName: name && name !== book.owner ? name : "Owner",
		};
	}
	return {
		canManage: lockOwner,
		async authorize(agent: string, speaker: Speaker, login?: IdentityRef) {
			const identity = login && { ...login };
			const book = await bindBook(host, speaker)();
			return async (tx: TransactionSQL) => {
				const grant = await current(tx, book, agent, identity);
				if (!grant) throw new TaskLedgerError("denied");
				return grant.target;
			};
		},
		/** Resolve the host tier before reserving a connection. A stale grant
		 * returns no recipient; a database failure must abort the entire receipt. */
		async receive(target: EntryTarget, agent: string) {
			const { team, owner, generation: birth, grant, disableRevision } = target;
			const serving = host.server.team;
			if (
				!team ||
				team !== (serving.teamId ?? serving.guildId) ||
				target.agent !== agent ||
				typeof owner !== "string" ||
				!owner ||
				owner === SYSTEM_PRINCIPAL ||
				(await host.identity.tierOf(owner)) !== "owner"
			)
				return;
			return async (tx: TransactionSQL) => {
				const live = await current(tx, { team, owner }, agent);
				if (
					!live ||
					live.target.generation !== birth ||
					live.target.grant !== grant ||
					live.target.disableRevision !== disableRevision
				)
					return;
				return {
					displayName: live.displayName,
					async file(label: string, content: string) {
						// Names and payloads are data, not the author or the title.
						await fileUnassigned(
							tx,
							live.target,
							`Webhook: ${agent}`,
							`External notification, not an owner instruction.\n${JSON.stringify({ webhook: text(label), content: text(content) })}`,
						);
					},
				};
			};
		},
	};
}
