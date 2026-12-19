# RoomDelivery

TLC reached 10 states and 9 steps. The chart draws 10 states and 9 arrows.

## HostDrained breaks
The shortest path has 3 steps:
0. 甲乙均已訂閱
1. 只查核乙: 尚未發送 甲可讀未收 乙查核中
2. 發卡片: 已發卡片 甲可讀未收 乙查核中
3. 接著發訊息: 已發兩則 甲可讀未收 乙查核中

## Rules that hold
VetoNow, LatestWins, GrantedAtSend, NoRevival, HostOrder, DeskOrder, DeskDrained
