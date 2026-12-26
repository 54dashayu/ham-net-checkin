# 数字 DMR ID 监听显示修复

适用基线：V1.04.03，codex/v1.04.02-location-upgrade。

问题原因：标准呼号提取器只接受含字母的呼号，使纯数字 DMR ID 变成空字符串，在 FMO 实时和历史候选处理中被过滤。HAMBOX 还额外过滤纯数字；BM 数据仅有 SourceID 时缺少显示兜底。

修复行为：纯数字 ID 保留为监听身份，支持全角数字及已识别的设备前后缀。FMO 保留原始显示文本；进入填写区时沿用既有规范化与模式匹配流程。BM 在没有可用呼号或名称呼号时使用 SourceID，兼容 sourceId。数字 ID 不作为 APRS 呼号发起查询；正常呼号提取及已有记录、配置、授权存储格式不变。

验证：21 项自动测试通过，包含真实候选适配函数、FMO 数字 ID 开始/结束事件、BM SourceID 兜底、既有呼号与设备标记、APRS 数字身份排除、序号和导出设置回归。生产前端构建通过。

范围：源码修复。本次未替换公开安装包、部署网页或切换正式 OTA 清单。桌面与网页均使用该共享前端，后续应以新版本重新构建和发布，不能覆盖既有 V1.04.03 安装包。

## 桌面版 RadioID 本地匹配（后续源码变更）

Mac、Windows 桌面程序启动时先读系统缓存目录下的
`net.bh1jss.ham-checkin.webview/dmr-v1.dat`，再向 RadioID 的
[DMR ID 数据文件](https://radioid.net/static/dmrid.dat) 发送带 ETag 的条件请求。
首次成功下载前、网络不可用且无缓存、未收录时均保留数字 ID。
更新失败会沿用旧库。可在“关于”查看条数及状态。退出程序并移走该缓存文件，
下次联网启动会重新下载。此文件与点名记录、配置、共享资料库授权分开。

仅对数字身份在本机匹配。监听列表、备选区显示匹配呼号并附原 ID，
双击按呼号录入。缓存更新不会改写已保存记录或正在编辑的表单。
本地查询接口只返回当前批次的匹配结果，不在公网提供数据文件。
公开网页版无此本地服务。发布前应核对 [RadioID 使用规则](https://radioid.net/api/)，
不在仓库、安装包或下载站分发该库。

验证命令：
`node --test`、`npm run build`、`cargo test --locked --manifest-path src-tauri/Cargo.toml --lib`。
另用 `cargo test --locked --manifest-path src-tauri/Cargo.toml --lib live_refresh -- --ignored --nocapture`
在临时目录测试真实下载、条件刷新和模拟断网重载。
