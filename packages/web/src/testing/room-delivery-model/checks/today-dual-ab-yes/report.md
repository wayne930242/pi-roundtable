# RoomDelivery

TLC reached 15 states and 15 steps. The chart draws 14 states and 14 arrows.

## HostDrained breaks
The shortest path has 4 steps:
0. Both readers subscribed
1. Check both readers separately: Nothing published. A awaits access. B awaits access
2. Publish the card: Card published. A awaits access. B awaits access
3. Publish the next message: Both published. A awaits access. B awaits access
4. B can still read: Both published. A awaits access. B can read but has nothing

## Rules that hold
VetoNow, LatestWins, GrantedAtSend, NoRevival, HostOrder, DeskOrder, DeskDrained
