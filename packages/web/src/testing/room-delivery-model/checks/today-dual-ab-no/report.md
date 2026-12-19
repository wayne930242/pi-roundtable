# RoomDelivery

TLC reached 14 states and 14 steps. The chart draws 12 states and 12 arrows.
The chart does not draw 2 steps that stay in one chart state.

## HostDrained breaks
The shortest path has 6 steps:
0. Both readers subscribed
1. Check both readers separately: Nothing published. A awaits access. B awaits access
2. Publish the card: Card published. A awaits access. B awaits access
3. Publish the next message: Both published. A awaits access. B awaits access
4. A can still read: Both published. A can read but has nothing. B awaits access
5. Render the card for A: Both published. A awaits rendering. B awaits access
6. Card ready for A: Both published. A has the card. B awaits access

## Rules that hold
VetoNow, LatestWins, GrantedAtSend, NoRevival, HostOrder, DeskOrder, DeskDrained
