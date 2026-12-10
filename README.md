# 瞬影反应辅助 (PBZReflexQTE)

一款为《影之刃零》（*Phantom Blade Zero*）从零独立编写的轻量级战斗辅助 Mod，基于 `PBZModsMenu` 运行。

- **GitHub 开源仓库**：https://github.com/toBeYoungD/PBZReflexQTE
- **最新发布包下载**：https://github.com/toBeYoungD/PBZReflexQTE/releases
- **问题反馈 / 建议（Issues）**：https://github.com/toBeYoungD/PBZReflexQTE/issues

> **免责声明**：本项目为完全独立编写的非商业开源 Mod，仅在游戏运行时通过脚本读取与调节战斗参数，不包含任何游戏本体美术、音频、模型或第三方 Mod 文件。仅供单机体验使用，安装任何 Mod 前建议备份存档。

---

## 更新日志

### v1.0.4（性能优化与友军过滤修复）
- 重构热路径性能：改为事件驱动的 `PerfectDodge` 监听（`WaitGameplayEventToActor`）、缓存 `GlobalConfig_Combat_*` 与招式时间轴规格（`timelineSpecCache`）、优先使用零拷贝 `GetRef()` 读取技能数组、交错拉宽 `10s` 全量扫描周期并在 `PBZModsMenu` 注册后停止周期性磁盘读盘，实机稳态主循环平均耗时降至 `~0.07–0.2ms`。
- 消除稳态每帧 `GetPathName`/`GetName` 字符串分配：在 `main.js`、`lib/defense.js` 与 `lib/scanner.js` 中对未变更的 `world`、`player` 与敌对单位增加引用快速路径与元数据缓存。
- 修复 `BP_Monster_HuaShan_NpcHelper_*` 等友军助战 NPC 的蓝光攻击绕过 `FilterAllies` 友军过滤导致误触发时缓的问题。
- 扩展自动化门禁回归测试至 44/44 全部通过。

### v1.0.3（实机 FLGAActionEvent 结构体、时钟追踪与 Slomo 修复）
- 修复真机 UE5 `LGATimeline.Actions` 实为 `FLGAActionEvent` 结构体数组的问题：解包内部的 `Action` (`ULGAAction`) 对象并读写外层结构体 `StartTime`/`Duration`，彻底解决实机敌人招式扫描、防御帧扩展与全武器切武无敌修正无法命中的问题。
- 修复实机 `LGATimeline` 无 `CurrentTime` 字段及 `NiagaraSystem` 为 `UObject` 的问题：基于世界游戏时钟追踪敌人活跃技能已播放时长，并安全解析粒子资产名/路径。
- 适配实机 `SlomoWorldSubsystem.StopSlomo` 释放接口，并在 `ApplySlomo` 未改变全局时间膨胀时自动回退至 `GameplayStatics.SetGlobalTimeDilation`，同时构造原生 `UE.Key` / `UE.GameplayTag` 结构体。
- 修复实机防御配置与完美闪避强化路径（`GlobalConfig_Combat_*` / `GE_PerfectDash` / `IA_Dodge`），将 `DarkLeadMs` 默认提前量调整为 `100ms`，并将设置文件名改为 `PBZReflexQTE.txt` 以解决 `EasyCsv.LoadStringFromLocalFile` 无法回读 `.ini` 导致的「尚未保存：无法写入设置文件」问题。

### v1.0.2（真机 UE5 Proxy 与 GAS 容器兼容修复）
- 修复实机 Puerts 运行时 `UE` Proxy 在访问未注册属性时抛出 `can not find type:...` 异常中断 `step()` 循环的严重问题（全面改用 `safeUEType` / `safeStaticClass` 安全封装，并在离线单元测试引入严格 Proxy 模拟防回归）。
- 修复真机 UE5 `UAbilitySystemComponent.ActivatableAbilities.Items` 及 `NonReplicatedInstances` / `ReplicatedInstances` 容器遍历，确保实机敌人红/蓝/黑光招式扫描、玩家切武/格挡提前退出与全武器切武无敌修正稳定触发。

### v1.0.1（开箱即用优化）
- 修复部分系统环境下（如游戏安装在 `C:\Program Files (x86)\Steam\` 受 UAC 保护时）F9 菜单右侧出现「尚未保存：无法写入设置文件」提示的问题：现默认通过 `PBZModsMenu` 的 `store: "saved"` 机制，将配置自动保存至用户本地可写目录 `%LOCALAPPDATA%\ProjectPBZ\Saved\PBZModsMenu\Settings\PBZReflexQTE.txt`。
- 发布包精简为单文件夹开箱即用结构，直接解压合并至游戏根目录即可生效，旧版 `~mods\PBZReflexQTE.txt` 也会自动迁移读取。

---

## 核心特性

1. **红 / 蓝 / 黑光原生时缓系统**
   - 调用游戏原生 `SlomoWorldSubsystem` 通道（`"PBZReflexQTE.Slow"`）进行时间膨胀，避免与引擎每帧速度复位对抗导致的掉帧与卡顿；不支持时自动回退至全局时间膨胀。
   - **黑光独立提前量**：红/蓝光默认判定前 `150ms` 起手，**黑光独立使用 `DarkLeadMs`（默认 `100ms`）**，兼顾黑光闪避反应时间与切武反击无敌窗衔接。
   - 三色可独立配置时缓倍率（`Off`, `0.2` ~ `0.8`）与每次招式的独立触发几率（`0%` ~ `100%`）。
2. **双通道瞬间解除时缓（QTE 流畅衔接）**
   - `Smart` 智能双通道同时监测：
     1. 防御、闪避、切换武器、攻击相关按键/手柄输入的按下边沿（捕获起手基线，长按奔跑不会误触发）；
     2. 玩家 GAS 防御/反击/闪避/切武技能（`*_SWT*`、`*GuardPoint*`、`*Deflect*`、`*Dodge*` 等）启动瞬间立刻解除时缓，确保反击手感流畅连贯。
3. **三层屏幕边缘色光提示（无遮挡弹窗）**
   - 时缓期间仅在屏幕四周渲染轻量级三层渐层色光（红 / 蓝 / 暗紫），无任何遮挡视野的文字或按键弹窗。
4. **友军过滤与读档安全恢复**
   - 开启 `FilterAllies` 后自动忽略同行 NPC / 友军单位动作时间轴。
   - 切图或同一地图快速读档（检测游戏时钟回退）时，立即解除时缓、收起边缘色光并重置状态。
5. **可配置的完美防御宽容度与鬼步安全桥接**
   - F9 菜单内置 `ParryWindow`（格挡宽容度）、`EvadeWindow`（闪避宽容度）与 `SpamGuardCd`（连续格挡惩罚冷却），支持 `Always`（常驻）或 `SlowMoOnly`（仅险招时缓期 + `1.2s` 宽限期）。
   - 鬼步衔接修正（`PerfectEvadeAssist`）严格避让一切正在进行的切换武器反击与架势招式（`*_SWT*`、`*GuardPoint*`），绝不打断反击动作。
6. **全武器切武反击演出无敌修正（`SwitchCounterInvuln`）**
   - 通用扫描玩家所有 `*_SWT*` 切武反击时间轴：
     - 自动桥接连续无敌帧之间 `<60ms` 的毫秒级缝隙；
     - 在含 `GAA_InSpecialPerform_C` 的时间轴中，将长段演出期无敌窗口及配对标签覆盖到动作结束；
     - **严格保留起手 GP 窗口原始时长与 `GAA_InSpecialPerform_C` 本身**，保留黑魔伤 `凝气于刃` 等武器固有机制。

---

## 前置依赖与开箱即用安装

### 前置依赖
- **Mods Menu (`PBZModsMenu` 0.5.1+)**（请确保已安装并可正常按 F9 打开菜单）。

### 手动安装（一键解压即用）
1. 关闭游戏。
2. 前往 [Releases](https://github.com/toBeYoungD/PBZReflexQTE/releases) 下载 `PBZReflexQTE-1.0.4.zip` 并解压。
3. 将压缩包内的 `ProjectPBZ` 文件夹整体复制到游戏根目录（例如 `C:\Program Files (x86)\Steam\steamapps\common\PBZ\`），合并后存在：
   - `ProjectPBZ\Content\JavaScript\PBZModsMenu\Mods\PBZReflexQTE\main.js`（及 `lib\*.js`）
4. 启动游戏，按 **F9 → Mods Menu → 瞬影反应辅助（Reflex QTE Assist）** 即可实时调节并自动保存到本地目录，无需手动复制配置文件！

### Vortex 安装
1. 在 Vortex 中选择 *Phantom Blade Zero*。
2. 将 `PBZReflexQTE-1.0.4.zip` 拖入 Mods 列表安装、启用并点击 Deploy。

### 卸载方法
关闭游戏后删除 `ProjectPBZ\Content\JavaScript\PBZModsMenu\Mods\PBZReflexQTE\` 即可（若曾修改并保存配置，可选删 `%LOCALAPPDATA%\ProjectPBZ\Saved\PBZModsMenu\Settings\PBZReflexQTE.txt`）。

---

## 开源协议与二次开发说明 (License & Derivative Works)

本项目代码基于 **MIT License** 开源（详见 [LICENSE](LICENSE) 与 [NOTICE](NOTICE)）：
- 欢迎任何开发者 Fork、修改、二次开发或集成优化本 Mod！
- **唯一必须遵守的规范**：凡基于本项目代码继续开发、修改或再分发的衍生项目/仓库/发布包，**必须完整保留本项目的 `LICENSE` 与 `NOTICE` 文件，并在说明或致谢中明确标注「基于 `toBeYoungD/PBZReflexQTE`（https://github.com/toBeYoungD/PBZReflexQTE ）二次开发」**。
- 如果在使用中遇到问题或发现某把武器的切武动作仍可优化，欢迎直接前往 [Issues](https://github.com/toBeYoungD/PBZReflexQTE/issues) 提交反馈！
