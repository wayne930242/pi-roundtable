# RoomDelivery

TLC reached 12 states and 12 steps. The chart draws 10 states and 10 arrows.
The chart does not draw 2 steps that stay in one chart state.

## HostDrained breaks
The shortest path has 4 steps:
0. Both readers subscribed
1. Check both readers separately: Nothing published. A awaits access. B awaits access
2. Publish the card: Card published. A awaits access. B awaits access
3. Publish the next message: Both published. A awaits access. B awaits access
4. A can still read: Both published. A can read but has nothing. B awaits access

## Rules that hold
VetoNow, LatestWins, GrantedAtSend, NoRevival, HostOrder, DeskOrder, DeskDrained
