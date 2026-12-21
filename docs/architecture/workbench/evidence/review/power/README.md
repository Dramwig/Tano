# A3 · 旧版档案迁移和虚拟机断电

2026-12-21，工作树基于 `9eff787f1ba100160bee59317b32921e0fe3fb61`，含未提交改动。Windows 运行 Chromium，WSL Ubuntu 24.04 运行无网络 QEMU 8.2.2 TCG 客体。仅使用空白临时磁盘。宿主、用户磁盘与工作区没有断电或卸载。

|原始记录|断电次数|重启已提交|回到原状态后重试|最终一致|
|---|---:|---:|---:|---:|
|[355 双档案](run355.jsonl)|32|18|14|32|
|[356 双档案复跑](pair356.jsonl)|32|18|14|32|
|[356 旧 dev](dev356.jsonl)|84|35|49|84|
|[356 旧 stable](stable356.jsonl)|60|25|35|60|

合计 208 次，含双档案的 32 次重复。12 个升级场景有相同输出的情况，不能按 12 份不同内容统计。各轮首行给出 QEMU 版本、内核、模块、运行器、存储源码、合成测试源码、依赖锁及客体程序的 SHA-256。第 355 轮早于增加旧版输入；现有运行器已复跑相同矩阵。

## 浏览器输入

使用 0.22.1 归档 `ae15595881ee407774c9ceb03a9c978082dbd98a`。旧 dev 入口沿用此前固定值。旧 stable 本次由相同源树在 apps/client 运行 Vite 7.3.6 build，未设置开发频道。入口与 C0 当时构建不同，2026-12-21 对两份带提交标识的 tar 共 4113 + 51 个文件逐个比对，差异 0。检查打包后的 env，stable 只有 DEV 为 false，dev 另有 VITE_TANO_CHANNEL 为 dev。本次结果不覆盖 C0 速度基线。

新端运行 `node scripts/bench/composition-desktop-build.mjs --plain --revision=power356`。依次以两个旧版目录作为 OLD、产出的 plain-power356 作为 NEW，运行下列命令。导出来自临时站点，只含测试档案和构建标识。

```text
node scripts/bench/composition-upgrade.mjs OLD NEW --profiles=OUTPUT.json
node scripts/bench/composition/upgrade-session.mjs OLD NEW --race --interrupt --legacy-edit
```

[dev](dev.json) 301/301，[stable](stable.json) 215/215。每组 43 个选择，覆盖已有会话、空偏好、手动开关、沙箱禁用和执行域变化，dev 另测明确关闭和开启。[dev 会话](session-dev.jsonl)和 [stable 会话](session-stable.jsonl)覆盖中英文旧稿、标识与重开 4 组，双窗口竞争 4 组，晚到修改 8 组，渲染器崩溃 8 次。测试脚本根据已知构建点选旧执行服务选项。

## 断电方法与判据

[运行器](../../../../../../scripts/bench/composition/power-loss/run.py)提取 [Store](../../../../../../crates/tano-native/src/profiles/mod.rs) 至 Tauri 选择入口之前的存储代码，移除 Tauri 导入并插入检查点，附加[客体断言](../../../../../../scripts/bench/composition/power-loss/guest.rs)。需要 Linux x86_64、Rust 离线依赖、静态 busybox、cpio、mkfs.ext4、QEMU、可加载 virtio_blk 的内核和匹配驱动。实测内核为 WSL 6.6.87.2。以下从仓库根运行，KERNEL 和 DRIVER 替换为对应文件，本地解包的 QEMU 另传 --bios 和 --roms。

```text
python3 scripts/bench/composition/power-loss/run.py --kernel KERNEL --module DRIVER --jobs 3
python3 scripts/bench/composition/power-loss/run.py --kernel KERNEL --module DRIVER --jobs 3 --profiles docs/architecture/workbench/evidence/review/power/dev.json
python3 scripts/bench/composition/power-loss/run.py --kernel KERNEL --module DRIVER --jobs 3 --profiles docs/architecture/workbench/evidence/review/power/stable.json
node scripts/bench/composition/power-loss/audit.mjs
```

每例创建 64 MiB ext4 裸盘，cache=none。双档案按首次、更新各 16 个点，升级档案按输入顺序每组 12 个点。依次为不可变版本、current、第一镜像、可选第二镜像，每个文件覆盖临时文件同步前、替换前、替换后和目录同步调用后。串口到达指定位置后只终止写入虚拟机进程。宿主读取超级块确认日志需要恢复，重新启动独立客体挂载同盘，核对编号、指针、旧版、启用状态、内容、镜像和新开实例。正常卸载后再次核对日志标志。

组内 0–5 必须回到原状态，6 允许任一完整状态，7 及以后必须已提交。所有位置 6 本次均回到原状态。未提交时按原基准重试，已提交时校验读取，最后重放过期条件写必须失败。[独立程序](../../../../../../scripts/bench/composition/power-loss/audit.mjs)只用 Node 标准库复核记录顺序、提交区间、旧清单与新档案 516 项、会话标识、源码和结果摘要，见[输出](audit.json)。程序核账不能认证原始日志来源。

这些实验覆盖 Linux 客体断电和 ext4 日志恢复。浏览器到原生使用相同序列化档案分段验证。未同时切断 WebView2 和 NTFS，也未覆盖物理介质失电、缓存故障、目录同步返回错误及存量远程连接在线升级。没有据此宣称跨存储原子提交。

## 第 363 轮 · 取消切换与拒绝后恢复

以相同 OLD 和 NEW 运行 `node scripts/bench/composition-upgrade.mjs OLD NEW --cancel-switch`。两端均为隔离的 Chromium 站点。使用 Playwright 操作组合面板和可信确认页，遇到可选沙箱授权只按 Escape 拒绝。[12 条记录](switch363.jsonl)的 initial 与前述两套浏览器实际迁移输出逐项匹配。

1. dev 和 stable 的已有会话先尝试直接复制。初次调试时启动授权尚在等待，复制报告有并发操作。随后显式处理所有弹出的审批框。两次正式运行在拒绝后均显示未授权，档案头和正文不变。可能留下不可变的暂存内容，未将其判作提交。
2. 在 12 个样本中，先在界面手动关闭文件夹首页和中文输入优化，保存为第二版。通过管理面板复制为第三版，验证完整升级快照，在副本中手动关掉关系图谱保存为第四版。原档案仍保留图谱启用。
3. 选择切回原档案，在确认时取消。核对副本仍选中，刷新页面后再次确认。三次对比所有该发行版档案键值，按键排序计算 states 中的 SHA-256。最后重新选择并确认，第五版回到原档案，校验父指针、两份档案内容与正文。
4. 初次记录将多段模块名截短为 tano.editor。已修正采集并完整重跑 12 组，最终记录只列实际弹窗中的完整标识。拒绝次数受启动审批时序影响。未自动同意任何授权。

[独立程序核对](audit.json)包含样本顺序、迁移指针、取消前后与刷新后的摘要、版本序列和回滚。结合[桌面提交冲突和恢复](../../native/a3-recovery.md)和[切换后的文件保护](../../native/a7/a7.md)，A3 在上述分段测试范围内通过。没有将旧版用户远端会话、物理断电或 WebView2 与原生同时失电列为已测。
