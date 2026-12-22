import type { ReactNode } from "react";
import { BOARD, INDEX } from "../lib/steady-pages.ts";
import { SteadyPane } from "./steady-pane.tsx";

/** The task board as two pages of the steady shell: the list, and over or beside it what is open from it. */
export function BoardPanes(props: {
	index: boolean;
	detail: boolean;
	phone: boolean;
	list: ReactNode;
	open: ReactNode;
}) {
	return (
		<>
			<SteadyPane id={INDEX} place="column" shown={props.index} follows>
				{props.list}
			</SteadyPane>
			<SteadyPane id={BOARD} place="main" detail shown={props.detail} follows>
				{props.open}
			</SteadyPane>
		</>
	);
}
