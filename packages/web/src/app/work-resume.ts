import type { TransactionSQL } from "bun";
import {
	MAX_MESSAGE_CHARS,
	type RoomMessage,
	START_OVER_TEXT,
	type WorkResumeInput,
	type WorkResumeReceipt,
} from "../api-types.ts";
import type { Authenticated } from "../auth/authenticator.ts";
import { json } from "../http.ts";
import { bodyOf, notFound, requiredText } from "./api-http.ts";
import type { OwnerAppOptions } from "./app-options.ts";
import { coreMessageId } from "./queued-delivery.ts";
import { RoomLog } from "./room-log.ts";
import type { Rooms } from "./rooms.ts";
import type { AppSurface } from "./surface.ts";
import { invalid, only, revision } from "./task-http.ts";
import { workAccess } from "./work-access.ts";

async function inputOf(request: Request): Promise<WorkResumeInput> {
	if (new URL(request.url).search) throw invalid();
	const body = await bodyOf(request, 192 * 1024);
	only(body, "generation", "segment", "text");
	const { generation } = body;
	const text = requiredText(body, "text");
	if (
		typeof generation !== "string" ||
		!/^[a-f0-9]{64}$/.test(generation) ||
		text.trim().length > MAX_MESSAGE_CHARS ||
		text.includes("\0") ||
		!text.isWellFormed()
	)
		throw invalid();
	return { generation, segment: revision(body.segment), text };
}

/** The first message after the actual last divider, not a hit in the last nonempty part.
 * Use the same generation bound as SegmentLog, including PostgreSQL's fractional seconds. */
async function currentSegment(
	tx: TransactionSQL,
	room: string,
	born: string,
	segment: number,
) {
	const [current] = await tx`SELECT min(id) AS first FROM web_room_messages
		WHERE room=${room} AND created_at>=${born}::timestamptz
		AND id>COALESCE((SELECT max(id) FROM web_room_messages
			WHERE room=${room} AND kind='system' AND text=${START_OVER_TEXT}),0)`;
	if (Number(current?.first) !== segment) throw notFound();
}

/** Only the guarded delivery path can take this draft. A socket send would publish too early
 * and could steer into a turn ahead of a pending restart. */
export async function resumeWork(
	host: OwnerAppOptions,
	rooms: Rooms,
	surface: Pick<AppSurface, "canResume" | "resumed">,
	request: Request,
	admission: Authenticated,
	room: string,
): Promise<Response> {
	const { actor, visitor } = admission;
	const { conversations, agents } = host;
	if (
		!actor ||
		!host.taskLedger ||
		!conversations.handleGuarded ||
		request.signal.aborted ||
		request.headers.get("origin") !== host.origin
	)
		throw notFound();
	const destination = await rooms.resolve(room);
	if (!destination || destination.readOnly || destination.kind === "thread")
		throw notFound();
	const { key, kind, name } = destination;
	const definition = () =>
		kind === "agent"
			? agents.directory.agent(name)
			: agents.directory.group(name);
	const original = definition();
	const access = workAccess(host, rooms, request, admission, key);
	try {
		const { generation, segment, text: draft } = await inputOf(request);
		const text = draft.trim();
		const source = (await access.scope()).get(key);
		if (source?.generation !== generation || source.kind !== kind)
			throw notFound();
		const veto = () => {
			access.veto();
			if (
				!surface.canResume(key) ||
				original?.status !== "active" ||
				definition() !== original ||
				host.registry.isHostRoom(key)
			)
				throw notFound();
		};
		const principalId = visitor.principal.id;
		const author = visitor.principal.displayName;
		let stored: RoomMessage | undefined;
		const record = async (tx: TransactionSQL, live: string) => {
			if (live !== generation || stored) throw notFound();
			veto();
			stored = await new RoomLog(tx).append({
				room: key,
				kind: "owner",
				principalId,
				author,
				text,
			});
			veto();
		};
		const verify = async (save?: typeof record) => {
			veto();
			const scope = await access.scope(
				(tx) => currentSegment(tx, key, source.born, segment),
				save ? { record: save } : undefined,
			);
			if (scope.get(key)?.generation !== generation) throw notFound();
			veto();
		};
		// The router can start typing and even finish a reply before the HTTP
		// handler gets its receipt. Publish at acceptance, never at insert time.
		let notified = false;
		const onAccepted = () => {
			if (notified || !stored) return;
			notified = true;
			veto();
			try {
				surface.resumed(key, stored);
			} catch {
				// A partial fan-out is not safe to retry, even on a port without the hook.
				host.logger.warn({ room: key }, "work resume notification failed");
			}
		};
		await verify();
		const accepted = await conversations.handleGuarded(
			{
				channel: key,
				messageId: crypto.randomUUID(),
				actor,
				authorId: principalId,
				authorName: author,
				authorIsBot: false,
				isDirect: false,
				mentionsBot: false,
				repliesToBot: false,
				text,
				attachments: [],
			},
			{
				principalId,
				onAccepted,
				check: () => verify(),
				accept: async () => {
					await verify(record);
					if (!stored) throw notFound();
					// The grant and session locks ended at commit. Check a fresh snapshot
					// before the router makes its final claim check.
					await verify();
					return coreMessageId(stored.id);
				},
			},
		);
		// Only a negative receipt proves non-delivery. A lost response or a later
		// veto cannot undo acceptance. A rolled-back insert has no row to update.
		if (accepted === false && stored && !notified) {
			await host.database`UPDATE web_room_messages SET delivery='cancelled', text=${draft}
				WHERE id=${stored.id} AND room=${key} AND kind='owner'
				AND principal_id=${principalId} AND delivery IS NULL`;
		}
		if (!accepted || !stored) throw notFound();
		// Older ports report acceptance only through the return value.
		if (notified) veto();
		else onAccepted();
		return json({
			room: key,
			generation,
			segment,
			message: stored.id,
		} satisfies WorkResumeReceipt);
	} finally {
		access.close();
	}
}
