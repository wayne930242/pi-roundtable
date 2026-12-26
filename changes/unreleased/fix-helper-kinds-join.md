---
type: Fixed
packages: [core, web]
---
A room handoff can no longer reach the Space Builder through a schedule, a delegated task or a poll.
The Builder’s report now follows the same privacy rules as `space_read`. Room cards show only its progress.
Running hosts check for abandoned helper jobs once a minute. A slow first start now asks you to try again instead of promising a report.
Stop all 0.66.1 hosts before upgrading and finish or dismiss pending approvals before rolling back: an older host cannot list approvals while one carries the new handoff mark.
