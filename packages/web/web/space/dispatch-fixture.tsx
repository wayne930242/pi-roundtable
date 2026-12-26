import type { ReactNode } from "react";
import { Icon } from "../components/icons.tsx";
import { ConfigContext } from "../lib/config.ts";
import "../lib/space-icons.ts";
import { SpacesContext } from "../lib/space-live.ts";
import type { SpacesBook } from "./book.ts";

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
