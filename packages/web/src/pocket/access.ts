import type { TransactionSQL } from "bun";
import { SYSTEM_PRINCIPAL } from "pi-roundtable";
import type { OwnerAppOptions } from "../app/app-options.ts";
import { sessionCheck } from "../app/owner-task.ts";
import { missing } from "../app/task-http.ts";
import type { Authenticated } from "../auth/authenticator.ts";
import { Gate } from "../gate.ts";
import type { LoginWatch, Visitor } from "../visitors.ts";
import { viewerOf } from "../web-app.ts";

export const teamOf = ({ agents: { team } }: Pick<OwnerAppOptions, "agents">) =>
	team.teamId ?? team.guildId;

/** The notebook is an owner's own. */
export const pocketAccess = (
	host: OwnerAppOptions,
	admission: Authenticated,
	request?: Request,
) => personAccess(host, admission, request, ({ tier }) => tier === "owner");

/** Pin the original book and login, not just a tier. Gate and login changes veto
 * pending commits and deliveries, including a stale edit's private receipt.
 * `admits` is asked of the person as each check finds them. */
export function personAccess(
	host: OwnerAppOptions,
	admission: Authenticated,
	request: Request | undefined,
	admits: (visitor: Visitor) => boolean,
) {
	const { visitor, actor, session, expiresAt } = admission;
	const { provider, subject } = actor ?? {};
	const owner = visitor.principal.id;
	const speaker = visitor.speakerId;
	const team = teamOf(host);
	const expected = request?.headers.get("x-task-principal");
	const valid = (v: Visitor) =>
		admits(v) &&
		!v.principal.disabled &&
		v.principal.id === owner &&
		v.speakerId === speaker;
	if (
		!team ||
		owner === SYSTEM_PRINCIPAL ||
		!valid(visitor) ||
		(expected != null && expected !== encodeURIComponent(owner)) ||
		(actor
			? speaker !== `${provider}:${subject}`
			: speaker !== owner || host.authMode !== "verifier") ||
		(host.authMode === "oidc"
			? !session || !admission.watchSession
			: session !== undefined)
	)
		throw missing();
	const login = admission.watchSession?.();
	const lock = sessionCheck(admission);
	let identity: LoginWatch | undefined;
	let changed = false;
	let until = expiresAt?.getTime() ?? Infinity;
	const off = host.gate.onChanged((id) => {
		if (id === owner) changed = true;
	});
	const veto = () =>
		changed ||
		!!login?.veto() ||
		!!identity?.veto() ||
		!!request?.signal.aborted ||
		!valid(visitor) ||
		teamOf(host) !== team ||
		actor?.provider !== provider ||
		actor?.subject !== subject ||
		!(until > Date.now()) ||
		(expiresAt !== undefined && !(expiresAt.getTime() > Date.now()));
	async function check(tx: TransactionSQL) {
		if (!(await lock(tx)) || veto()) throw missing();
	}
	async function verify() {
		if (request && host.authMode !== "oidc") {
			const latest = await host.authenticator.authenticate(request);
			if (
				"refusal" in latest ||
				!valid(latest.visitor) ||
				latest.actor?.provider !== provider ||
				latest.actor?.subject !== subject
			)
				throw missing();
			until = Math.min(until, latest.expiresAt?.getTime() ?? Infinity);
		}
		const who = await host.authenticator.recheck({ actor, session });
		if ("refusal" in who || !valid(who.visitor)) throw missing();
		identity ??= who.watchRevocations?.();
		if (
			(
				await new Gate({ registry: host.registry }).required(
					viewerOf(who.visitor),
				)
			).length
		)
			throw missing();
		const current = await host.authenticator.recheck({ actor, session });
		if ("refusal" in current || !valid(current.visitor) || veto())
			throw missing();
		if (session) await host.database.begin(check);
	}
	async function recheck(): Promise<void>;
	async function recheck<T>(read: () => Promise<T>): Promise<T>;
	async function recheck<T>(read?: () => Promise<T>) {
		await verify();
		if (!read) return;
		const value = await read();
		await verify();
		return value;
	}
	return {
		speaker,
		session,
		/** The linked account the owner's grant is pinned to; null for a login that names none. */
		identity: actor
			? { provider: actor.provider, subject: actor.subject }
			: null,
		scope: { team, owner },
		veto,
		recheck,
		check,
		close() {
			off();
			login?.close();
			identity?.close();
		},
	};
}
export type PocketAccess = ReturnType<typeof pocketAccess>;
