import css from "../styles/note-card.css" with { type: "text" };
import { installStyle } from "./lazy-style.ts";
import { installPocketStyle } from "./pocket-style.ts";

/** The look of a note in a conversation, on the papers of the notebook. */
export const installNoteStyle = (): void => {
	installPocketStyle();
	installStyle("note-card", css);
};
