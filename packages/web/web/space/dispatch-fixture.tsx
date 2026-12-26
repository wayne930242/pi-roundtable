import type { ReactNode } from "react";
import {
	APP_PROTOCOL,
	APP_PROTOCOL_VERSION,
	type ConfigView,
	type RoomMessage,
	type RoomView,
	type SpaceDraft,
} from "../../src/api-types.ts";
import { Icon } from "../components/icons.tsx";
import { store } from "../lib/app-store.ts";
import { ConfigContext } from "../lib/config.ts";
import { AppConnection, setConnection } from "../lib/socket.ts";
import type { SpaceServer } from "./space-fixture.ts";
import "../lib/space-icons.ts";
import { SpacesContext } from "../lib/space-live.ts";
import type { SpacesBook } from "./book.ts";

/** Render the ordinary owner app over fixture-only rooms, tasks, and Spaces. No live socket. */
export function prepareApp({
	rooms,
	messages,
	server,
	page,
	drafts,
	titles,
}: {
	rooms: RoomView[];
	messages: RoomMessage[];
	server: SpaceServer;
	page: string;
	drafts: SpaceDraft[];
	titles: string[];
}) {
	const config: ConfigView = {
		title: "App",
		look: "vellum",
		locale: "zh-TW",
		timeZone: "Asia/Taipei",
		panes: ["rooms", "schedules", "workspace"],
		tier: "owner",
		app: {
			surface: "app",
			protocol: APP_PROTOCOL,
			openCoordinator: true,
			taskWorkspace: true,
			pocket: true,
			spaces: true,
		},
	};
	const list = rooms.map<RoomView>((room) =>
		room.name === "guide"
			? { ...room, coordinator: true, home: true, fixedEntry: true }
			: room,
	);
	const now = new Date().toISOString();
	const tasks = titles.map((title, i) => ({
		id: `copy${i}`,
		assignee: i === 0 ? "reader" : "scout",
		title,
		status: "open",
		description: "",
		handoff: "",
		progress: "",
		version: 1,
		assignmentVersion: 1,
		createdAt: now,
		updatedAt: now,
		sessions: [],
		history: [],
	}));
	window.history.replaceState(
		null,
		"",
		`${location.pathname}${location.search}#/${page}`,
	);
	setConnection(new AppConnection(APP_PROTOCOL));
	store.dispatch({
		type: "ready",
		protocol: APP_PROTOCOL_VERSION,
		principal: "owner",
		name: "Owner",
		uploads: { perMessage: 3, maxBytes: 1000 },
	});
	store.dispatch({ type: "rooms_loaded", rooms: list });
	store.dispatch({ type: "connection", status: "open" });
	window.fetch = (async (input, init) => {
		const url = new URL(
			input instanceof Request ? input.url : String(input),
			document.baseURI,
		);
		const path = url.pathname.slice(1);
		if (path === "api/config") return Response.json(config);
		if (path === "api/rooms")
			return Response.json({ rooms: list, hidden: [], folders: [], pins: [] });
		if (path.endsWith("/messages"))
			return Response.json({ messages, more: false, cards: [] });
		if (path.endsWith("/commands")) return Response.json({ commands: [] });
		if (path === "api/tasks")
			return Response.json({ tasks, more: false, rules: [] });
		if (path === "api/tasks/status") return Response.json({ cards: [] });
		if (path.startsWith("api/spaces")) {
			const response = await server.answer(path, url.searchParams, init);
			if (response && path === "api/spaces")
				return Response.json({ ...(await response.json()), drafts });
			if (response) return response;
		}
		return Response.json({}, { status: 404 });
	}) as typeof window.fetch;
}

/** The shell around the real components in the dispatch pictures. */
export function FixtureStage({
	book,
	current,
	labels,
	children,
}: {
	book: SpacesBook;
	current: number;
	labels: string[];
	children: ReactNode;
}) {
	return (
		<ConfigContext.Provider
			value={{ title: "App", look: "vellum", panes: [], timeZone: "UTC" }}
		>
			<SpacesContext.Provider value={book}>
				<div className="app" data-steady={innerWidth >= 760 ? "wide" : "phone"}>
					<nav className="steady-nav">
						{labels.map((name, i) => (
							<a
								key={name}
								href={`#/${i}`}
								data-end={i === 4 ? "" : undefined}
								aria-current={i === current ? "page" : undefined}
							>
								<Icon
									name={
										(["rooms", "list", "notes", "space", "settings"] as const)[
											i
										] ?? "rooms"
									}
									size={18}
								/>
								{name}
							</a>
						))}
					</nav>
					<main className="steady-stage">
						<div className="steady-pane" data-shown="" data-place="full">
							{children}
						</div>
					</main>
				</div>
			</SpacesContext.Provider>
		</ConfigContext.Provider>
	);
}
