import css from "../styles/campaign-history.css" with { type: "text" };
import { installStyle } from "./lazy-style.ts";

export function installCampaignHistoryStyle(): void {
	installStyle("campaign-history", css);
}
