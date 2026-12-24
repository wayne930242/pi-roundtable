import type { Press } from "../../../src/space/types.ts";
import { Icon } from "../../components/icons.tsx";
import { translate as t } from "../../lib/messages.ts";
import type { OpenSpace } from "../open-space.ts";
import { canPress } from "../press.ts";
import { useSpace } from "../space-context.ts";
import type { PartView } from "./registry.tsx";

/** Presses the page does by itself, for anyone who reads it. */
const HERE: ReadonlySet<Press["do"]> = new Set(["set", "page"]);

function pressOf(space: OpenSpace, el: string): Press | undefined {
	for (const page of space.view?.def.pages ?? []) {
		const found = page.els[el]?.on?.press;
		if (found) return found;
	}
	return undefined;
}

export function ButtonPart({ el, about, label, press }: PartView<"Button">) {
	const space = useSpace();
	const does = pressOf(space, el);
	const here = does !== undefined && HERE.has(does.do);
	// A person it is shared with presses nothing that acts for the owner.
	if (!here && !space.owner) return null;
	const knight =
		does?.do === "task" ? space.view?.knights[does.agent] : undefined;
	const gone = does?.do === "task" && !knight;
	const off =
		!does ||
		gone ||
		(!here && Boolean(space.view?.archivedAt)) ||
		(does.do !== "set" && does.do !== "page" && !canPress(does.do));
	return (
		<>
			<div className="space-act">
				<Icon name={does?.do === "task" ? "people" : "rooms"} size={20} />
				<p>
					{knight ? <b>{knight}</b> : null}
					{gone ? <b>{t("This knight is gone.")}</b> : null}
					<span>{about}</span>
				</p>
			</div>
			<button
				type="button"
				className="secondary"
				disabled={off}
				onClick={press}
			>
				{label}
			</button>
		</>
	);
}
