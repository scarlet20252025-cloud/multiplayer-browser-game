# 羽毛球确认窗口测试

原版按 60 Hz 推进。每一帧立即发送，未确认帧达到上限才等待。3 帧约能容纳 50 ms，5 帧约 83 ms。确认时间包括传输、浏览器排队、执行和回包。上限增加不会强制每次延迟 5 帧，但慢端持续落后时可能多排 2 帧。

运行 node scripts/benchmark-badminton-lead.mjs，使用实际服务端调度，两个模拟端分别延迟 12 ms 和指定时间确认。见 badminton-lead-benchmark.json。延迟 59 ms 时 40.12 → 59.96 逻辑帧/秒，76 ms 时 32.75 → 53.65，25 ms 时均为 59.96。这是受控实验，不能当作玩家真实显示帧率。

仅改变 badminton-two 的 package.maxFrameLead。发布清单 local/external-release-T55aOd，原始 SWF 和播放器不变。双端 welcome 都必须报告 5。低画质会改变校验，Canvas 2D 在不同浏览器第一帧校验就不同，均未采用。单独启动无调试器的本机 Firefox 162 无头进程，原画质 180 次同步 step 平均 12.24 ms、P95 20 ms。自动化环境的 Firefox 明显慢于独立进程，机器负载、显卡驱动和后台限速仍会影响结果。

局域网记录见 badminton-lead5-lan.json。重新部署时先确认无 playing、starting 或保留席位的房间，再重启相应大厅，勿仅按 connected 判断。用 scripts/verify-retro-lockstep-room.mjs --game badminton-two --direct --private-root 构建目录 --origin 入口 验证。
