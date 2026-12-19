# RoomDelivery

TLC reached 9 states and 8 steps. The chart draws 8 states and 7 arrows.
The chart does not draw 1 steps that stay in one chart state.

## HostDrained breaks
The shortest path has 3 steps:
0. 甲乙均已訂閱
1. 只查核乙: 尚未發送 甲可讀未收 乙查核中
2. 發卡片: 已發卡片 甲可讀未收 乙查核中
3. 接著發訊息: 已發兩則 甲可讀未收 乙查核中

## Rules that hold
VetoNow, LatestWins, GrantedAtSend, NoRevival, HostOrder, DeskOrder, DeskDrained
