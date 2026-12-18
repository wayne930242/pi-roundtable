import css from "../styles/task-workspace.css" with { type: "text" };
import { installStyle } from "./lazy-style.ts";

export function installTaskWorkspaceStyle(): void {
	installStyle("task-workspace", css);
}
