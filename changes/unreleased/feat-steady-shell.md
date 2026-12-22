---
type: Changed
packages: [web]
---
A task workspace (`appearance.openCoordinator` with `taskLedger()`) has a new shell. The conversation, the tasks and everything else are places on a bottom bar (phone) or a rail (wide screen), and each page stays open behind the others: a switch keeps its scroll position and its draft and loads nothing again. On a phone a room or a task slides over its list and follows the finger back. Hosts with `legacyNavigation`, and hosts without a task workspace, keep the shell they had.

In that shell the fixed entries switch in the header of the conversation, and yolo and long-running are one line under it, which opens a sheet that turns each off. Long names stay on one line there, and the open entry keeps its name the longest.

New look `vellum` for `appearance.look` and the look picker: ink blue with one gold, serif headings and filled shapes, in light and dark. A look a device picked under another host look does not hide a host that now uses `vellum`.
