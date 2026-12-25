import { Suspense, useEffect, useState } from "react";
import type { ConfigView } from "../src/api-types.ts";
import { useViewportSize } from "./app-chrome.tsx";
import {
	ActionMenuHost,
	Palette,
	RoomConfirmHost,
	SheetHosts,
} from "./app-pages.ts";
import { Loading } from "./components/states.tsx";
import { Toaster } from "./components/toaster.tsx";
import { WebhookReceipts } from "./components/webhook-receipts.tsx";
import { useSelector } from "./lib/app-store.ts";
import { useConsoleKeys } from "./lib/console-keys.ts";
import { useGateReload } from "./lib/gate-reload.ts";
import { LiveContext, useLiveSource } from "./lib/live.ts";
import { useNavItems } from "./lib/nav-items.ts";
import {
	listedCoordinator,
	steadyWorkspace,
	taskWorkspace,
} from "./lib/primary-chat.ts";
import { useRoomsSync } from "./lib/rooms-sync.ts";
import { useRoute } from "./lib/router.ts";
import { sharedHome, sharedOnly } from "./lib/shared-spaces.ts";
import { SHELF } from "./lib/steady-pages.ts";
import { openCards, tabTitle, useTabUnread } from "./lib/tab-count.ts";
import { useWorkNavigation } from "./lib/work-return.ts";
import { PageShell, type ShellProps } from "./page-shell.tsx";
import type { SharedShell } from "./shared-shell.tsx";
import type { SteadyShell } from "./steady-shell.tsx";

// The task workspace's shell is a part of its own, read before the first draw where it is used: every other host does without it.
let Steady: typeof SteadyShell | undefined;
/** So is the one of a person whom a Space is shared with. */
let Shared: typeof SharedShell | undefined;
export async function loadShell(config: ConfigView): Promise<void> {
	if (steadyWorkspace(config))
		Steady = (await import("./steady-shell.tsx")).SteadyShell;
	if (sharedOnly(config))
		Shared = (await import("./shared-shell.tsx")).SharedShell;
}

/** The page once its config is in: what it knows of the visit, the shell that draws it, and what lies over every page. */
export function Console({ config }: { config: ConfigView }) {
	const live = useLiveSource();
	const route = useRoute();
	const app = config.app;
	const hasApp = app !== undefined && config.panes.includes("rooms");
	// The host opens the app on the chat list: no rail and no tab bar, and a back control on the other pages.
	const chats = hasApp && app?.home === "chats";
	// The rest of the home's styles load beside it; the shell's are in the page's stylesheet.
	useEffect(() => {
		if (chats)
			import("./lib/chats-home-style.ts").then((m) =>
				m.installChatsHomeStyle(),
			);
	}, [chats]);
	const [palette, setPalette] = useState(false);
	useViewportSize();

	// The icons a host names for its pages load once one does, and the navigation draws again with them.
	const [, setHostIcons] = useState(false);
	const namesIcon = (config.pages ?? []).some((page) => page.icon);
	useEffect(() => {
		if (namesIcon) import("./lib/host-icons.ts").then(() => setHostIcons(true));
	}, [namesIcon]);

	const forbidden = useSelector((state) => state.forbidden);
	// The steps the person owes: what the socket last said, else what the config said.
	const liveGate = useSelector((state) => state.gate);
	const owed = liveGate ?? config.gate ?? [];
	const gated = owed.length > 0;
	const tasks = taskWorkspace(config);
	const work = useWorkNavigation(
		tasks && !gated && !forbidden,
		route,
		app?.legacyNavigation,
	);
	const listing = useRoomsSync(hasApp, live.version, work?.listing);
	useGateReload(gated);
	const waiting = useSelector(openCards);
	// The notices and unread messages, counted by the tab dot's module (a chunk that loads after the first paint).
	const unread = useTabUnread();
	useEffect(() => {
		import("./lib/tab-dot.ts")
			.then((tab) => tab.startPageTabDot())
			.catch((failure: unknown) =>
				console.warn("the tab icon's dot failed to load", failure),
			);
	}, []);

	useEffect(() => {
		document.title = tabTitle(config.title, waiting + unread);
	}, [waiting, unread, config.title]);

	useConsoleKeys(hasApp, gated, work, () => setPalette((open) => !open));

	const items = useNavItems(config, hasApp, gated);

	// Behind a gate, for a person refused, or with no coordinator to open on, the shell of one page at a time stands.
	const listed = useSelector((state) => state.listed);
	const coordinator = useSelector(listedCoordinator);
	const steady =
		steadyWorkspace(config) &&
		!gated &&
		!forbidden &&
		(coordinator !== undefined || (!listed && !listing.failed));
	const shared =
		sharedOnly(config) &&
		!gated &&
		!forbidden &&
		(sharedHome(config) || route.pane === SHELF);
	// The person names this shell too: another login finds nothing of the one before.
	const person = useSelector((state) => state.principal?.id);
	const shell: ShellProps = {
		config,
		live,
		route,
		items,
		owed,
		forbidden,
		work,
		listing,
		waiting,
		openPalette: () => setPalette(true),
	};
	return (
		<LiveContext.Provider value={live}>
			{shared && Shared ? (
				<Shared key={person} {...shell} />
			) : !steady ? (
				<PageShell {...shell} />
			) : work && Steady ? (
				// The person and their grant name the shell: another login drops every page it kept.
				<Steady
					key={JSON.stringify([work.memory.owner, work.memory.generation])}
					{...shell}
					work={work}
				/>
			) : (
				<div className="app" data-home="chats">
					<main className="route">
						<Loading />
					</main>
				</div>
			)}
			<Toaster />
			{tasks && <WebhookReceipts />}
			{hasApp ? (
				<Suspense fallback={null}>
					<ActionMenuHost />
					<SheetHosts />
					<RoomConfirmHost />
					<Palette
						open={palette}
						onClose={() => setPalette(false)}
						pages={items}
					/>
				</Suspense>
			) : null}
		</LiveContext.Provider>
	);
}
