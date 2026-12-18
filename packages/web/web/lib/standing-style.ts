import css from "../styles/standing-proposal.css" with { type: "text" };
import { installStyle } from "./lazy-style.ts";

export function installStandingStyle() {
	installStyle("standing-proposal", css);
}
