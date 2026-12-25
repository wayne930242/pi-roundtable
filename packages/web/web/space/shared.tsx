import { type ReactNode, useEffect, useState } from "react";
import { Icon } from "../components/icons.tsx";
import "../lib/layout-icons.ts";
import { translate as t } from "../lib/messages.ts";
import { OutOfReach, PocketServer } from "../lib/pocket-server.ts";
import type { SpacesBook } from "./book.ts";
import { Device } from "./device.ts";
import { OpenSpace } from "./open-space.ts";
import { useFollow } from "./space-context.ts";

/** Asks for what someone a Space is shared with gets of it, and sends nothing. */
class SeenServer extends PocketServer {
	constructor(
		owner: string,
		private readonly space: string,
	) {
		super(owner);
	}
	override async ask<T>(
		path: string,
		{ method = "GET" }: { method?: string; body?: unknown } = {},
	): Promise<T> {
		const own = `spaces/${this.space}`;
		if (method !== "GET" || !path.startsWith(own)) throw new OutOfReach();
		return super.ask<T>(`${own}/seen${path.slice(own.length)}`);
	}
}

/** Nothing that is typed while looking stays anywhere. */
class NoDevice extends Device {
	override get(): unknown {
		return undefined;
	}
	override put(): void {}
	override gone(): boolean {
		return false;
	}
	override names(): string[] {
		return [];
	}
}

/** A Space as the server draws it for someone else. It is of the sheet it was opened from, and not of the book. */
class SeenSpace extends OpenSpace {
	override readonly preview = true;
	constructor(
		id: string,
		{ owner }: SpacesBook,
		private readonly over = new AbortController(),
	) {
		super(id, {
			server: new SeenServer(owner, id),
			device: new NoDevice(owner),
			ended: over.signal,
		});
	}
	close(): void {
		this.over.abort();
	}
}

/** The Space as this person sees it, with the way back to his own. */
export function AsSeen({
	book,
	space,
	person,
	onBack,
	children,
}: {
	book: SpacesBook;
	space: OpenSpace;
	person: string;
	onBack(): void;
	children(seen: OpenSpace): ReactNode;
}) {
	const [seen, setSeen] = useState<SeenSpace>();
	const { id } = space;
	// biome-ignore lint/correctness/useExhaustiveDependencies: it begins at the page he is at, and turns by itself after that
	useEffect(() => {
		const next = new SeenSpace(id, book);
		if (space.page) next.turn(space.page.id);
		setSeen(next);
		return () => next.close();
	}, [book, id]);
	const rev = space.view?.rev;
	// biome-ignore lint/correctness/useExhaustiveDependencies: another state of the Space asks for another reading
	useEffect(() => {
		void seen?.load();
	}, [seen, rev]);
	return (
		<>
			<div className="space-strip space-seen" role="status">
				<Icon name="eye" size={18} />
				<p>{t("As {name} sees it", { name: person })}</p>
				<button type="button" className="secondary" onClick={onBack}>
					{t("Back to mine")}
				</button>
			</div>
			{seen ? <Followed seen={seen}>{children}</Followed> : null}
		</>
	);
}
function Followed({
	seen,
	children,
}: {
	seen: OpenSpace;
	children(seen: OpenSpace): ReactNode;
}) {
	return children(useFollow(seen));
}
