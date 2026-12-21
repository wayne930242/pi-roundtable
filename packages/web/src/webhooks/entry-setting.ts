import { type TaskLedger, TaskLedgerError } from "pi-roundtable";
import { sessionCheck } from "../app/owner-task.ts";
import type { Authenticated, Authenticator } from "../auth/authenticator.ts";
import { Gate } from "../gate.ts";
import { viewerOf, type WebAppRegistry } from "../web-app.ts";
import type { EntryReader, EntrySetting } from "./store.ts";

export interface EntryAccess {
	authenticator: Pick<Authenticator, "authenticate">;
	gate: Pick<Gate, "onChanged">;
	registry: WebAppRegistry;
}

/** Only an authenticated, same-origin settings request can issue a binding.
 * Never pass this capability to the agent tools or a public POST. */
export function entrySetting(
	access: EntryAccess,
	entry: TaskLedger["entryHooks"],
	request: Request,
	admission: Authenticated,
) {
	const { actor, visitor, session, expiresAt } = admission;
	const owner = visitor.principal.id;
	const { provider, subject } = actor ?? {};
	const login = provider && subject ? { provider, subject } : undefined;
	const pin = request.headers.get("x-task-principal");
	const denied = () => new TaskLedgerError("denied");
	const live = sessionCheck(admission);
	const viewer: EntryReader = {
		id: owner,
		async check(tx) {
			if (
				visitor.tier !== "owner" ||
				(pin !== null && pin !== encodeURIComponent(owner)) ||
				!(await entry?.canManage(tx, owner, login)) ||
				!(await live(tx)) ||
				actor?.provider !== provider ||
				actor?.subject !== subject ||
				request.signal.aborted ||
				(expiresAt && !(expiresAt.getTime() > Date.now()))
			)
				throw denied();
		},
	};
	async function configure(
		agent: string,
		mode: "enable" | "takeOver" | "disable",
		save: (setting: EntrySetting) => Promise<Response>,
	) {
		if (
			visitor.tier !== "owner" ||
			(pin !== null && pin !== encodeURIComponent(owner))
		)
			throw denied();
		const watch = admission.watchSession?.();
		let changed = false;
		const off = access.gate.onChanged((id) => {
			if (id === owner) changed = true;
		});
		try {
			const current = await access.authenticator.authenticate(request);
			if (
				"refusal" in current ||
				current.visitor.tier !== "owner" ||
				current.visitor.principal.id !== owner ||
				current.visitor.speakerId !== visitor.speakerId ||
				current.actor?.provider !== provider ||
				current.actor?.subject !== subject ||
				current.session !== session ||
				(
					await new Gate({ registry: access.registry }).required(
						viewerOf(current.visitor),
					)
				).length
			)
				throw denied();
			const check = () => {
				if (
					changed ||
					request.signal.aborted ||
					watch?.veto() ||
					actor?.provider !== provider ||
					actor?.subject !== subject ||
					(expiresAt && !(expiresAt.getTime() > Date.now())) ||
					(current.expiresAt && !(current.expiresAt.getTime() > Date.now()))
				)
					throw denied();
			};
			check();
			if (mode !== "disable" && !entry) throw denied();
			const authorize =
				mode !== "disable" &&
				(await entry?.authorize(
					agent,
					{
						id: visitor.speakerId,
						name: visitor.principal.displayName,
						principalId: owner,
						tier: visitor.tier,
					},
					login,
				));
			return await save({
				async bind(tx, previous) {
					if (!authorize) {
						// Without a ledger, startup has already cleared every binding.
						if (entry) await viewer.check(tx);
						else if (previous || !(await live(tx))) throw denied();
						check();
						return null;
					}
					const target = await authorize(tx);
					if (!(await live(tx))) throw denied();
					check();
					if (previous && previous.owner !== owner && mode !== "takeOver")
						throw new TaskLedgerError("conflict");
					return target;
				},
				check,
			});
		} finally {
			off();
			watch?.close();
		}
	}
	return { viewer, configure };
}
