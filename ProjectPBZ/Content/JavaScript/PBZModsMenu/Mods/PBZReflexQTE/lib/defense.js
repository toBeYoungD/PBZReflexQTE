"use strict";

/**
 * Configurable perfect defense window & evade-bridge manager for PBZReflexQTE.
 * Supports GlobalConfig_Combat_* parry frames, GE_PerfectDash 3-level Puerts
 * struct write-back, rapid-guard cooldown override, Always/SlowMoOnly scope
 * with 1.2s post-slowmo grace, and guarded PerfectDodge bridge that never
 * interrupts active switch-weapon (*_SWT*) or *GuardPoint* abilities.
 */

const {
    getTestHooks,
    safeUEType,
    safeStaticClass,
    isValidUObject,
    safeName,
    safeClassName,
    readProp,
    writeProp,
    getAbilitySystemComponent,
    arrayLikeToJs,
    getAbilitySpecs,
    getSpecAbilityInstances,
    isAbilitySpecActive,
    getAllObjectsOfClass,
    loadClassSafe,
    loadAssetSafe
} = require("./ue_utils");

const SLOWMO_GRACE_MS = 1200;
const EVADE_BRIDGE_DEBOUNCE_MS = 150;

const PARRY_FRAME_FIELDS = ["Deflect Perfect Window Frames", "DeflectPerfectWindowFrames"];
const PARRY_BREAK_FIELDS = ["Deflect Perfect Window Frames On Break", "DeflectPerfectWindowFramesOnBreak"];
const SPAM_CD_FIELDS = ["Deflect Quickclick Punish Cooldown", "DeflectQuickclickPunishCooldown"];
const DURATION_FIELDS = ["Duration", "Length", "ActiveDuration"];

const SWITCH_OR_GP_RE = /_SWT|GuardPoint/i;

function parseWindowMultiplier(val, isParry) {
    if (!val || val === "Off") return 1.0;
    if (val === "Always") return isParry ? 12.0 : 5.0;
    const n = Number(val);
    return Number.isFinite(n) && n > 0 ? n : 1.0;
}

function createDefenseManager(logger) {
    const configBackups = new Map();
    const deflectFrameBackups = new Map();
    const addedLooseTags = new Set();
    let perfectDashCdo = null;
    let perfectDashOrigVal = undefined;
    let graceUntilMs = 0;
    let lastScanMs = 0;
    let lastBridgeTriggerMs = 0;
    let cachedDodgeTag = null;
    let loggedProbe = false;

    function resolveCombatConfigs() {
        const results = [];
        const seen = new Set();

        const candidates = [];
        const objCls = safeStaticClass("Object");
        if (objCls) {
            for (const o of getAllObjectsOfClass(objCls)) candidates.push(o);
        }
        const assetPaths = [
            "/Game/PBZContent/Gameplay/GlobalConfig_Combat_Default.GlobalConfig_Combat_Default",
            "/Game/PBZContent/Gameplay/GlobalConfig_Combat.GlobalConfig_Combat"
        ];
        for (const p of assetPaths) {
            const loaded = loadAssetSafe(p);
            if (loaded) candidates.push(loaded);
        }
        const hooks = getTestHooks();
        if (hooks && Array.isArray(hooks.globalCombatConfigs)) {
            for (const o of hooks.globalCombatConfigs) candidates.push(o);
        }

        for (const obj of candidates) {
            if (!isValidUObject(obj)) continue;
            const nm = safeName(obj) + " " + safeClassName(obj);
            if (!/GlobalConfig_Combat/i.test(nm)) continue;
            const key = safeName(obj) || safeClassName(obj);
            if (!seen.has(key)) {
                seen.add(key);
                results.push({ key, obj });
            }
        }
        return results;
    }

    function resolvePerfectDashCdo() {
        if (isValidUObject(perfectDashCdo)) return perfectDashCdo;

        const hooks = getTestHooks();
        if (hooks && isValidUObject(hooks.perfectDashCdo)) {
            perfectDashCdo = hooks.perfectDashCdo;
            return perfectDashCdo;
        }
        const geClsObj = safeUEType("GE_PerfectDash_C");
        if (geClsObj && typeof geClsObj.GetDefaultObject === "function") {
            const cdo = geClsObj.GetDefaultObject();
            if (isValidUObject(cdo)) { perfectDashCdo = cdo; return cdo; }
        }
        const cls = loadClassSafe("/Game/PBZContent/Gameplay/Ability/Effect/GE_PerfectDash.GE_PerfectDash_C");
        if (cls && typeof cls.GetDefaultObject === "function") {
            const cdo = cls.GetDefaultObject();
            if (isValidUObject(cdo)) { perfectDashCdo = cdo; return cdo; }
        }
        const geStatic = safeStaticClass("GameplayEffect");
        if (geStatic) {
            const effects = getAllObjectsOfClass(geStatic);
            for (const eff of effects) {
                if (!isValidUObject(eff)) continue;
                const nm = safeName(eff) + " " + safeClassName(eff);
                if (/GE_PerfectDash/i.test(nm) && /Default__/i.test(safeName(eff))) {
                    perfectDashCdo = eff;
                    return eff;
                }
            }
        }
        return null;
    }

    function applyCombatConfigs(parryMult, spamCdMode) {
        const list = resolveCombatConfigs();
        for (const { key, obj } of list) {
            let backup = configBackups.get(key);
            if (!backup) {
                backup = {
                    obj,
                    frames: readProp(obj, PARRY_FRAME_FIELDS),
                    breakFrames: readProp(obj, PARRY_BREAK_FIELDS),
                    spamCd: readProp(obj, SPAM_CD_FIELDS)
                };
                configBackups.set(key, backup);
            }
            if (Number.isFinite(backup.frames)) {
                writeProp(obj, PARRY_FRAME_FIELDS, Math.max(1, Math.round(backup.frames * parryMult)));
            }
            if (Number.isFinite(backup.breakFrames)) {
                writeProp(obj, PARRY_BREAK_FIELDS, Math.max(1, Math.round(backup.breakFrames * parryMult)));
            }
            if (Number.isFinite(backup.spamCd)) {
                let targetCd = backup.spamCd;
                if (spamCdMode === "Off") targetCd = 0;
                else if (spamCdMode === "0.1" || spamCdMode === "0.2") targetCd = Number(spamCdMode);
                writeProp(obj, SPAM_CD_FIELDS, targetCd);
            }
        }
    }

    function applyPerfectDashScaling(evadeMult) {
        const cdo = resolvePerfectDashCdo();
        if (!isValidUObject(cdo)) return false;

        try {
            const dm = cdo.DurationMagnitude;
            const sfm = dm && dm.ScalableFloatMagnitude;
            if (!dm || !sfm || !Number.isFinite(sfm.Value)) return false;

            if (perfectDashOrigVal === undefined) {
                perfectDashOrigVal = sfm.Value;
            }
            const nextVal = evadeMult === 1.0 ? perfectDashOrigVal : perfectDashOrigVal * evadeMult;
            // Explicit 3-level Puerts UStruct write-back so UE5 persists value-type fields
            sfm.Value = nextVal;
            dm.ScalableFloatMagnitude = sfm;
            cdo.DurationMagnitude = dm;
            return true;
        } catch (_) {
            return false;
        }
    }

    function applyDeflectFramesOnPlayer(player, parryMult) {
        const asc = getAbilitySystemComponent(player);
        if (!asc) return;

        const specs = getAbilitySpecs(asc);
        for (let i = 0; i < specs.length; i++) {
            const spec = specs[i];
            const instances = getSpecAbilityInstances(spec);
            for (const inst of instances) {
                const nm = safeClassName(inst) + " " + safeName(inst);
                if (!SWITCH_OR_GP_RE.test(nm)) continue;

                const timelines = [];
                const direct = readProp(inst, ["Timeline", "LGATimeline", "ActionTimeline"]);
                if (direct) timelines.push(direct);
                for (const tl of arrayLikeToJs(readProp(inst, ["Timelines", "TimelineList"]))) {
                    if (tl) timelines.push(tl);
                }

                for (let tIdx = 0; tIdx < timelines.length; tIdx++) {
                    const tl = timelines[tIdx];
                    const actions = [];
                    for (const a of arrayLikeToJs(readProp(tl, ["Actions", "ActionList", "TimelineActions"]))) actions.push(a);
                    for (const tr of arrayLikeToJs(readProp(tl, ["Tracks", "ActionTracks", "Sections"]))) {
                        for (const a of arrayLikeToJs(readProp(tr, ["Actions", "Items", "Events"]))) actions.push(a);
                    }

                    for (let aIdx = 0; aIdx < actions.length; aIdx++) {
                        const act = actions[aIdx];
                        if (!isValidUObject(act)) continue;
                        if (!/GAA_DeflectFrame/i.test(safeClassName(act))) continue;

                        const key = (safeName(tl) || nm) + "::" + aIdx;
                        let rec = deflectFrameBackups.get(key);
                        if (!rec) {
                            const dur = readProp(act, DURATION_FIELDS);
                            if (!Number.isFinite(dur)) continue;
                            rec = { act, origDur: dur };
                            deflectFrameBackups.set(key, rec);
                        }
                        writeProp(act, DURATION_FIELDS, rec.origDur * parryMult);
                    }
                }
            }
        }
    }

    function syncAlwaysParryFallback(player, enableAlways) {
        const asc = getAbilitySystemComponent(player);
        if (!asc) return;
        const tag = { TagName: "CharacterState.Buff.PerfectDeflect" };
        try {
            if (enableAlways) {
                if (!addedLooseTags.has(tag.TagName) && typeof asc.AddLooseGameplayTag === "function") {
                    asc.AddLooseGameplayTag(tag);
                    addedLooseTags.add(tag.TagName);
                }
            } else if (addedLooseTags.has(tag.TagName)) {
                if (typeof asc.RemoveLooseGameplayTag === "function") {
                    asc.RemoveLooseGameplayTag(tag);
                }
                addedLooseTags.delete(tag.TagName);
            }
        } catch (_) {}
    }

    function isSwitchOrGuardPointRunning(player) {
        const asc = getAbilitySystemComponent(player);
        if (!asc) return false;
        const specs = getAbilitySpecs(asc);

        for (const spec of specs) {
            if (!isAbilitySpecActive(spec)) continue;
            const instances = getSpecAbilityInstances(spec);
            const target = instances[0] || spec;
            const nm = safeClassName(target) + " " + safeName(target);
            if (SWITCH_OR_GP_RE.test(nm)) return true;
        }
        return false;
    }

    function checkPerfectEvadeBridge(player, nowMs, enabled) {
        if (!enabled || !isValidUObject(player)) return false;
        if (nowMs - lastBridgeTriggerMs < EVADE_BRIDGE_DEBOUNCE_MS) return false;

        // Hard guard: never interrupt active switch-weapon (*_SWT*) or *GuardPoint* abilities
        if (isSwitchOrGuardPointRunning(player)) return false;

        const asc = getAbilitySystemComponent(player);
        if (!asc || typeof asc.HasMatchingGameplayTag !== "function") return false;

        try {
            const hasDodgeDefenderFrame = asc.HasMatchingGameplayTag({
                TagName: "GameplayEvent.Ability.Action.Deflect.Frame.Dodge.Defender"
            });
            if (!hasDodgeDefenderFrame) return false;

            const hasPerfectDash = asc.HasMatchingGameplayTag({ TagName: "Buff.PerfectDash" })
                || asc.HasMatchingGameplayTag({ TagName: "Ability.Buff.PerfectDash" })
                || readProp(player, ["bPerfectDashActive"]) === true;
            if (!hasPerfectDash) return false;

            const tryFn = asc.TryActivateExternalActionAbilityInterruptLowerByTag
                || player.TryActivateExternalActionAbilityInterruptLowerByTag;
            if (typeof tryFn !== "function") return false;

            if (!cachedDodgeTag) cachedDodgeTag = { TagName: "Ability.Action.Hun.PerfectDodge" };
            const iaDodge = readProp(player, ["IA_Dodge"]) || null;
            const ownerTarget = asc.TryActivateExternalActionAbilityInterruptLowerByTag ? asc : player;
            const triggered = tryFn.call(ownerTarget, cachedDodgeTag, iaDodge, -5);
            if (triggered) {
                lastBridgeTriggerMs = nowMs;
                if (logger) logger.event("DEFENSE", "Bridged PerfectDodge safely");
                return true;
            }
        } catch (_) {}
        return false;
    }

    function markSlowMoActivity(isSlowMoActive, nowMs) {
        if (isSlowMoActive) {
            graceUntilMs = nowMs + SLOWMO_GRACE_MS;
        }
    }

    function tick(player, cfg, isSlowMoActive, nowMs) {
        markSlowMoActivity(isSlowMoActive, nowMs);
        const boostAllowed = cfg.AssistScope !== "SlowMoOnly" || isSlowMoActive || nowMs < graceUntilMs;

        const parryMult = boostAllowed ? parseWindowMultiplier(cfg.ParryWindow, true) : 1.0;
        const evadeMult = boostAllowed ? parseWindowMultiplier(cfg.EvadeWindow, false) : 1.0;
        const spamCdMode = boostAllowed ? cfg.SpamGuardCd : "Game";

        if (nowMs - lastScanMs >= 250 || !boostAllowed) {
            lastScanMs = nowMs;
            applyCombatConfigs(parryMult, spamCdMode);
            const dashOk = applyPerfectDashScaling(evadeMult);
            if (isValidUObject(player)) {
                applyDeflectFramesOnPlayer(player, parryMult);
                syncAlwaysParryFallback(player, boostAllowed && cfg.ParryWindow === "Always");
            }
            if (!loggedProbe && logger) {
                loggedProbe = true;
                logger.event(
                    "PROBE",
                    "Defense combatConfigs=" + configBackups.size
                    + " perfectDashCdo=" + (dashOk || isValidUObject(perfectDashCdo))
                    + " deflectFrames=" + deflectFrameBackups.size
                );
            }
        }

        if (boostAllowed && cfg.PerfectEvadeAssist) {
            checkPerfectEvadeBridge(player, nowMs, true);
        }
    }

    function restoreAll(player) {
        for (const backup of configBackups.values()) {
            if (!isValidUObject(backup.obj)) continue;
            if (Number.isFinite(backup.frames)) writeProp(backup.obj, PARRY_FRAME_FIELDS, backup.frames);
            if (Number.isFinite(backup.breakFrames)) writeProp(backup.obj, PARRY_BREAK_FIELDS, backup.breakFrames);
            if (Number.isFinite(backup.spamCd)) writeProp(backup.obj, SPAM_CD_FIELDS, backup.spamCd);
        }

        if (perfectDashOrigVal !== undefined) {
            applyPerfectDashScaling(1.0);
        }

        for (const rec of deflectFrameBackups.values()) {
            if (isValidUObject(rec.act)) {
                writeProp(rec.act, DURATION_FIELDS, rec.origDur);
            }
        }

        if (isValidUObject(player)) {
            syncAlwaysParryFallback(player, false);
        }
        graceUntilMs = 0;
    }

    return {
        SLOWMO_GRACE_MS,
        tick,
        restoreAll,
        isSwitchOrGuardPointRunning,
        checkPerfectEvadeBridge,
        markSlowMoActivity,
        parseWindowMultiplier
    };
}

module.exports = {
    SLOWMO_GRACE_MS,
    createDefenseManager,
    parseWindowMultiplier
};
