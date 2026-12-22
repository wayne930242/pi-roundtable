import type { CharacterInput } from "pi-roundtable/characters";
import type {
	AgentPatch,
	AgentProfileView,
	ApiError,
	CharacterRefusal,
	CharacterRequest,
	ConfigView,
	ConnectorsView,
	ConversationsView,
	MessagesView,
	ModelsView,
	NoteInput,
	NoteView,
	OverviewView,
	PrincipalsView,
	PushDevicesView,
	PushKeyView,
	RoomCommandsView,
	RoomMode,
	RoomOneView,
	RoomsView,
	SchedulesView,
	SessionView,
	SkillDetailView,
	SkillView,
	ThreadsDismissed,
	ThreadsRestored,
	TranscriptView,
	UploadView,
} from "../../src/api-types.ts";

import { receivedCharacter } from "./character-spec.ts";
import { hostState } from "./frame-taps.ts";
import { type Kit, loadKit } from "./kit.ts";
import { translate as t } from "./messages.ts";

// The page is served at `<mount>/`, so these relative URLs reach `<mount>/api/`.
const API = "api/";

/** An error the API answered, with the field it names when the refusal is about one. */
export class ApiFailure extends Error {
	readonly field: string | undefined;
	/** The HTTP status the API answered. */
	readonly status: number | undefined;
	/** The error body, for a caller that reads more than the message (a conflict names the file as it is now). */
	readonly body: unknown;
	constructor(
		message: string,
		field?: string,
		status?: number,
		body?: unknown,
	) {
		super(message);
		this.name = "ApiFailure";
		this.field = field;
		this.status = status;
		this.body = body;
	}
}

/** The host turned the request away. Any other failure, as of a proxy or the network, tells nothing of what it did. */
export const turnedAway = (failure: unknown): boolean =>
	failure instanceof ApiFailure &&
	failure.status !== undefined &&
	failure.status >= 400 &&
	failure.status < 500;

const serverText = (text: string | undefined): string | undefined =>
	text === undefined ? undefined : t(text);

/** Where the subscription routes are: the app's own, or the external sender's path from the config. */
let subscriptions = "push/subscriptions";
export const setPushSubscribe = (path?: string): void => {
	if (path) subscriptions = path;
};

export async function request<T>(
	path: string,
	init: RequestInit = {},
): Promise<T> {
	let response: Response;
	try {
		// A path from the config starts with a slash and is the whole address.
		response = await fetch(path.startsWith("/") ? path : `${API}${path}`, {
			...init,
			headers: {
				// A form sets its own content type, with the boundary.
				...(init.body && !(init.body instanceof FormData)
					? { "content-type": "application/json" }
					: {}),
				...init.headers,
			},
		});
	} catch {
		// An expired proxy session may redirect to a login page, which fetch cannot follow.
		throw new Error(
			t("The console is unreachable. Reload the page to sign in again."),
		);
	}
	const body: unknown = await response.json().catch(() => undefined);
	// A 403 from the app's own API names its reason (a file in a read-only place, a link out of the
	// workspace); one without is the sign-in's.
	if (
		response.status === 403 &&
		typeof (body as { reason?: unknown } | undefined)?.reason !== "string"
	)
		throw new ApiFailure(
			t("The request was refused. Reload the page to sign in again."),
			undefined,
			response.status,
		);
	if (!response.ok)
		throw new ApiFailure(
			// The app's API words its refusals in English; the console's arrive in the host's wording already.
			serverText((body as ApiError | undefined)?.error) ??
				t("The console answered {status}.", { status: response.status }),
			(body as Partial<CharacterRefusal> | undefined)?.field,
			response.status,
			body,
		);
	return body as T;
}

/** Use the owner captured when this view connected, not the current browser login. */
export function taskRequest<T>(
	owner: string,
	path: string,
	init: Omit<RequestInit, "headers"> = {},
): Promise<T> {
	return request<T>(path, {
		...init,
		mode: "same-origin",
		headers: { "x-task-principal": encodeURIComponent(owner) },
	});
}

export const api = {
	config: () => request<ConfigView>("config"),
	skills: () => request<SkillView[]>("skills"),
	skill: (name: string) =>
		request<SkillDetailView>(`skills/${encodeURIComponent(name)}`),
	connectors: () => request<ConnectorsView>("connectors"),
	startOver: (key: string) =>
		request<{ kind: string }>(
			`channels/${encodeURIComponent(key)}/start-over`,
			{ method: "POST" },
		),
	deleteConversation: (key: string) =>
		request<{ result: string }>(`channels/${encodeURIComponent(key)}/delete`, {
			method: "POST",
		}),
	overview: () => request<OverviewView>("overview"),
	conversations: () => request<ConversationsView>("conversations"),
	transcript: (key: string, archive?: string) =>
		request<TranscriptView>(
			`conversations/${encodeURIComponent(key)}${
				archive ? `?archive=${encodeURIComponent(archive)}` : ""
			}`,
		),
	principals: () => request<PrincipalsView>("principals"),
	notes: (query: string, principal?: string) =>
		request<NoteView[]>(`notes${whose(principal, query ? { q: query } : {})}`),
	addNote: (note: NoteInput, principal?: string) =>
		request<NoteView>(`notes${whose(principal)}`, {
			method: "POST",
			body: JSON.stringify(note),
		}),
	updateNote: (id: number, note: NoteInput, principal?: string) =>
		request<NoteView>(`notes/${id}${whose(principal)}`, {
			method: "PATCH",
			body: JSON.stringify(note),
		}),
	deleteNote: (id: number, principal?: string) =>
		request<{ deleted: number }>(`notes/${id}${whose(principal)}`, {
			method: "DELETE",
		}),
	// The owner app
	session: () => request<SessionView>("session"),
	rooms: async () => {
		const [view, kit] = await Promise.all([
			request<RoomsView>("rooms"),
			loadKitOrNone(),
		]);
		return {
			...view,
			rooms: view.rooms.map((room) =>
				room.character === undefined
					? room
					: kit === undefined
						? withoutCharacter(room)
						: {
								...room,
								character: receivedCharacter(kit, room.character, {
									name: room.name,
									displayName: room.displayName,
								}),
							},
			),
		};
	},
	messages: async (room: string, before?: number, limit = 50) => {
		const page = await request<MessagesView>(
			`rooms/${encodeURIComponent(room)}/messages?limit=${limit}${
				before === undefined ? "" : `&before=${before}`
			}`,
		);
		// Where the other readers are, for the code that shows it.
		if (page.reads || page.cursor !== undefined)
			hostState().then(
				(state) => state.keepReads(room, page.reads, page.cursor),
				() => undefined,
			);
		return page;
	},
	setMode: (room: string, change: Partial<RoomMode>) =>
		request<{ mode: RoomMode }>(`rooms/${encodeURIComponent(room)}/mode`, {
			method: "PUT",
			body: JSON.stringify(change),
		}),
	/** Mutes or unmutes the push of a room for every owner. */
	setMute: (room: string, muted: boolean) =>
		request<{ muted: boolean }>(`rooms/${encodeURIComponent(room)}/mute`, {
			method: "PUT",
			body: JSON.stringify({ muted }),
		}),
	/** A thread's view, listed or not; a dismissed thread is off the list and still opens. */
	room: (room: string) =>
		request<RoomOneView>(`rooms/${encodeURIComponent(room)}`),
	/** Takes a finished thread off the room list for every owner. */
	dismissThread: (thread: string) =>
		request<ThreadsDismissed>(`rooms/${encodeURIComponent(thread)}/dismiss`, {
			method: "POST",
		}),
	/** Takes every finished thread of a room off the room list. */
	dismissThreads: (room: string) =>
		request<ThreadsDismissed>(
			`rooms/${encodeURIComponent(room)}/dismiss-threads`,
			{ method: "POST" },
		),
	/** Puts a dismissed thread back on the room list. */
	undismissThread: (thread: string) =>
		request<ThreadsRestored>(`rooms/${encodeURIComponent(thread)}/undismiss`, {
			method: "POST",
		}),
	/** Puts back the threads of `room` that one clear-all dismissed. */
	undismissThreads: (room: string, threads: readonly string[]) =>
		request<ThreadsRestored>(
			`rooms/${encodeURIComponent(room)}/undismiss-threads`,
			{ method: "POST", body: JSON.stringify({ threads }) },
		),
	/** What the owner may run by typing `/` in the room besides the page's own commands. */
	roomCommands: (room: string) =>
		request<RoomCommandsView>(`rooms/${encodeURIComponent(room)}/commands`),
	startRoomOver: (room: string) =>
		request<{ ok: true }>(`rooms/${encodeURIComponent(room)}/start-over`, {
			method: "POST",
		}),
	upload: (file: File) => {
		const form = new FormData();
		form.set("file", file);
		return request<UploadView>("uploads", { method: "POST", body: form });
	},
	/** Deletes an upload no message has used, so it stops counting against what the person may have waiting. */
	discardUpload: (id: string) =>
		request<{ ok: true }>(`uploads/${encodeURIComponent(id)}`, {
			method: "DELETE",
		}),
	pushKey: () => request<PushKeyView>("push/key"),
	pushDevices: () => request<PushDevicesView>(subscriptions),
	addPushDevice: (subscription: {
		endpoint: string;
		keys: { p256dh: string; auth: string };
		label: string;
	}) =>
		request<{ id: string }>(subscriptions, {
			method: "POST",
			body: JSON.stringify(subscription),
		}),
	removePushEndpoint: (endpoint: string) =>
		request<{ ok: true }>(subscriptions, {
			method: "DELETE",
			body: JSON.stringify({ endpoint }),
		}),
	removePushDevice: (id: string) =>
		request<{ ok: true }>(`${subscriptions}/${encodeURIComponent(id)}`, {
			method: "DELETE",
		}),
	schedules: () => request<SchedulesView>("schedules"),
	setSchedulePaused: (id: number, paused: boolean) =>
		request<{ ok: true }>(`schedules/${id}`, {
			method: "PATCH",
			body: JSON.stringify({ paused }),
		}),
	cancelSchedule: (id: number) =>
		request<{ ok: true }>(`schedules/${id}`, { method: "DELETE" }),
	models: () => request<ModelsView>("models"),
	agent: (name: string) =>
		profile(request<AgentProfileView>(`agents/${encodeURIComponent(name)}`)),
	updateAgent: (name: string, patch: AgentPatch) =>
		profile(
			request<AgentProfileView>(`agents/${encodeURIComponent(name)}`, {
				method: "PATCH",
				body: JSON.stringify(patch),
			}),
		),
	/** Dresses the agent; the answer is its profile with the saved character. */
	setCharacter: (name: string, character: CharacterInput) =>
		profile(
			request<AgentProfileView>(
				`agents/${encodeURIComponent(name)}/character`,
				{
					method: "PUT",
					body: JSON.stringify({ character } satisfies CharacterRequest),
				},
			),
		),
};

/** The kit, or none when its chunk failed to load: rooms and profiles then arrive without characters. */
async function loadKitOrNone(): Promise<Kit | undefined> {
	try {
		return await loadKit();
	} catch (failure) {
		console.warn("the character kit failed to load", failure);
		return undefined;
	}
}

/** A room as it arrives when characters cannot be checked: without one. */
function withoutCharacter<T extends { character?: unknown }>(
	room: T,
): Omit<T, "character"> {
	const { character: _character, ...rest } = room;
	return rest;
}

/** A profile whose character has been checked. */
async function profile(
	answer: Promise<AgentProfileView>,
): Promise<AgentProfileView> {
	const [loaded, kit] = await Promise.all([answer, loadKitOrNone()]);
	// Without the kit the profile still loads; its character is then drawn as the fallback disc.
	if (kit === undefined) return loaded;
	return {
		...loaded,
		character: receivedCharacter(kit, loaded.character, {
			name: loaded.name,
			displayName: loaded.displayName,
		}),
	};
}

/** The query naming whose notes a request is about, with any other parameters; none for the visitor's own. */
function whose(
	principal: string | undefined,
	more: Record<string, string> = {},
): string {
	const query = new URLSearchParams({
		...(principal === undefined ? {} : { principal }),
		...more,
	}).toString();
	return query ? `?${query}` : "";
}

export const EVENTS_URL = `${API}events`;

export const messageOf = (failure: unknown): string =>
	failure instanceof Error ? failure.message : String(failure);
