---
type: Added
packages: [core]
---
Plugin authors can declare `ManagedTool.holdRules` when several rules hold the same call.
The runtime checks each rule again before execution, including restrictions that only a later rule supplies.
Eligible calls can use the original turn's yolo mode, but a published card always needs a human decision.
