import css from "../styles/pocket.css" with { type: "text" };
import { installStyle } from "./lazy-style.ts";

/** The papers' look, for the wall, the open note and a task's way back to its note. */
export const installPocketStyle = (): void => installStyle("pocket", css);
