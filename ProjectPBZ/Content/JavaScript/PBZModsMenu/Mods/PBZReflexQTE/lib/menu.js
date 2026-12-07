"use strict";

/**
 * Original F9 Mods Menu descriptor and registration helper for PBZReflexQTE.
 * Conforms strictly to PBZModsMenu API 5 validation rules while keeping all
 * headings, labels, keys, and descriptions original.
 */

const { CONFIG_FILENAME, RATE_CHOICES, RELEASE_POLICIES, SCOPE_CHOICES, WINDOW_CHOICES, SPAM_CD_CHOICES } = require("./config");

const MOD_ID = "PBZReflexQTE";
const MOD_VERSION = "1.0.3";

function t(zhHans, zhHant, en) {
    return {
        "zh-Hans": zhHans,
        "zh-Hant": zhHant,
        en
    };
}

function buildRateOptions() {
    return RATE_CHOICES.map((val) => val === "Off"
        ? { value: "Off", label: t("禁用", "停用", "Off") }
        : { value: val, label: t(val + "x", val + "x", val + "x") });
}

function buildWindowOptions() {
    return WINDOW_CHOICES.map((val) => {
        if (val === "Off") return { value: "Off", label: t("原版默认", "原版預設", "Stock") };
        if (val === "Always") return { value: "Always", label: t("恒定触发", "恆定觸發", "Always") };
        return { value: val, label: t(val + " 倍宽容", val + " 倍寬容", val + "x Window") };
    });
}

function buildSpamCdOptions() {
    return SPAM_CD_CHOICES.map((val) => {
        if (val === "Game") return { value: "Game", label: t("跟随游戏", "跟隨遊戲", "Game Default") };
        if (val === "Off") return { value: "Off", label: t("无惩罚冷却", "無懲罰冷卻", "No Cooldown") };
        return { value: val, label: t(val + " 秒", val + " 秒", val + "s") };
    });
}

function buildMenuDescriptor(onValuesUpdated) {
    const rateOptions = buildRateOptions();
    const windowOptions = buildWindowOptions();
    const spamOptions = buildSpamCdOptions();

    return {
        id: MOD_ID,
        title: t("瞬影反应辅助", "瞬影反應輔助", "Reflex QTE Assist"),
        description: t(
            "针对高危红/蓝/黑光招式提供原生时缓反应辅助、边缘光晕提示、响应即切回原速，以及防御窗口与切武反击保护。",
            "針對高危紅/藍/黑光招式提供原生時緩反應輔助、邊緣光暈提示、響應即切回原速，以及防禦窗口與切武反擊保護。",
            "Native combat slow-motion for danger alerts with edge vignette cues, instant counter release, defense window tuning, and switch-counter guard."
        ),
        version: MOD_VERSION,
        file: CONFIG_FILENAME,
        store: "saved",
        onChange: (values) => {
            if (typeof onValuesUpdated === "function") onValuesUpdated(values);
        },
        settings: [
            {
                type: "heading",
                id: "timing_group",
                label: t("时缓节奏与触发时机", "時緩節奏與觸發時機", "Slow-Mo Timing & Triggers"),
                help: t(
                    "分别控制红光、蓝光、黑光的时缓倍率、触发几率以及判定提前量。",
                    "分別控制紅光、藍光、黑光的時緩倍率、觸發機率以及判定提前量。",
                    "Configure per-alert time dilation, trigger probability, and timing lead before impact."
                )
            },
            {
                key: "RedRate",
                type: "choice",
                options: rateOptions,
                default: "0.2",
                apply: "now",
                label: t("红光攻击时缓倍率", "紅光攻擊時緩倍率", "Red Alert Time Scale"),
                help: t(
                    "敌人施放红光招式时的时间流速比例，数值越小动作越慢（推荐 0.2x）。",
                    "敵人施放紅光招式時的時間流速比例，數值越小動作越慢（推薦 0.2x）。",
                    "Global time dilation factor during red danger attacks (0.2x recommended). Lower values slow combat further."
                )
            },
            {
                key: "BlueRate",
                type: "choice",
                options: rateOptions,
                default: "0.2",
                apply: "now",
                label: t("蓝光攻击时缓倍率", "藍光攻擊時緩倍率", "Blue Alert Time Scale"),
                help: t(
                    "敌人施放蓝光招式时的时间流速比例（推荐 0.2x），设为禁用则不干涉蓝光。",
                    "敵人施放藍光招式時的時間流速比例（推薦 0.2x），設為停用則不干涉藍光。",
                    "Global time dilation factor during blue danger attacks (0.2x recommended)."
                )
            },
            {
                key: "DarkRate",
                type: "choice",
                options: rateOptions,
                default: "0.25",
                apply: "now",
                label: t("黑光攻击时缓倍率", "黑光攻擊時緩倍率", "Dark Alert Time Scale"),
                help: t(
                    "敌人施放黑光（杀招）时的时间流速比例（推荐 0.25x）。",
                    "敵人施放黑光（殺招）時的時間流速比例（推薦 0.25x）。",
                    "Global time dilation factor during black/dark finisher attacks (0.25x recommended)."
                )
            },
            {
                key: "RedProb",
                type: "number",
                min: 0,
                max: 100,
                step: 5,
                default: 100,
                suffix: "%",
                apply: "now",
                label: t("红光触发几率", "紅光觸發機率", "Red Trigger Chance"),
                help: t(
                    "每次红光招式独立判定一次是否启动时缓（100% 为必触发）。",
                    "每次紅光招式獨立判定一次是否啟動時緩（100% 為必觸發）。",
                    "Per-attack probability to engage slow-motion on red attacks."
                )
            },
            {
                key: "BlueProb",
                type: "number",
                min: 0,
                max: 100,
                step: 5,
                default: 100,
                suffix: "%",
                apply: "now",
                label: t("蓝光触发几率", "藍光觸發機率", "Blue Trigger Chance"),
                help: t(
                    "每次蓝光招式独立判定一次是否启动时缓。",
                    "每次藍光招式獨立判定一次是否啟動時緩。",
                    "Per-attack probability to engage slow-motion on blue attacks."
                )
            },
            {
                key: "DarkProb",
                type: "number",
                min: 0,
                max: 100,
                step: 5,
                default: 100,
                suffix: "%",
                apply: "now",
                label: t("黑光触发几率", "黑光觸發機率", "Dark Trigger Chance"),
                help: t(
                    "每次黑光招式独立判定一次是否启动时缓。",
                    "每次黑光招式獨立判定一次是否啟動時緩。",
                    "Per-attack probability to engage slow-motion on dark attacks."
                )
            },
            {
                key: "MinSlowMs",
                type: "number",
                min: 100,
                max: 2000,
                step: 50,
                default: 100,
                suffix: "ms",
                apply: "now",
                label: t("保底时缓持续时长", "保底時緩持續時長", "Minimum Slow-Mo Duration"),
                help: t(
                    "单次触发至少维持的现实时间（毫秒），默认 100ms，判定一过即利落收尾。",
                    "單次觸發至少維持的現實時間（毫秒），預設 100ms，判定一過即利落收尾。",
                    "Minimum real-time duration in milliseconds before auto-release (default 100ms)."
                )
            },
            {
                key: "StandardLeadMs",
                type: "number",
                min: 0,
                max: 350,
                step: 10,
                default: 150,
                suffix: "ms",
                apply: "now",
                label: t("红/蓝光判定提前量", "紅/藍光判定提前量", "Red/Blue Lead Time"),
                help: t(
                    "在红光或蓝光命中判定前多少毫秒（游戏时间）开启时缓。默认 150ms。",
                    "在紅光或藍光命中判定前多少毫秒（遊戲時間）開啟時緩。預設 150ms。",
                    "Game-time milliseconds before red/blue impact to start slow-motion (default 150ms)."
                )
            },
            {
                key: "DarkLeadMs",
                type: "number",
                min: 0,
                max: 350,
                step: 10,
                default: 30,
                suffix: "ms",
                apply: "now",
                label: t("黑光独立提前量", "黑光獨立提前量", "Dark Attack Lead Time"),
                help: t(
                    "专门控制黑光的时缓起手时刻（默认 30ms），在接近命中前一刻触发，兼顾切武起手无敌窗精准接住慢刀。",
                    "專門控制黑光的時緩起手時刻（預設 30ms），在接近命中前一刻觸發，兼顧切武起手無敵窗精準接住慢刀。",
                    "Dedicated lead time before black attack impact (default 30ms) so weapon-switch counter windows catch delayed swings reliably."
                )
            },

            {
                type: "heading",
                id: "feedback_group",
                label: t("瞬时解除与视觉反馈", "瞬時解除與視覺回饋", "Instant Release & Visual Cue"),
                help: t(
                    "控制玩家做出防御或切换武器动作后何时恢复正常流速，以及边缘光晕显示。",
                    "控制玩家做出防禦或切換武器動作後何時恢復正常流速，以及邊緣光暈顯示。",
                    "Control early slow-motion release on player input/counter activation and edge vignette visuals."
                )
            },
            {
                key: "InstantRelease",
                type: "toggle",
                default: true,
                apply: "now",
                label: t("操作后立即恢复流速", "操作後立即恢復流速", "Instant Exit on Action"),
                help: t(
                    "检测到对应防御按键或反击技能触发时立刻解除时缓，确保格挡/闪避/切武演出流畅衔接。",
                    "偵測到對應防禦按鍵或反擊技能觸發時立刻解除時緩，確保格擋/閃避/切武演出流暢銜接。",
                    "End slow-motion immediately when a defensive input or counter skill begins."
                )
            },
            {
                key: "ReleasePolicy",
                type: "choice",
                options: [
                    { value: "Smart", label: t("智能双通道", "智能雙通道", "Smart Dual-Channel") },
                    { value: "AnyInput", label: t("任意新动作", "任意新動作", "Any New Input") },
                    { value: "KeysOnly", label: t("仅按键边沿", "僅按鍵邊沿", "Keys Only") }
                ],
                default: "Smart",
                apply: "now",
                label: t("解除识别策略", "解除識別策略", "Action Detection Policy"),
                help: t(
                    "智能双通道：同时监测新按下的防御键与玩家格挡/闪避/切武技能启动；仅按键边沿：只识别实体键位按下。",
                    "智能雙通道：同時監測新按下的防禦鍵與玩家格擋/閃避/切武技能啟動；僅按鍵邊沿：只識別實體鍵位按下。",
                    "Smart monitors both fresh defensive inputs and GAS counter/dodge/switch activations."
                )
            },
            {
                key: "EdgeGlow",
                type: "toggle",
                default: true,
                apply: "now",
                label: t("三层边缘色光提示", "三層邊緣色光提示", "Edge Vignette Color Cue"),
                help: t(
                    "时缓期间在屏幕四周渲染红/蓝/黑三层渐变光晕（无弹窗），按对后迅速淡出。",
                    "時緩期間在螢幕四周渲染紅/藍/黑三層漸層光暈（無彈窗），按對後迅速淡出。",
                    "Render a 3-layer red/blue/black screen-edge vignette during slow-motion without popups."
                )
            },
            {
                key: "GasProbe",
                type: "toggle",
                default: false,
                apply: "now",
                label: t("记录主角技能名（调试）", "記錄主角技能名（調試）", "Log Player GAS Abilities (Debug)"),
                help: t(
                    "开启后在时缓期间把主角新激活的 GAS 技能名写入日志，便于排查武器派生动作。",
                    "開啟後在時緩期間把主角新激活的 GAS 技能名寫入日誌，便於排查武器派生動作。",
                    "Logs newly activated player GAS ability names during slow-motion for diagnostics."
                )
            },
            {
                key: "FilterAllies",
                type: "toggle",
                default: true,
                apply: "now",
                label: t("过滤友方角色动作", "過濾友方角色動作", "Ignore Friendly Units"),
                help: t(
                    "忽略同行 NPC 或友军单位的技能时间轴，防止误触发时缓。",
                    "忽略同行 NPC 或友軍單位的技能時間軸，防止誤觸發時緩。",
                    "Skip companion and allied NPC timelines so friendly moves never trigger slow-motion."
                )
            },

            {
                type: "heading",
                id: "defense_group",
                label: t("防御判定与切武演出保护", "防禦判定與切武演出保護", "Defense Windows & Counter Guard"),
                help: t(
                    "提供可开关的完美防御宽容度调节，以及全武器切武反击专用的无敌断层修复。",
                    "提供可開關的完美防禦寬容度調節，以及全武器切武反擊專用的無敵斷層修復。",
                    "Configurable perfect parry/evade tolerances and generic all-weapon switch-counter invulnerability fixes."
                )
            },
            {
                key: "AssistScope",
                type: "choice",
                options: [
                    { value: "Always", label: t("常驻生效", "常駐生效", "Always Active") },
                    { value: "SlowMoOnly", label: t("仅险招时缓期", "僅險招時緩期", "Slow-Mo & Grace Only") }
                ],
                default: "Always",
                apply: "now",
                label: t("判定增强生效时段", "判定增強生效時段", "Defense Boost Scope"),
                help: t(
                    "常驻生效：所有战斗中保持设定窗口；仅险招时缓期：只在红/蓝/黑光时缓及结束后 1.2 秒内放宽判定。",
                    "常駐生效：所有戰鬥中保持設定窗口；僅險招時緩期：只在紅/藍/黑光時緩及結束後 1.2 秒內放寬判定。",
                    "Choose between always applying window extensions or only during alert slow-motion plus 1.2s grace."
                )
            },
            {
                key: "ParryWindow",
                type: "choice",
                options: windowOptions,
                default: "2",
                apply: "now",
                label: t("完美格挡判定宽容度", "完美格擋判定寬容度", "Perfect Parry Tolerance"),
                help: t(
                    "按倍率扩展完美格挡帧数窗口，同步兼容部分武器技能自带格挡帧。",
                    "按倍率擴展完美格擋幀數窗口，同步相容部分武器技能自帶格擋幀。",
                    "Scales combat perfect-deflect frame windows and weapon guard-point deflect frames."
                )
            },
            {
                key: "EvadeWindow",
                type: "choice",
                options: windowOptions,
                default: "2",
                apply: "now",
                label: t("完美闪避判定宽容度", "完美閃避判定寬容度", "Perfect Evade Tolerance"),
                help: t(
                    "动态调整完美闪避判定增益持续时间，让极限闪避更稳定。",
                    "動態調整完美閃避判定增益持續時間，讓極限閃避更穩定。",
                    "Scales perfect-dash duration cleanly at runtime."
                )
            },
            {
                key: "SpamGuardCd",
                type: "choice",
                options: spamOptions,
                default: "Off",
                apply: "now",
                label: t("连续格挡惩罚冷却", "連續格擋懲罰冷卻", "Rapid Guard Cooldown"),
                help: t(
                    "调整连续快速按格挡时的完美判定冷却限制，选择无惩罚冷却可移除原版 0.4 秒惩罚。",
                    "調整連續快速按格擋時的完美判定冷卻限制，選擇無懲罰冷卻可移除原版 0.4 秒懲罰。",
                    "Override the rapid-click parry punishment cooldown (stock is 0.4s)."
                )
            },
            {
                key: "PerfectEvadeAssist",
                type: "toggle",
                default: true,
                apply: "now",
                label: t("鬼步反击衔接修正", "鬼步反擊銜接修正", "Perfect Evade Bridge"),
                help: t(
                    "在安全窗口内协助将完美闪避帧衔接为鬼步技能，且自动避让所有正在进行的切换武器/架势招式。",
                    "在安全窗口內協助將完美閃避幀銜接為鬼步技能，且自動避讓所有正在進行的切換武器/架勢招式。",
                    "Bridges valid dodge deflect frames into PerfectDodge while never interrupting active switch-weapon counters."
                )
            },
            {
                key: "SwitchCounterInvuln",
                type: "toggle",
                default: true,
                apply: "now",
                label: t("切武反击演出无敌修正", "切武反擊演出無敵修正", "Switch-Counter Perform Invuln"),
                help: t(
                    "通用修复所有武器切武反击（如黑魔伤、白影等）的两处隐患：填补无敌帧毫秒级缝隙，并把特殊演出阶段的无敌覆盖到动作收招结束；不改动起手 GP 判定窗口。",
                    "通用修復所有武器切武反擊（如黑魔傷、白影等）的兩處隱患：填補無敵幀毫秒級縫隙，並把特殊演出階段的無敵覆蓋到動作收招結束；不改動起手 GP 判定窗口。",
                    "Generic fix for all switch-weapon counters: seals <60ms invulnerability gaps and covers special counter animations through montage end without altering startup GP timing."
                )
            }
        ],
        check(values) {
            const allSlowOff = values && values.RedRate === "Off" && values.BlueRate === "Off" && values.DarkRate === "Off";
            if (!allSlowOff) return {};
            const noSlowMsg = t(
                "三种光时缓均已禁用，此项暂不生效。",
                "三種光時緩均已停用，此項暫不生效。",
                "All three alert slow-motion rates are Off; this setting has no effect."
            );
            const warnings = {
                MinSlowMs: noSlowMsg,
                InstantRelease: noSlowMsg,
                ReleasePolicy: noSlowMsg,
                EdgeGlow: noSlowMsg,
                GasProbe: noSlowMsg,
                FilterAllies: noSlowMsg,
                StandardLeadMs: noSlowMsg,
                DarkLeadMs: noSlowMsg
            };
            if (values.AssistScope === "SlowMoOnly") warnings.AssistScope = noSlowMsg;
            return warnings;
        }
    };
}

function createMenuIntegration(configManager, logger) {
    let registered = false;
    let unsubscribe = null;
    let lastAttemptMs = 0;

    function getMenuApi() {
        return globalThis.PBZModsMenu;
    }

    function tryRegister() {
        if (registered) return true;
        const now = Date.now();
        if (now - lastAttemptMs < 1000) return false;
        lastAttemptMs = now;

        const api = getMenuApi();
        if (!api || typeof api.register !== "function") return false;

        try {
            const desc = buildMenuDescriptor((values) => {
                configManager.updateFromMenuValues(values);
            });
            const res = api.register(desc);
            if (res && res.ok) {
                registered = true;
                if (res.settings && typeof res.settings.subscribe === "function") {
                    unsubscribe = res.settings.subscribe((values) => {
                        configManager.updateFromMenuValues(values);
                    });
                }
                if (res.settings && typeof res.settings.get === "function") {
                    const initial = res.settings.get();
                    if (initial) configManager.updateFromMenuValues(initial);
                }
                if (logger) logger.info("Registered settings UI with PBZModsMenu");
                return true;
            }
            const issueText = res && Array.isArray(res.issues) ? res.issues.map((i) => i.path + ":" + i.message).join("; ") : "unknown";
            if (logger) logger.warn("PBZModsMenu rejected descriptor: " + issueText);
        } catch (err) {
            if (logger) logger.warn("Failed registering menu: " + String(err && err.message || err));
        }
        return false;
    }

    function dispose() {
        if (typeof unsubscribe === "function") {
            try { unsubscribe(); } catch (_) {}
            unsubscribe = null;
        }
        const api = getMenuApi();
        if (registered && api && typeof api.unregister === "function") {
            try { api.unregister(MOD_ID); } catch (_) {}
        }
        registered = false;
    }

    return {
        MOD_ID,
        MOD_VERSION,
        buildDescriptor: buildMenuDescriptor,
        tryRegister,
        dispose,
        isRegistered: () => registered
    };
}

module.exports = {
    MOD_ID,
    MOD_VERSION,
    buildMenuDescriptor,
    createMenuIntegration
};
