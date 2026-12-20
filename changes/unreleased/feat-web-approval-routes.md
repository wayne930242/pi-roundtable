---
type: Added
packages: [core, web]
---
With managed approvals enabled, Web clients can list the requests a person may answer, read a decision receipt, and stop a specific operation when the source permits it.
Clients that offer `roundtable.approvals.v1` receive `approvals_changed` without card contents.
The built-in push sender can include a card reference in an existing notification after it verifies the recipient’s access.
