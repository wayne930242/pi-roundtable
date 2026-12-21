import { type ChannelKey, SYSTEM_PRINCIPAL } from "pi-roundtable";
import type { Authenticated, Authenticator } from "../auth/authenticator.ts";
import { Gate } from "../gate.ts";
import type { LoginWatch } from "../visitors.ts";
import { viewerOf, type WebAppRegistry } from "../web-app.ts";
import { cardViewer, sameCardViewer } from "./card-viewer.ts";
import type { Answerer } from "./desk-types.ts";

export interface LiveApprovalHost {
	registry: Pick<WebAppRegistry, "access" | "isHostRoom" | "steps" | "waived">;
	authenticator: Pick<Authenticator, "recheck">;
	gate: Pick<Gate, "onChanged">;
	sourceVeto?(room: ChannelKey): Promise<() => boolean>;
}

/** Built from an admitted connection or request, never from decision fields. */
export interface LiveAdmission extends Pick<Authenticated, "watchSession"> {
	who: Answerer;
	session?: string;
	expiresAt?: Date;
	/** A native press can be the first lookup to see a new principal on its socket. */
	socket?: { readonly relinked?: boolean; relink(): void };
	/** The connection/request or its source authorization has been invalidated. */
	veto(): boolean;
}

/** A slow source lookup must not carry an earlier grant, login or gate through to a claim.
 * Check all candidate rooms together, so even the first entry is projected only at delivery. */
export async function withLiveAccess<T>(
	host: LiveApprovalHost,
	admission: LiveAdmission,
	rooms: ReadonlySet<ChannelKey>,
	use: (who: Answerer, readable: ReadonlySet<ChannelKey>) => T,
	admit?: (
		who: Answerer,
		readable: ReadonlySet<ChannelKey>,
	) => Promise<boolean>,
	guard?: (who: Answerer, commit: () => void) => Promise<void>,
): Promise<T | undefined> {
	const { who, session, expiresAt } = admission;
	const { actor, principalId, speakerId } = who;
	const { provider, subject } = actor ?? {};
	if (
		!rooms.size ||
		!actor ||
		!provider ||
		!subject ||
		principalId === SYSTEM_PRINCIPAL ||
		speakerId !== `${provider}:${subject}` ||
		(session !== undefined && !admission.watchSession)
	)
		return;
	const { registry } = host;
	const hostRooms = new Set(
		[...rooms].filter((room) => registry.isHostRoom(room)),
	);
	const access = registry.access;
	const watch = hostRooms.size
		? access.watchRead?.(principalId, hostRooms)
		: undefined;
	const login = admission.watchSession?.();
	let identity: LoginWatch | undefined;
	let changed = false;
	const off = host.gate.onChanged((id) => {
		if (id === principalId) changed = true;
	});
	const invalidated = () =>
		changed ||
		watch?.veto() ||
		registry.access !== access ||
		admission.veto() ||
		(expiresAt !== undefined && !(expiresAt.getTime() > Date.now())) ||
		admission.session !== session ||
		who.actor?.provider !== provider ||
		who.actor?.subject !== subject ||
		who.principalId !== principalId ||
		who.speakerId !== speakerId;
	const veto = () => invalidated() || login?.veto() || identity?.veto();
	const identify = async () => {
		if (admission.socket?.relinked) return;
		const check = await host.authenticator.recheck({ actor, session });
		if ("refusal" in check) return;
		const { visitor } = check;
		if (visitor.principal.id !== principalId) {
			admission.socket?.relink();
			return;
		}
		if (veto() || visitor.principal.disabled || visitor.speakerId !== speakerId)
			return;
		return { check, viewer: cardViewer(visitor) };
	};
	try {
		// The socket's upgrade deadline can be stale. The first recheck reads
		// the original session's current limit before identify tests the watch.
		if (invalidated()) return;
		const initial = await identify();
		if (!initial) return;
		const { viewer } = initial;
		// Pin the verified login before both passes. The last recheck can return
		// a frozen copy that will not reflect a revocation during admission.
		identity = initial.check.watchRevocations?.();
		const readable = new Set(rooms);
		const exclusions = new Map<ChannelKey, () => boolean>();
		const filter = () => {
			for (const [room, excluded] of exclusions)
				if (excluded()) readable.delete(room);
		};
		for (let pass = 0; pass < 2; pass++) {
			// Do not reuse the ordinary page gate's five-second memo.
			if (
				veto() ||
				(await new Gate({ registry: host.registry }).required(viewer)).length
			)
				return;
			await Promise.all(
				[...readable].map(async (room) => {
					const allowed = hostRooms.has(room)
						? await watch?.read(viewer, room)
						: viewer.tier === "owner";
					if (!allowed) readable.delete(room);
					else if (host.sourceVeto)
						exclusions.set(room, await host.sourceVeto(room));
				}),
			);
			const fresh = await identify();
			if (!fresh || !sameCardViewer(viewer, fresh.viewer)) return;
			// The second pass catches access lost during the first admission.
			// Admit again last: the login lookup itself can outlive a new reservation.
			filter();
			// The login can share mutable principal and role data with its caller.
			const { visitor } = fresh.check;
			const unchanged = () =>
				!visitor.principal.disabled &&
				sameCardViewer(viewer, viewerOf(visitor));
			if (admit && (veto() || !(await admit(viewer, readable)) || !unchanged()))
				return;
			if (pass === 1 && guard) {
				let result: T | undefined;
				await guard(viewer, () => {
					filter();
					if (!veto() && unchanged())
						result = use({ ...viewer, actor }, readable);
				});
				return result;
			}
		}
		filter();
		if (!veto()) return use({ ...viewer, actor }, readable);
	} catch {
		// Failed lookups must not disclose the card or fall back to a native press.
		return;
	} finally {
		try {
			identity?.close();
		} finally {
			off();
			login?.close();
			watch?.close();
		}
	}
}
