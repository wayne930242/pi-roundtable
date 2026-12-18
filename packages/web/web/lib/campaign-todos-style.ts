import css from "../styles/campaign-todos.css" with { type: "text" };
import { installStyle } from "./lazy-style.ts";

export function installCampaignTodosStyle(): void {
	installStyle("campaign-todos", css);
}
