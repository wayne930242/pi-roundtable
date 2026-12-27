import css from "../styles/pocket.css" with { type: "text" };
import knightCss from "../styles/pocket-knight.css" with { type: "text" };
import vaultCss from "../styles/vault-note.css" with { type: "text" };
import { installStyle } from "./lazy-style.ts";

/** The papers' look, for the wall, the open note and a task's way back to its note. */
export const installPocketStyle = (): void => {
	installStyle("pocket", css);
	installStyle("pocket-knight", knightCss);
	installStyle("vault-note", vaultCss);
};
