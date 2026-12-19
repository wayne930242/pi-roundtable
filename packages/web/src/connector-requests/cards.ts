import type { ChannelKey } from "pi-roundtable";
import type { ConnectorRequestCardView } from "../api-types.ts";
import { notFound } from "../app/api-http.ts";
import type { OwnerAppOptions } from "../app/app-options.ts";
import type { Rooms } from "../app/rooms.ts";
import type { WebThreads } from "../app/threads.ts";
import { workLogin } from "../app/work-handoff.ts";
import type { Authenticated } from "../auth/authenticator.ts";
import { json } from "../http.ts";
import { viewerOf } from "../web-app.ts";

// The form can repair an invalid name. Only the MCP connector name grammar is safe for a caption.
const NAME = /^[a-z][a-z0-9-]{0,11}$/;

/** The source must still be readable. Never use a thread title or a host room id as chat text. */
async function sourceOf(
	host: OwnerAppOptions,
	rooms: Rooms,
	threads: WebThreads,
	{ visitor }: Authenticated,
	key: ChannelKey,
): Promise<{ source?: string } | undefined> {
	if (await host.excluded?.(key)) return;
	if (host.registry.isHostRoom(key)) {
		if (await host.registry.access.read(viewerOf(visitor), key)) return {};
		return;
	}
	const thread = rooms.threadId(key);
	if (thread) {
		const parent = (await threads.get(thread))?.parent as
			| ChannelKey
			| undefined;
		if (
			!parent ||
			host.registry.isHostRoom(parent) ||
			(await host.excluded?.(parent))
		)
			return;
		key = parent;
	}
	const room = await rooms.resolve(key);
	if (!room || room.kind === "thread") return;
	return /^[a-zA-Z0-9_-]{1,64}$/.test(room.name) ? { source: room.name } : {};
}

/** This owner-only projection is separate from both the chat log and the approval desk. */
export function connectorCardReader(
	host: OwnerAppOptions,
	rooms: Rooms,
	threads: WebThreads,
) {
	const store = host.connectorCards;
	if (!store) return;
	return async (request: Request, admission: Authenticated) => {
		const { visitor, actor, session, expiresAt } = admission;
		const owner = visitor.principal.id;
		if (
			!owner ||
			visitor.tier !== "owner" ||
			request.headers.get("x-task-principal") !== encodeURIComponent(owner)
		)
			throw notFound();
		const login = admission.watchSession?.();
		let changed = false;
		const off = host.gate.onChanged((id) => {
			if (id === owner) changed = true;
		});
		try {
			const cards: ConnectorRequestCardView[] = [];
			for (const row of await store.pending(owner, host.surface)) {
				const source = await sourceOf(
					host,
					rooms,
					threads,
					admission,
					row.conversation,
				);
				if (!source) continue;
				cards.push({
					id: row.id,
					...(NAME.test(row.name) && { name: row.name }),
					...source,
					expiresAt: row.expiresAt.toISOString(),
				});
			}
			// A source lookup can outlast the original login or an onboarding grant.
			const expiry = await workLogin(host, request, admission);
			const current = await host.authenticator.recheck({ actor, session });
			if (
				"refusal" in current ||
				current.visitor.tier !== "owner" ||
				current.visitor.principal.id !== owner ||
				current.visitor.speakerId !== visitor.speakerId ||
				current.visitor.principal.disabled ||
				changed ||
				request.signal.aborted ||
				login?.veto() ||
				(expiresAt && expiresAt.getTime() <= Date.now()) ||
				(expiry && expiry.getTime() <= Date.now())
			)
				throw notFound();
			return json({
				cards: cards.filter((card) => Date.parse(card.expiresAt) > Date.now()),
			});
		} finally {
			off();
			login?.close();
		}
	};
}
