// The page that a plan is tried on, in the sealed browser alone: the very parts of the real page,
// over a receiver of its own in the place of the server. It is built into `dist/check/`, which no
// host serves.
import "../../../src/space/jitless.ts";

import { createRoot } from "react-dom/client";
import type { ConfigView } from "../../../src/api-types.ts";
import { PAGE_LOOKS } from "../../../src/page-colors.ts";
import type { CheckSpace } from "../../../src/space/check/types.ts";
import { ConfigContext } from "../../lib/config.ts";
import { initLook } from "../../lib/look.ts";
import { loadBuiltInMessages, setPresentation } from "../../lib/messages.ts";
import { signInForNotes } from "../../lib/pocket-device.ts";
import { SpacesContext } from "../../lib/space-live.ts";
import { installSteadyStyle } from "../../lib/steady-style.ts";
import { initTheme } from "../../lib/theme.ts";
import { SpacesBook } from "../book.ts";
import { OpenSpace } from "../open-space.ts";
import { SpaceView } from "../space-view.tsx";
import { watchPage } from "./page.ts";
import { CheckServer } from "./server.ts";

/** The Spaces of a login that is nobody's, over the receiver. */
class CheckBook extends SpacesBook {
	readonly #space: OpenSpace;
	constructor(
		override readonly server: CheckServer,
		id: string,
	) {
		super({ owner: "check" });
		this.#space = new OpenSpace(id, {
			server,
			device: this.device,
			ended: this.ended,
		});
	}
	override space(): OpenSpace {
		return this.#space;
	}
}

async function start(root: HTMLElement): Promise<void> {
	initTheme();
	installSteadyStyle();
	const told: CheckSpace = await (await fetch("job.json")).json();
	const { id, name, page, locale, look } = told;
	document.documentElement.lang = locale ?? "en";
	initLook(PAGE_LOOKS.find((one) => one === look));
	await loadBuiltInMessages(locale);
	const config: ConfigView = {
		title: name,
		panes: [],
		timeZone: "UTC",
		...(locale !== undefined && { locale }),
	};
	setPresentation(config);
	signInForNotes("check");
	const empty = new URLSearchParams(location.search).get("data") === "empty";
	const server = new CheckServer(told, empty);
	const book = new CheckBook(server, id);
	const space = book.space();
	await space.load();
	space.turn(page);
	Object.assign(globalThis, { check: watchPage(space, server, told) });
	const wide = matchMedia("(min-width: 1024px)").matches;
	createRoot(root).render(
		<ConfigContext.Provider value={config}>
			<SpacesContext.Provider value={book}>
				<div className="app" data-steady={wide ? "wide" : "phone"}>
					<main className="route steady-stage">
						<div className="steady-pane" data-place="full" data-shown="">
							<SpaceView id={id} />
						</div>
					</main>
				</div>
			</SpacesContext.Provider>
		</ConfigContext.Provider>,
	);
}

const root = document.getElementById("root");
if (root) void start(root);
