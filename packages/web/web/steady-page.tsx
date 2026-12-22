import { useLayoutEffect, useRef } from "react";
import { barTitle } from "./app-chrome.tsx";
import { HostRoomPage, RoomPage } from "./app-pages.ts";
import { Loading } from "./components/states.tsx";
import { WorkBack } from "./components/work-back.tsx";
import { moreLabel } from "./lib/more-label.ts";
import type { KeptPage } from "./lib/steady-pages.ts";
import type { ShellProps } from "./page-shell.tsx";
import { PaneBody } from "./pane-body.tsx";

export const waitingPage = (
	<div className="page">
		<Loading />
	</div>
);

/** The page a route names, inside its pane: with the way back over it, where it has none of its own. */
export function PageBody({
	page: { route },
	shell,
	phone,
}: {
	page: KeptPage;
	shell: ShellProps;
	phone: boolean;
}) {
	const { config, items, listing, openPalette } = shell;
	const { pane, key } = route;
	const body = useRef<HTMLDivElement>(null);
	const files = pane === "workspace";
	// Another folder or file starts at its top; a page only shown again stays where it was.
	// biome-ignore lint/correctness/useExhaustiveDependencies: the place changing is the trigger
	useLayoutEffect(() => {
		if (files) body.current?.scrollTo(0, 0);
	}, [files, key]);
	if (pane === "room" && key) {
		const host = (config.kinds ?? []).some((kind) =>
			key.startsWith(`${config.app?.surface}:${kind.kind}.`),
		);
		return host ? <HostRoomPage roomKey={key} /> : <RoomPage roomKey={key} />;
	}
	const current = pane === "p" || pane === "more" ? `${pane}/${key}` : pane;
	const hostTitle =
		pane === "p"
			? config.pages?.find(
					(page) => page.id === key && page.place === "settings",
				)?.label
			: undefined;
	return (
		<>
			{pane === "agent" && key ? null : (
				<header className="topbar" data-work="">
					<WorkBack
						board={pane === "rooms" || pane === "table"}
						fresh={listing.fresh}
					/>
					<h1>
						{hostTitle ??
							moreLabel(current, barTitle(pane, items, current, config.title))}
					</h1>
				</header>
			)}
			<div
				ref={body}
				className="steady-body"
				data-fill={
					pane === "agent" ||
					(files && (!phone || /[^:/]$/.test(key ?? ""))) ||
					undefined
				}
			>
				<PaneBody
					config={config}
					pane={pane}
					routeKey={key}
					forbidden={false}
					gateShown={false}
					owed={[]}
					wide={false}
					moreItems={items}
					openPalette={openPalette}
				/>
			</div>
		</>
	);
}
