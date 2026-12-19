import { isDeepStrictEqual } from "node:util";
import {
	type IdentityService,
	type ManagedAdmission,
	type ManagedApprovals,
	PluginError,
	SYSTEM_PRINCIPAL,
} from "pi-roundtable";
import { Gate } from "../gate.ts";
import type { LoginWatch } from "../visitors.ts";
import { viewerOf, type WebAppRegistry } from "../web-app.ts";
import type { OwnerAppOptions } from "./app-options.ts";
import { cardViewer, sameCardViewer } from "./card-viewer.ts";
import type {
	LiveAdmission,
	LiveApprovalHost,
} from "./live-approval-access.ts";

interface Host
	extends Pick<LiveApprovalHost, "authenticator" | "gate">,
		Pick<OwnerAppOptions, "authMode"> {
	registry: Pick<WebAppRegistry, "surface" | "steps" | "waived">;
	identity: Pick<IdentityService, "principalOf">;
}

interface Login {
	recheck(): Promise<boolean>;
	retain(): () => void;
}

/** Opt in once per app surface. The caller passes the server login, never decision
 * fields. Room, requester, audience and Stop checks still belong to the source. */
export function registerWebAdmissions(service: ManagedApprovals, host: Host) {
	const issued = new WeakMap<ManagedAdmission, Login>();
	const { registry, gate, authenticator, identity, authMode } = host;
	const { surface } = registry;
	service.adapter(surface, (proof) => issued.has(proof), {
		recheck: async (proof) => issued.get(proof)?.recheck() ?? false,
		retain(proof) {
			const login = issued.get(proof);
			if (!login) throw new PluginError("Web approval login ended");
			return login.retain();
		},
	});

	return async function withAdmission<T>(
		admission: LiveAdmission,
		use: (proof: ManagedAdmission) => Promise<T>,
	): Promise<T | undefined> {
		const { who, session, watchSession } = admission;
		const { principalId, speakerId, tier, name } = who;
		const expires = admission.expiresAt?.getTime();
		if (
			!who.actor?.provider ||
			!who.actor.subject ||
			speakerId !== `${who.actor.provider}:${who.actor.subject}` ||
			principalId === SYSTEM_PRINCIPAL ||
			(authMode === "oidc"
				? !session || !watchSession
				: session !== undefined) ||
			(authMode === "password" && expires === undefined)
		)
			return;
		const actor = structuredClone(who.actor);
		const viewer = {
			principalId,
			speakerId,
			tier,
			name,
			roles: [...(who.roles ?? [])],
		};
		let verified: ReturnType<typeof cardViewer> | undefined;
		let holds = 1;
		let invalid = false;
		let login: LoginWatch | undefined;
		let link: LoginWatch | undefined;
		let off: (() => void) | undefined;
		const current = () => {
			if (!holds || invalid) return false;
			try {
				invalid =
					host.authMode !== authMode ||
					host.authenticator !== authenticator ||
					host.identity !== identity ||
					host.gate !== gate ||
					host.registry !== registry ||
					registry.surface !== surface ||
					admission.veto() ||
					admission.session !== session ||
					admission.watchSession !== watchSession ||
					admission.expiresAt?.getTime() !== expires ||
					(expires !== undefined && !(Date.now() < expires)) ||
					admission.who !== who ||
					!isDeepStrictEqual(who.actor, actor) ||
					!sameCardViewer(viewer, { ...who, roles: who.roles ?? [] }) ||
					// The first recheck refreshes a socket's original idle limit from
					// this same session. No proof exists until that check succeeds.
					(verified !== undefined && login?.veto() === true) ||
					link?.veto() === true;
			} catch {
				invalid = true;
			}
			return !invalid;
		};
		const proof = Object.freeze({
			surface,
			principalId,
			identity: speakerId,
			current,
		});
		const release = () => {
			if (--holds) return;
			issued.delete(proof);
			try {
				link?.close();
			} finally {
				try {
					login?.close();
				} finally {
					off?.();
				}
			}
		};
		const identify = async () => {
			// An unlinked visitor must not go through first-contact provisioning.
			if (
				!current() ||
				(await identity.principalOf(speakerId)) !== principalId ||
				!current()
			)
				return false;
			const checked = await authenticator.recheck({ actor, session });
			if (
				"refusal" in checked ||
				checked.visitor.principal.disabled ||
				!sameCardViewer(viewer, viewerOf(checked.visitor, name))
			)
				return false;
			verified ??= cardViewer(checked.visitor);
			if (!sameCardViewer(verified, viewerOf(checked.visitor))) return false;
			link ??= checked.watchRevocations?.();
			return !!link && current();
		};
		const recheck = async () => {
			try {
				if (
					(await identify()) &&
					verified &&
					!(await new Gate({ registry }).required(verified)).length &&
					(await identify())
				)
					return true;
			} catch {
				// A failed lookup retires this login even for concurrent checks.
			}
			invalid = true;
			return false;
		};
		try {
			off = gate.onChanged((id) => {
				if (id === principalId) invalid = true;
			});
			login = admission.watchSession?.();
			if ((session !== undefined && !login) || !(await recheck()) || !current())
				return;
			issued.set(proof, {
				recheck,
				retain() {
					holds++;
					return release;
				},
			});
			const result = await use(proof);
			if (current()) return result;
		} finally {
			release();
		}
	};
}
