import moreCss from "../styles/steady-more.css" with { type: "text" };
import css from "../styles/steady-shell.css" with { type: "text" };
import { installStyle } from "./lazy-style.ts";

/** The look that the steady shells share: the places, the panes and the page behind More. */
export function installSteadyStyle(): void {
	installStyle("steady-shell", css);
	installStyle("steady-more", moreCss);
}
