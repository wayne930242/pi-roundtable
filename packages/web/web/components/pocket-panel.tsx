import { useState } from "react";
import { translate as t } from "../lib/messages.ts";
import { PocketWall } from "./pocket-wall.tsx";

/** The notebook beside a conversation. Put away, it keeps its place and what is half written in its box. */
export default function PocketPanel({ shown }: { shown: boolean }) {
	const [opened, setOpened] = useState(shown);
	if (shown && !opened) setOpened(true);
	return opened ? (
		<aside
			className="pocket-panel"
			aria-label={t("Pocket notebook")}
			data-shown={shown || undefined}
			inert={!shown}
		>
			<PocketWall panel />
		</aside>
	) : null;
}
