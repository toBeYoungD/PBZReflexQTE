"use strict";

/**
 * Configurable perfect defense window & evade-bridge manager for PBZReflexQTE.
 * Supports GlobalConfig_Combat_* deflect frames, GE_PerfectDash 3-level UStruct
 * write-back (via SGameAIFunctionLibrary.GetClassDefaultObject), GE_PerfectDeflect +
 * PBZAbilityBlueprintLibrary.AddLooseGameplayTag for AlwaysPerfect, switch-timeline
 * GAA_DeflectFrame_C scaling via TArray.Set(), Always/SlowMoOnly scope with 1.2s grace,
 * and WaitGameplayEventToActor + DeflectComponent PerfectDodge bridge that never
 * interrupts active switch-weapon (*_SWT* / SwitchWeapon / *GuardPoint*) abilities.
 */

const {
    getTestHooks,
    getPuerts,
    safeUEType,
    safeStaticClass,
    isValidUObject,
    safeName,
    safeClassName,
    safePathName,
    getGameTimeSeconds,
    readProp,
    writeProp,
    readEventDuration,
    writeTArrayStructField,
    getAbilitySystemComponent,
    arrayLikeToJs,
    getAbilitySpecs,
    getSpecAbilityInstances,
    isAbilitySpecActive,
    getAllObjectsOfClass,
    findObjectSafe,
    loadClassSafe,
    loadAssetSafe,
    makeGameplayTag,
    extractActionEvent
} = require("./ue_utils");

const SLOWMO_GRACE_MS = 1200;
const EVADE_BRIDGE_DEBOUNCE_MS = 150;
const DEFLECT_MAX_FRAMES = 60;
const ALWAYS_DODGE_MAX_S = 1.0;
const SWT_DEFLECT_MAX_S = 1.2;
const DODGE_FRAME_WATCH_S = 3.0;

const DIFFICULTY_NAMES = ["Easy", "Handicapped", "Normal", "Hard", "Nightmare"];
const COMBAT_CONFIG_PREFIX = "/PBZCombatAsset/Config/GlobalConfig_Combat_";
const PERFECT_DASH_CLASS_PATH = "/PBZDeflectSystem/GameplayEffects/GE_PerfectDash.GE_PerfectDash_C";
const PERFECT_DASH_CDO_PATH = "/PBZDeflectSystem/GameplayEffects/GE_PerfectDash.Default__GE_PerfectDash_C";
const PERFECT_DEFLECT_GE_PATH = "/Game/PBZContent/UI/Help/GE_PerfectDeflect.GE_PerfectDeflect_C";
const DODGE_INPUT_ASSET_PATH = "/PBZDeflectSystem/Input/IA_Dodge.IA_Dodge";

const ALWAYS_PERFECT_TAG = "CharacterState.EditorDebug.Deflect.AlwaysPerfect";
const ALWAYS_PERFECT_CVAR = "pbz.ForcePerfectDeflect";
const PERFECT_DASH_STATE_TAG = "CharacterState.Stand.Invulnerable.Dodge.Perfect";
const DODGE_DEFENDER_EVENT_TAG = "GameplayEvent.Ability.Action.Deflect.Frame.Dodge.Defender";
const PERFECT_DODGE_ABILITY_TAG = "Ability.Action.Hun.PerfectDodge";

const PARRY_FRAME_FIELDS = ["Deflect Perfect Window Frames", "DeflectPerfectWindowFrames"];
const PARRY_BREAK_FIELDS = ["Deflect Perfect Window Frames On Break", "DeflectPerfectWindowFramesOnBreak"];
const SPAM_CD_FIELDS = ["Deflect Quickclick Punish Cooldown", "DeflectQuickclickPunishCooldown"];

const SWT_ABILITY_RE = /_SWT|SwitchWeapon|GuardPoint/i;
const SWT_TIMELINE_NAMES = ["Main", "Main_Switch", "Slash", "Counter", "Success", "Special", "GP", "Power", "Finish"];
const SWT_SCAN_INTERVAL_MS = 10000;
const ALWAYS_CHECK_INTERVAL_MS = 500;

function parseWindowMultiplier(val, isParry) {
    if (!val || val === "Off") return 1.0;
    if (val === "Always") return isParry ? "always" : "always";
    const n = Number(val);
    return Number.isFinite(n) && n >= 1 ? n : 1.0;
}

function createDefenseManager(logger) {
    const configBackups = new Map();
    const deflectFrameBackups = new Map();
    let perfectDashCls = undefined;
    let perfectDashCdo = null;
    let perfectDashOrigVal = undefined;
    let perfectDeflectGeCls = undefined;
    let alwaysPawnPath = "";
    let alwaysViaLoose = false;

    let frameListen = null;
    let framePawn = null;
    let framePawnPath = "";
    let frameUntilGameSec = 0;
    let frameTried = [];
    let watchActive = false;
    let cachedDeflectComp = null;
    let cachedDeflectCompPawn = null;
    let cachedDeflectCompPath = "";
    let cachedCombatConfigs = null;

    let lastAppliedKey = "";
    let nextSwtScanMs = 0;
    let nextAlwaysCheckMs = 0;
    let graceUntilMs = 0;
    let lastBridgeTriggerMs = 0;
    let cachedDodgeTag = null;
    let cachedDodgeInput = undefined;
    let loggedProbe = false;

    function resolveCombatConfigs() {
        if (Array.isArray(cachedCombatConfigs) && cachedCombatConfigs.length > 0) {
            if (cachedCombatConfigs.every((entry) => isValidUObject(entry.obj))) {
                return cachedCombatConfigs;
            }
        }
        const results = [];
        const seen = new Set();
        const candidates = [];

        for (const diff of DIFFICULTY_NAMES) {
            const path = COMBAT_CONFIG_PREFIX + diff + ".GlobalConfig_Combat_" + diff;
            const found = findObjectSafe(path);
            if (found) candidates.push(found);
        }
        const hooks = getTestHooks();
        if (hooks && Array.isArray(hooks.globalCombatConfigs)) {
            for (const o of hooks.globalCombatConfigs) candidates.push(o);
        }
        if (candidates.length === 0) {
            const objCls = safeStaticClass("Object");
            if (objCls) {
                for (const o of getAllObjectsOfClass(objCls)) candidates.push(o);
            }
        }

        for (const obj of candidates) {
            if (!isValidUObject(obj)) continue;
            const nm = safeName(obj) + " " + safeClassName(obj);
            if (!/GlobalConfig_Combat/i.test(nm)) continue;
            const key = safePathName(obj) || safeName(obj) || safeClassName(obj);
            if (!seen.has(key)) {
                seen.add(key);
                results.push({ key, obj });
            }
        }
        if (results.length > 0) {
            cachedCombatConfigs = results;
        }
        return results;
    }

    function resolvePerfectDashCdo() {
        if (isValidUObject(perfectDashCdo)) return perfectDashCdo;

        if (perfectDashCls === undefined) {
            perfectDashCls = loadClassSafe(PERFECT_DASH_CLASS_PATH) || null;
        }
        if (perfectDashCls) {
            try {
                const SGameAI = safeUEType("SGameAIFunctionLibrary");
                if (SGameAI && typeof SGameAI.GetClassDefaultObject === "function") {
                    const cdo = SGameAI.GetClassDefaultObject(perfectDashCls);
                    if (isValidUObject(cdo)) {
                        perfectDashCdo = cdo;
                        return cdo;
                    }
                }
            } catch (_) {}
            if (typeof perfectDashCls.GetDefaultObject === "function") {
                const cdo = perfectDashCls.GetDefaultObject();
                if (isValidUObject(cdo)) {
                    perfectDashCdo = cdo;
                    return cdo;
                }
            }
        }

        const hooks = getTestHooks();
        if (hooks && isValidUObject(hooks.perfectDashCdo)) {
            perfectDashCdo = hooks.perfectDashCdo;
            return perfectDashCdo;
        }
        const foundCdo = findObjectSafe(PERFECT_DASH_CDO_PATH);
        if (foundCdo) {
            perfectDashCdo = foundCdo;
            return foundCdo;
        }
        const geClsObj = safeUEType("GE_PerfectDash_C");
        if (geClsObj && typeof geClsObj.GetDefaultObject === "function") {
            const cdo = geClsObj.GetDefaultObject();
            if (isValidUObject(cdo)) {
                perfectDashCdo = cdo;
                return cdo;
            }
        }
        const geStatic = safeStaticClass("GameplayEffect");
        if (geStatic) {
            for (const eff of getAllObjectsOfClass(geStatic)) {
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

    function applyCombatConfigs(parryTarget, spamCdMode) {
        const mult = parryTarget === "always" ? 1.0 : parryTarget;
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
                const wantFrames = Math.min(DEFLECT_MAX_FRAMES, Math.max(backup.frames, Math.round(backup.frames * mult)));
                writeProp(obj, PARRY_FRAME_FIELDS, wantFrames);
            }
            if (Number.isFinite(backup.breakFrames)) {
                const wantBreak = Math.min(DEFLECT_MAX_FRAMES, Math.max(backup.breakFrames, Math.round(backup.breakFrames * mult)));
                writeProp(obj, PARRY_BREAK_FIELDS, wantBreak);
            }
            if (Number.isFinite(backup.spamCd)) {
                let targetCd = backup.spamCd;
                if (spamCdMode === "Off") targetCd = 0;
                else if (spamCdMode === "0.1" || spamCdMode === "0.2") targetCd = Math.min(backup.spamCd, Number(spamCdMode));
                writeProp(obj, SPAM_CD_FIELDS, targetCd);
            }
        }
    }

    function applyPerfectDashScaling(evadeTarget) {
        const cdo = resolvePerfectDashCdo();
        if (!isValidUObject(cdo)) return false;

        try {
            const dm = cdo.DurationMagnitude;
            const sfm = dm && dm.ScalableFloatMagnitude;
            if (!dm || !sfm || !Number.isFinite(Number(sfm.Value))) return false;

            const curVal = Number(sfm.Value);
            if (perfectDashOrigVal === undefined) {
                perfectDashOrigVal = curVal;
            }
            let want;
            if (evadeTarget === "always") {
                want = Math.max(perfectDashOrigVal, ALWAYS_DODGE_MAX_S);
            } else if (evadeTarget === 1.0) {
                want = perfectDashOrigVal;
            } else {
                want = Math.max(perfectDashOrigVal, Math.min(ALWAYS_DODGE_MAX_S, perfectDashOrigVal * evadeTarget));
            }
            if (Math.abs(curVal - want) <= 1e-4) return true;

            // Explicit 3-level Puerts UStruct write-back + read-back verification
            sfm.Value = want;
            dm.ScalableFloatMagnitude = sfm;
            cdo.DurationMagnitude = dm;
            const verify = Number(cdo.DurationMagnitude.ScalableFloatMagnitude.Value);
            return Number.isFinite(verify) && Math.abs(verify - want) <= 1e-4;
        } catch (_) {
            return false;
        }
    }

    function collectSwitchTimelinesOnPlayer(player) {
        const asc = getAbilitySystemComponent(player);
        const found = [];
        const seen = new Set();
        if (!asc) return found;

        const addTl = (tl, abName, tlName) => {
            if (!isValidUObject(tl)) return;
            const p = safePathName(tl) || safeName(tl) || (abName + "#" + tlName);
            if (seen.has(p)) return;
            seen.add(p);
            found.push({ tl, tlPath: p, abName, tlName });
        };

        for (const spec of getAbilitySpecs(asc)) {
            for (const ab of getSpecAbilityInstances(spec)) {
                const abName = safeClassName(ab) + " " + safeName(ab);
                if (!SWT_ABILITY_RE.test(abName)) continue;

                for (const tlName of SWT_TIMELINE_NAMES) {
                    let foundByName = false;
                    if (typeof ab.GetTimelineByName === "function") {
                        try {
                            const directTl = ab.GetTimelineByName(tlName);
                            if (isValidUObject(directTl)) {
                                addTl(directTl, abName, tlName);
                                foundByName = true;
                            }
                        } catch (_) {}
                    }
                    if (!foundByName) {
                        let clsPath = "";
                        try {
                            if (typeof ab.GetClass === "function") clsPath = safePathName(ab.GetClass());
                        } catch (_) { clsPath = ""; }
                        if (clsPath) addTl(findObjectSafe(clsPath + ":" + tlName), abName, tlName);
                    }
                }
                if (typeof ab.GetPlayTimelineTask === "function") {
                    try {
                        const task = ab.GetPlayTimelineTask();
                        if (isValidUObject(task) && isValidUObject(task.Timeline)) addTl(task.Timeline, abName, "PlayTask");
                    } catch (_) {}
                }
                const direct = readProp(ab, ["Timeline", "LGATimeline", "ActionTimeline"]);
                if (direct) addTl(direct, abName, "Direct");
                for (const tl of arrayLikeToJs(readProp(ab, ["Timelines", "TimelineList", "ActionTimelines"]))) {
                    addTl(tl, abName, "List");
                }
            }
        }
        return found;
    }

    function applyDeflectFramesOnPlayer(player, parryTarget) {
        const timelines = collectSwitchTimelinesOnPlayer(player);
        for (const { tl, tlPath, abName } of timelines) {
            const tlLenRaw = Number(readProp(tl, ["Length", "TimelineLength", "SequenceLength"]));
            const tlLen = Number.isFinite(tlLenRaw) ? tlLenRaw : 0;

            const lists = [];
            const pushList = (groupName, container) => {
                if (container) lists.push({ groupName, container });
            };
            pushList("Main", readProp(tl, ["Actions", "ActionList", "TimelineActions"]));
            const layers = arrayLikeToJs(readProp(tl, ["RoleLayers"]));
            for (let lIdx = 0; lIdx < layers.length; lIdx++) {
                if (layers[lIdx]) pushList("L" + lIdx, readProp(layers[lIdx], ["Actions", "ActionList", "TimelineActions"]));
            }
            const tracks = arrayLikeToJs(readProp(tl, ["Tracks", "ActionTracks", "Sections"]));
            for (let tIdx = 0; tIdx < tracks.length; tIdx++) {
                if (tracks[tIdx]) pushList("T" + tIdx, readProp(tracks[tIdx], ["Actions", "Items", "Events"]));
            }

            for (const { groupName, container } of lists) {
                const rawArr = arrayLikeToJs(container);
                for (let idx = 0; idx < rawArr.length; idx++) {
                    const unwrapped = extractActionEvent(rawArr[idx]);
                    if (!unwrapped) continue;
                    const { ev, act } = unwrapped;
                    if (!/GAA_DeflectFrame/i.test(safeClassName(act))) continue;

                    const { field, value: curDur, target } = readEventDuration(ev, act);
                    if (!field || !Number.isFinite(curDur) || curDur <= 0) continue;
                    const startRaw = Number(readProp(ev, ["StartTime", "BeginTime"]));
                    const startTime = Number.isFinite(startRaw) && startRaw >= 0 ? startRaw : 0;

                    const actId = safePathName(act) || safeName(act) || ("idx" + idx);
                    const recKey = tlPath + "|" + groupName + "|" + actId + "#" + idx;
                    let rec = deflectFrameBackups.get(recKey);
                    if (!rec || Math.abs(curDur - rec.wroteDur) > 1e-4) {
                        rec = { tl, list: container, index: idx, field, ev, act, target, baseDur: curDur, wroteDur: curDur, abName };
                        deflectFrameBackups.set(recKey, rec);
                    } else {
                        rec.tl = tl;
                        rec.list = container;
                        rec.index = idx;
                        rec.field = field;
                        rec.ev = ev;
                        rec.act = act;
                        rec.target = target;
                    }

                    const maxAllowed = tlLen > startTime ? Math.min(SWT_DEFLECT_MAX_S, tlLen - startTime) : SWT_DEFLECT_MAX_S;
                    let want;
                    if (parryTarget === 1.0) want = rec.baseDur;
                    else if (parryTarget === "always") want = Math.max(rec.baseDur, maxAllowed);
                    else want = Math.max(rec.baseDur, Math.min(maxAllowed, rec.baseDur * parryTarget));

                    if (Math.abs(curDur - want) <= 1e-4) continue;
                    const itemRef = { list: container, index: idx, ev, act, target };
                    if (itemRef.target === act && act !== ev) {
                        act[field] = want;
                    } else if (!writeTArrayStructField(container, idx, field, want)) {
                        writeProp(ev, [field], want);
                    }
                    rec.wroteDur = want;
                }
            }
        }
    }

    function keepAlwaysPerfect(player, asc) {
        if (!isValidUObject(player) || !isValidUObject(asc)) return;
        const alwaysTag = makeGameplayTag(ALWAYS_PERFECT_TAG);
        try {
            if (typeof asc.HasMatchingGameplayTag === "function" && asc.HasMatchingGameplayTag(alwaysTag)) {
                return;
            }
        } catch (_) {}

        try {
            if (perfectDeflectGeCls === undefined) {
                perfectDeflectGeCls = loadClassSafe(PERFECT_DEFLECT_GE_PATH) || null;
            }
            if (perfectDeflectGeCls && typeof asc.BP_ApplyGameplayEffectToSelf === "function" && typeof asc.MakeEffectContext === "function") {
                asc.BP_ApplyGameplayEffectToSelf(perfectDeflectGeCls, 1, asc.MakeEffectContext());
                alwaysPawnPath = safePathName(player) || safeName(player);
                alwaysViaLoose = false;
                return;
            }
            const AB = safeUEType("PBZAbilityBlueprintLibrary");
            if (AB && typeof AB.AddLooseGameplayTag === "function") {
                AB.AddLooseGameplayTag(player, alwaysTag, false);
                alwaysPawnPath = safePathName(player) || safeName(player);
                alwaysViaLoose = true;
                return;
            }
            if (typeof asc.AddLooseGameplayTag === "function") {
                asc.AddLooseGameplayTag(alwaysTag);
                alwaysPawnPath = safePathName(player) || safeName(player);
                alwaysViaLoose = true;
            }
        } catch (_) {}
    }

    function dropAlwaysPerfect(player, asc) {
        if (!alwaysPawnPath || !isValidUObject(player) || !isValidUObject(asc)) return;
        const curPath = safePathName(player) || safeName(player);
        let cvarOn = false;
        try {
            const K = safeUEType("KismetSystemLibrary");
            if (K && typeof K.GetConsoleVariableIntValue === "function") {
                cvarOn = !!K.GetConsoleVariableIntValue(ALWAYS_PERFECT_CVAR);
            }
        } catch (_) { cvarOn = false; }

        if (curPath === alwaysPawnPath) {
            try {
                if (alwaysViaLoose) {
                    const AB = safeUEType("PBZAbilityBlueprintLibrary");
                    const tag = makeGameplayTag(ALWAYS_PERFECT_TAG);
                    if (AB && typeof AB.RemoveLooseGameplayTag === "function") {
                        AB.RemoveLooseGameplayTag(player, tag, false);
                    } else if (typeof asc.RemoveLooseGameplayTag === "function") {
                        asc.RemoveLooseGameplayTag(tag);
                    }
                    alwaysPawnPath = "";
                    alwaysViaLoose = false;
                    return;
                } else if (perfectDeflectGeCls && !cvarOn && typeof asc.RemoveActiveGameplayEffectBySourceEffect === "function") {
                    asc.RemoveActiveGameplayEffectBySourceEffect(perfectDeflectGeCls, asc, -1);
                    alwaysPawnPath = "";
                    alwaysViaLoose = false;
                    return;
                } else if (cvarOn) {
                    return;
                }
            } catch (_) {}
        }
        alwaysPawnPath = "";
        alwaysViaLoose = false;
    }

    function isSwitchOrGuardPointRunning(player) {
        const asc = getAbilitySystemComponent(player);
        if (!asc) return false;
        for (const spec of getAbilitySpecs(asc)) {
            if (!isAbilitySpecActive(spec)) continue;
            for (const inst of getSpecAbilityInstances(spec)) {
                const nm = safeClassName(inst) + " " + safeName(inst);
                if (SWT_ABILITY_RE.test(nm)) return true;
            }
        }
        return false;
    }

    function resolveAbilityInputTarget(player, asc) {
        const candidates = [];
        try {
            const compCls = safeStaticClass("AbilityInputComponent");
            if (compCls && typeof player.GetComponentByClass === "function") {
                const byCls = player.GetComponentByClass(compCls);
                if (byCls) candidates.push(byCls);
            }
        } catch (_) {}
        const directComp = readProp(player, ["AbilityInputComponent"]);
        if (directComp) candidates.push(directComp);
        candidates.push(asc, player);

        for (const cand of candidates) {
            if (isValidUObject(cand) && typeof cand.TryActivateExternalActionAbilityInterruptLowerByTag === "function") {
                return cand;
            }
        }
        return null;
    }

    function resolveDodgeInput(player) {
        if (cachedDodgeInput !== undefined) return cachedDodgeInput;
        const loaded = loadAssetSafe(DODGE_INPUT_ASSET_PATH);
        if (loaded) {
            cachedDodgeInput = loaded;
            return loaded;
        }
        const onPlayer = readProp(player, ["IA_Dodge"]);
        if (onPlayer) {
            cachedDodgeInput = onPlayer;
            return onPlayer;
        }
        return null;
    }

    function resolveDeflectComponent(player) {
        if (player === cachedDeflectCompPawn && isValidUObject(cachedDeflectComp)) {
            return cachedDeflectComp;
        }
        const pp = safePathName(player) || safeName(player);
        if (pp && pp === cachedDeflectCompPath && isValidUObject(cachedDeflectComp)) {
            cachedDeflectCompPawn = player;
            return cachedDeflectComp;
        }
        try {
            const compCls = safeStaticClass("DeflectComponent");
            if (compCls && typeof player.GetComponentByClass === "function") {
                const comp = player.GetComponentByClass(compCls);
                if (isValidUObject(comp) && typeof comp.GetNearestValidReceivedFrame === "function") {
                    cachedDeflectCompPawn = player;
                    cachedDeflectCompPath = pp;
                    cachedDeflectComp = comp;
                    return comp;
                }
            }
        } catch (_) {}
        return null;
    }

    function ensureDodgeFrameListener(world, player) {
        if (!isValidUObject(player)) return false;
        if (player === framePawn && isValidUObject(frameListen)) return true;
        const pp = safePathName(player) || safeName(player);
        if (!pp) return false;
        if (framePawnPath === pp && isValidUObject(frameListen)) {
            framePawn = player;
            return true;
        }

        try {
            const WaitAsync = safeUEType("AbilityAsync_WaitGameplayEvent");
            if (!WaitAsync || typeof WaitAsync.WaitGameplayEventToActor !== "function") return false;
            const listen = WaitAsync.WaitGameplayEventToActor(player, makeGameplayTag(DODGE_DEFENDER_EVENT_TAG), false, false);
            if (!listen) return false;
            listen.EventReceived.Add(() => {
                watchActive = true;
                frameUntilGameSec = getGameTimeSeconds(world) + DODGE_FRAME_WATCH_S;
            });
            listen.Activate();
            frameListen = listen;
            framePawn = player;
            framePawnPath = pp;
            frameTried = [];
            watchActive = false;
            frameUntilGameSec = 0;
            if (logger) logger.event("DODGE_BRIDGE", "Bound dodge frame event listener on " + safeName(player));
            return true;
        } catch (_) {
            return false;
        }
    }

    function checkPerfectEvadeBridge(player, nowMs, enabled, world) {
        if (!enabled || !isValidUObject(player)) return false;
        if (nowMs - lastBridgeTriggerMs < EVADE_BRIDGE_DEBOUNCE_MS) return false;

        const asc = player.AbilitySystemComponent && isValidUObject(player.AbilitySystemComponent)
            ? player.AbilitySystemComponent
            : getAbilitySystemComponent(player);
        if (!asc || typeof asc.HasMatchingGameplayTag !== "function") return false;

        try {
            const deflectComp = resolveDeflectComponent(player);
            let frameHandle = -1;
            if (deflectComp) {
                const gameSec = isValidUObject(world) ? getGameTimeSeconds(world) : (nowMs / 1000);
                if (frameUntilGameSec > 0 && gameSec > frameUntilGameSec) {
                    watchActive = false;
                    return false;
                }
                const puerts = getPuerts();
                const outRef = puerts.$ref(undefined);
                frameHandle = deflectComp.GetNearestValidReceivedFrame(360, 9999, true, -1, outRef);
                if (typeof frameHandle !== "number" || frameHandle < 0) {
                    frameTried = [];
                    return false;
                }
                if (frameTried.includes(frameHandle)) return false;
            } else {
                const hasDodgeDefenderFrame = asc.HasMatchingGameplayTag(makeGameplayTag(DODGE_DEFENDER_EVENT_TAG));
                if (!hasDodgeDefenderFrame) return false;
            }

            const hasPerfectDash = asc.HasMatchingGameplayTag(makeGameplayTag(PERFECT_DASH_STATE_TAG))
                || asc.HasMatchingGameplayTag(makeGameplayTag("Buff.PerfectDash"))
                || readProp(player, ["bPerfectDashActive"]) === true;
            if (!hasPerfectDash) return false;

            if (!cachedDodgeTag) cachedDodgeTag = makeGameplayTag(PERFECT_DODGE_ABILITY_TAG);
            if (asc.HasMatchingGameplayTag(cachedDodgeTag)) return false;
            if (isSwitchOrGuardPointRunning(player)) return false;

            const ownerTarget = resolveAbilityInputTarget(player, asc);
            if (!ownerTarget) return false;

            const iaDodge = resolveDodgeInput(player);
            if (frameHandle >= 0) frameTried.push(frameHandle);
            const triggered = !!ownerTarget.TryActivateExternalActionAbilityInterruptLowerByTag(cachedDodgeTag, iaDodge, -5);
            if (triggered) {
                lastBridgeTriggerMs = nowMs;
                if (logger) logger.event("DEFENSE", "Bridged PerfectDodge safely" + (frameHandle >= 0 ? " frame#" + frameHandle : ""));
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

    function tick(player, cfg, isSlowMoActive, nowMs, world) {
        markSlowMoActivity(isSlowMoActive, nowMs);
        const boostAllowed = cfg.AssistScope !== "SlowMoOnly" || isSlowMoActive || nowMs < graceUntilMs;

        const parryTarget = boostAllowed ? parseWindowMultiplier(cfg.ParryWindow, true) : 1.0;
        const evadeTarget = boostAllowed ? parseWindowMultiplier(cfg.EvadeWindow, false) : 1.0;
        const spamCdMode = boostAllowed ? cfg.SpamGuardCd : "Game";
        const key = [boostAllowed ? 1 : 0, parryTarget, evadeTarget, spamCdMode].join("|");
        const changed = key !== lastAppliedKey;

        if (changed || (parryTarget === "always" && nowMs >= nextAlwaysCheckMs)) {
            const asc = isValidUObject(player) ? getAbilitySystemComponent(player) : null;
            if (changed) {
                if (parryTarget === "always") {
                    applyCombatConfigs(1.0, spamCdMode);
                    if (asc) keepAlwaysPerfect(player, asc);
                    nextAlwaysCheckMs = nowMs + ALWAYS_CHECK_INTERVAL_MS;
                } else {
                    if (asc) dropAlwaysPerfect(player, asc);
                    applyCombatConfigs(parryTarget, spamCdMode);
                }
                applyPerfectDashScaling(evadeTarget);
                lastAppliedKey = key;
            } else {
                nextAlwaysCheckMs = nowMs + ALWAYS_CHECK_INTERVAL_MS;
                if (asc) keepAlwaysPerfect(player, asc);
            }
        }

        if (changed || nowMs >= nextSwtScanMs) {
            nextSwtScanMs = nowMs + SWT_SCAN_INTERVAL_MS;
            if (isValidUObject(player)) {
                applyDeflectFramesOnPlayer(player, parryTarget);
            }
            if (!loggedProbe && isValidUObject(player) && logger) {
                loggedProbe = true;
                logger.event(
                    "PROBE",
                    "Defense combatConfigs=" + configBackups.size
                    + " perfectDashCdo=" + isValidUObject(perfectDashCdo)
                    + " deflectFrames=" + deflectFrameBackups.size
                );
            }
        }

        const bridgeActive = boostAllowed && cfg.PerfectEvadeAssist && cfg.EvadeWindow !== "Off";
        if (bridgeActive && isValidUObject(player)) {
            const hasListener = ensureDodgeFrameListener(world, player);
            if (!hasListener || watchActive) {
                checkPerfectEvadeBridge(player, nowMs, true, world);
            }
        }
    }

    function resetForWorldChange() {
        deflectFrameBackups.clear();
        frameListen = null;
        framePawn = null;
        framePawnPath = "";
        frameUntilGameSec = 0;
        frameTried = [];
        watchActive = false;
        cachedDeflectComp = null;
        cachedDeflectCompPawn = null;
        cachedDeflectCompPath = "";
        alwaysPawnPath = "";
        alwaysViaLoose = false;
        lastAppliedKey = "";
        nextSwtScanMs = 0;
        nextAlwaysCheckMs = 0;
        graceUntilMs = 0;
        cachedDodgeInput = undefined;
        loggedProbe = false;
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
            if (isValidUObject(rec.tl) && isValidUObject(rec.act)) {
                if (rec.target === rec.act && rec.act !== rec.ev) {
                    try { rec.act[rec.field] = rec.baseDur; } catch (_) {}
                } else if (!writeTArrayStructField(rec.list, rec.index, rec.field, rec.baseDur)) {
                    writeProp(rec.ev, [rec.field], rec.baseDur);
                }
            }
        }

        const asc = getAbilitySystemComponent(player);
        if (isValidUObject(player) && asc) {
            dropAlwaysPerfect(player, asc);
        }
        resetForWorldChange();
    }

    return {
        SLOWMO_GRACE_MS,
        tick,
        resetForWorldChange,
        restoreAll,
        isSwitchOrGuardPointRunning,
        checkPerfectEvadeBridge,
        ensureDodgeFrameListener,
        markSlowMoActivity,
        parseWindowMultiplier
    };
}

module.exports = {
    SLOWMO_GRACE_MS,
    ALWAYS_DODGE_MAX_S,
    SWT_DEFLECT_MAX_S,
    createDefenseManager,
    parseWindowMultiplier
};
