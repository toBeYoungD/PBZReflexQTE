"use strict";

/**
 * Generic all-weapon switch-counter (*_SWT* / SwitchWeapon / GuardPoint)
 * invulnerability repair module for PBZReflexQTE.
 *
 * Repairs two structural gaps across all switch-weapon counter timelines:
 * 1) Seals micro-gaps (1ms < gap <= 60ms) between consecutive GAA_DodgeInvulnerable_C
 *    windows with a 10ms overlap (+0.01s) via UE5 TArray struct Set() write-back.
 * 2) On timelines containing GAA_InSpecialPerform_C, extends performance-phase
 *    GAA_DodgeInvulnerable_C and paired LGAAction_GameplayTags (baseline duration >= 0.8s)
 *    to montage end (capped at 4.0s) so special counter animations remain invulnerable.
 *
 * Strict invariants:
 * - Startup GP invulnerability windows (< 0.8s) and startup tags are never stretched to montage end.
 * - GAA_InSpecialPerform_C itself is never modified.
 */

const {
    safeUEType,
    isValidUObject,
    safeName,
    safeClassName,
    safePathName,
    readProp,
    readEventDuration,
    writeTArrayStructField,
    getAbilitySystemComponent,
    arrayLikeToJs,
    getAbilitySpecs,
    getSpecAbilityInstances,
    findObjectSafe,
    extractActionEvent
} = require("./ue_utils");

const SWT_ABILITY_RE = /_SWT|SwitchWeapon|GuardPoint/i;
const SWT_TIMELINE_NAMES = ["Main", "Main_Switch", "Slash", "Counter", "Success", "Special", "GP", "Power", "Finish"];
const START_FIELDS = ["StartTime", "BeginTime", "TriggerTime", "Time"];

const MAX_MICRO_GAP_SEC = 0.060;
const MIN_MICRO_GAP_SEC = 0.001;
const GAP_OVERLAP_SEC = 0.010;
const PERFORM_MIN_BASE_DUR_SEC = 0.8;
const PERF_INVULN_CAP_SEC = 4.0;
const TAG_PAIR_TOLERANCE_SEC = 0.1;

function readTiming(item) {
    const ev = item && item.ev !== undefined ? item.ev : item;
    const act = item && item.act !== undefined ? item.act : item;
    const startRaw = readProp(ev, START_FIELDS);
    const fallbackStart = startRaw !== undefined ? startRaw : readProp(act, START_FIELDS);
    const { field, value: dur, target } = readEventDuration(ev, act);
    return {
        start: Number.isFinite(Number(fallbackStart)) ? Number(fallbackStart) : 0,
        dur: Number.isFinite(dur) ? dur : 0,
        field,
        target
    };
}

function writeItemDuration(item, field, newDur) {
    if (item && item.list && item.index !== undefined && field) {
        if (item.target && item.target === item.act && item.act !== item.ev) {
            try {
                item.act[field] = newDur;
                return true;
            } catch (_) {
                return false;
            }
        }
        return writeTArrayStructField(item.list, item.index, field, newDur);
    }
    const target = (item && item.target) || (item && item.ev) || (item && item.act);
    if (target && field) {
        try {
            target[field] = newDur;
            return true;
        } catch (_) {}
    }
    return false;
}

function discoverTimelinesForAbility(ability) {
    const out = [];
    const seen = new Set();
    const addTl = (tl, label) => {
        if (!isValidUObject(tl)) return;
        const p = safePathName(tl) || safeName(tl) || label;
        if (seen.has(p)) return;
        seen.add(p);
        out.push({ tl, tlPath: p, tlName: safeName(tl) || label });
    };

    for (const tlName of SWT_TIMELINE_NAMES) {
        let foundByName = false;
        if (typeof ability.GetTimelineByName === "function") {
            try {
                const directTl = ability.GetTimelineByName(tlName);
                if (isValidUObject(directTl)) {
                    addTl(directTl, tlName);
                    foundByName = true;
                }
            } catch (_) {}
        }
        if (!foundByName) {
            let clsPath = "";
            try {
                if (typeof ability.GetClass === "function") clsPath = safePathName(ability.GetClass());
            } catch (_) { clsPath = ""; }
            if (clsPath) {
                addTl(findObjectSafe(clsPath + ":" + tlName), tlName);
            }
        }
    }

    if (typeof ability.GetPlayTimelineTask === "function") {
        try {
            const task = ability.GetPlayTimelineTask();
            const taskTl = task ? readProp(task, ["Timeline"]) : undefined;
            addTl(taskTl, "PlayTask");
        } catch (_) {}
    }

    const direct = readProp(ability, ["Timeline", "LGATimeline", "ActionTimeline", "ActiveTimeline"]);
    if (direct) addTl(direct, "Direct");

    for (const tl of arrayLikeToJs(readProp(ability, ["Timelines", "TimelineList", "ActionTimelines"]))) {
        addTl(tl, "List");
    }

    return out;
}

function collectPlayerSwitchTimelines(player) {
    const out = [];
    const asc = getAbilitySystemComponent(player);
    if (!asc) return out;

    const specs = getAbilitySpecs(asc);
    const seen = new Set();

    for (let sIdx = 0; sIdx < specs.length; sIdx++) {
        const spec = specs[sIdx];
        const instances = getSpecAbilityInstances(spec);
        for (const ability of instances) {
            const abName = safeClassName(ability) + " " + safeName(ability);
            if (!SWT_ABILITY_RE.test(abName)) continue;

            const discovered = discoverTimelinesForAbility(ability);
            for (const entry of discovered) {
                if (seen.has(entry.tlPath)) continue;
                seen.add(entry.tlPath);
                out.push({
                    key: (safeClassName(ability) || abName) + "#" + entry.tlName,
                    tlPath: entry.tlPath,
                    tl: entry.tl,
                    ability
                });
            }
        }
    }
    return out;
}

function getGroupedActionsInTimeline(tl, tlName) {
    const groups = [];
    const collectList = (groupLabel, listContainer) => {
        if (!listContainer) return;
        const arrItems = arrayLikeToJs(listContainer);
        if (!arrItems.length) return;
        const items = [];
        for (let i = 0; i < arrItems.length; i++) {
            const unwrapped = extractActionEvent(arrItems[i]);
            if (unwrapped) {
                items.push({
                    tl,
                    list: listContainer,
                    index: i,
                    ev: unwrapped.ev,
                    act: unwrapped.act
                });
            }
        }
        if (items.length) groups.push({ groupName: groupLabel, items });
    };

    collectList(tlName || "Main", readProp(tl, ["Actions", "ActionList", "TimelineActions", "ActionEvents", "Events"]));

    const layers = arrayLikeToJs(readProp(tl, ["RoleLayers"]));
    for (let lIdx = 0; lIdx < layers.length; lIdx++) {
        const layer = layers[lIdx];
        if (layer) collectList((tlName || "Main") + ".L" + lIdx, readProp(layer, ["Actions", "ActionList", "TimelineActions"]));
    }

    const tracks = arrayLikeToJs(readProp(tl, ["Tracks", "ActionTracks", "Sections"]));
    for (let tIdx = 0; tIdx < tracks.length; tIdx++) {
        const tr = tracks[tIdx];
        if (tr) collectList((tlName || "Main") + ".T" + tIdx, readProp(tr, ["Actions", "Items", "Events", "ActionEvents"]));
    }

    return groups;
}

function computeGroupMontageEnd(tl, ability, items) {
    let montageEventEnd = 0;
    for (const item of items) {
        const cls = safeClassName(item.act);
        if (cls === "LGAAction_PlayMontage" || cls === "GAAction_ActionPhase_C") {
            const { start, dur } = readTiming(item);
            if (dur > 0) montageEventEnd = Math.max(montageEventEnd, start + dur);
        }
    }
    if (montageEventEnd > 0) return montageEventEnd;

    let fallbackEnd = 0;
    const tlLen = readProp(tl, ["SequenceLength", "MontageLength", "TotalLength", "Duration", "Length"]);
    if (Number.isFinite(tlLen) && tlLen > fallbackEnd) fallbackEnd = tlLen;

    const montages = [];
    const directMontage = readProp(tl, ["Montage", "AnimMontage"]) || readProp(ability, ["CurrentMontage", "Montage"]);
    if (directMontage) montages.push(directMontage);
    for (const item of items) {
        const actMontage = readProp(item.act, ["MontageToPlay", "Montage", "AnimMontage"]);
        if (actMontage) montages.push(actMontage);
    }
    for (const montage of montages) {
        if (!isValidUObject(montage)) continue;
        const mLen = readProp(montage, ["SequenceLength", "PlayLength"]);
        if (Number.isFinite(mLen) && mLen > fallbackEnd) fallbackEnd = mLen;
        try {
            if (typeof montage.GetPlayLength === "function") {
                const pl = montage.GetPlayLength();
                if (Number.isFinite(pl) && pl > fallbackEnd) fallbackEnd = pl;
            }
        } catch (_) {}
    }

    return fallbackEnd;
}

function createSwitchInvulnManager(logger) {
    const baselineDurations = new Map();
    const recordedTimelines = new Map();
    const patchedSignatures = new Set();
    let lastScanMs = 0;
    let loggedProbe = false;

    function getOrSaveBaseline(actionKey, item) {
        const { start, dur, field, target } = readTiming(item);
        if (!field || !Number.isFinite(dur) || dur <= 0) return null;
        let rec = baselineDurations.get(actionKey);
        if (!rec || Math.abs(dur - rec.wroteDur) > 1e-4) {
            rec = {
                tl: item.tl,
                list: item.list,
                index: item.index,
                ev: item.ev,
                act: item.act,
                target,
                field,
                start,
                baseDur: dur,
                wroteDur: dur
            };
            baselineDurations.set(actionKey, rec);
        } else {
            rec.tl = item.tl;
            rec.list = item.list;
            rec.index = item.index;
            rec.ev = item.ev;
            rec.act = item.act;
            rec.target = target;
            rec.field = field;
        }
        return rec;
    }

    function applyDuration(actionKey, item, newDur, label) {
        const rec = getOrSaveBaseline(actionKey, item);
        if (!rec) return false;
        const current = readTiming(item).dur;
        if (Math.abs(current - newDur) <= 1e-4) {
            rec.wroteDur = current;
            return false;
        }
        if (writeItemDuration({ list: item.list, index: item.index, ev: item.ev, act: item.act, target: rec.target }, rec.field, newDur)) {
            let readBack = NaN;
            if (item.list && typeof item.list.Get === "function" && rec.target !== item.act) {
                try {
                    const freshEv = item.list.Get(item.index);
                    if (freshEv && freshEv[rec.field] !== undefined) {
                        readBack = Number(freshEv[rec.field]);
                    }
                } catch (_) {}
            } else {
                readBack = readTiming(item).dur;
            }
            rec.wroteDur = Number.isFinite(readBack) ? readBack : newDur;
            if (logger && !patchedSignatures.has(actionKey)) {
                patchedSignatures.add(actionKey);
                logger.event("SWITCH_INVULN", label + " " + actionKey + " " + rec.baseDur.toFixed(3) + "s -> " + rec.wroteDur.toFixed(3) + "s");
            }
            return true;
        }
        return false;
    }

    function processTimeline(entry, enableOverride) {
        const enable = enableOverride === undefined ? true : !!enableOverride;
        const { key, tlPath, tl, ability } = entry;
        if (!isValidUObject(tl)) return;
        const tlId = tlPath || safePathName(tl) || key;
        recordedTimelines.set(tlId, { key, tlPath: tlId, tl, ability });

        const groups = getGroupedActionsInTimeline(tl, safeName(tl) || key);
        for (const group of groups) {
            const items = group.items;
            const invulnList = [];
            const tagList = [];
            let hasSpecialPerform = false;

            for (let i = 0; i < items.length; i++) {
                const item = items[i];
                const cls = safeClassName(item.act);
                const actPath = safePathName(item.act) || safeName(item.act) || ("idx" + i);
                const actionKey = tlId + "|" + group.groupName + "|" + actPath + "#" + i;

                if (/GAA_InSpecialPerform/i.test(cls)) {
                    // Strict invariant: never modify GAA_InSpecialPerform_C duration
                    hasSpecialPerform = true;
                    continue;
                }

                if (/GAA_DodgeInvulnerable/i.test(cls)) {
                    const rec = getOrSaveBaseline(actionKey, item);
                    if (rec) invulnList.push({ actionKey, item, start: rec.start, rec });
                } else if (/LGAAction_GameplayTags/i.test(cls)) {
                    const rec = getOrSaveBaseline(actionKey, item);
                    if (rec) tagList.push({ actionKey, item, start: rec.start, rec });
                }
            }

            if (!invulnList.length) continue;
            invulnList.sort((a, b) => a.start - b.start);

            // Rule A: Seal micro-gaps (1ms < gap <= 60ms) between consecutive GAA_DodgeInvulnerable_C
            for (let i = 0; i + 1 < invulnList.length; i++) {
                const cur = invulnList[i];
                const nxt = invulnList[i + 1];
                const gap = nxt.start - (cur.start + cur.rec.baseDur);
                if (gap > MIN_MICRO_GAP_SEC && gap <= MAX_MICRO_GAP_SEC) {
                    const want = enable ? ((nxt.start - cur.start) + GAP_OVERLAP_SEC) : cur.rec.baseDur;
                    applyDuration(cur.actionKey, cur.item, want, "GapBridge(" + Math.round(gap * 1000) + "ms)");
                }
            }

            // Rule B: Extend special-perform phase invulnerability (baseDur >= 0.8s) + paired tags
            if (hasSpecialPerform) {
                let perfItem = null;
                for (let i = invulnList.length - 1; i >= 0; i--) {
                    if (invulnList[i].rec.baseDur >= PERFORM_MIN_BASE_DUR_SEC) {
                        perfItem = invulnList[i];
                        break;
                    }
                }
                if (perfItem) {
                    const montageEnd = computeGroupMontageEnd(tl, ability, items);
                    const endTarget = montageEnd > perfItem.start
                        ? Math.min(PERF_INVULN_CAP_SEC, montageEnd)
                        : Math.min(PERF_INVULN_CAP_SEC, perfItem.start + perfItem.rec.baseDur + 1.2);
                    const want = enable ? Math.max(perfItem.rec.baseDur, endTarget - perfItem.start) : perfItem.rec.baseDur;
                    applyDuration(perfItem.actionKey, perfItem.item, want, "SpecialPerformInvuln");

                    for (const tagAct of tagList) {
                        if (tagAct.rec.baseDur < PERFORM_MIN_BASE_DUR_SEC) continue;
                        if (Math.abs(tagAct.start - perfItem.start) > TAG_PAIR_TOLERANCE_SEC) continue;
                        const tagWant = enable ? Math.max(tagAct.rec.baseDur, endTarget - tagAct.start) : tagAct.rec.baseDur;
                        applyDuration(tagAct.actionKey, tagAct.item, tagWant, "SpecialPerformTags");
                    }
                }
            }
        }
    }

    function patchActiveSwitchAbility(player, abilityName, enabled) {
        if (!enabled || !isValidUObject(player)) return false;
        const asc = getAbilitySystemComponent(player);
        if (!asc) return false;
        const specs = getAbilitySpecs(asc);
        for (const spec of specs) {
            const instances = getSpecAbilityInstances(spec);
            for (const ab of instances) {
                const nm = safeClassName(ab) || safeName(ab);
                if (!nm || (abilityName && nm !== abilityName && !nm.includes(abilityName))) continue;
                const discovered = discoverTimelinesForAbility(ab);
                for (const entry of discovered) {
                    processTimeline({
                        key: nm + "#" + entry.tlName,
                        tlPath: entry.tlPath,
                        tl: entry.tl,
                        ability: ab
                    }, true);
                }
                if (discovered.length) return true;
            }
        }
        return false;
    }

    function tick(player, enabled, nowMs) {
        if (!enabled) {
            if (baselineDurations.size > 0) restoreAll();
            return;
        }
        if (!isValidUObject(player)) return;
        if (lastScanMs === 0) {
            lastScanMs = nowMs - 5000;
        } else if (nowMs - lastScanMs < 10000) {
            return;
        } else {
            lastScanMs = nowMs;
        }

        const timelines = collectPlayerSwitchTimelines(player);
        for (const entry of timelines) {
            processTimeline(entry, true);
        }
        if (!loggedProbe && timelines.length > 0 && logger) {
            loggedProbe = true;
            logger.event("PROBE", "SwitchInvuln timelines=" + timelines.length + " patched=" + patchedSignatures.size);
        }
    }

    function resetForWorldChange() {
        baselineDurations.clear();
        recordedTimelines.clear();
        patchedSignatures.clear();
        loggedProbe = false;
        lastScanMs = 0;
    }

    function restoreAll() {
        for (const rec of baselineDurations.values()) {
            if (isValidUObject(rec.tl) && isValidUObject(rec.act)) {
                writeItemDuration(rec, rec.field, rec.baseDur);
            }
        }
        resetForWorldChange();
    }

    return {
        tick,
        processTimeline,
        patchActiveSwitchAbility,
        resetForWorldChange,
        restoreAll,
        getPatchedCount: () => patchedSignatures.size
    };
}

module.exports = {
    SWT_TIMELINE_NAMES,
    createSwitchInvulnManager,
    MAX_MICRO_GAP_SEC,
    MIN_MICRO_GAP_SEC,
    GAP_OVERLAP_SEC,
    PERFORM_MIN_BASE_DUR_SEC,
    PERF_INVULN_CAP_SEC,
    TAG_PAIR_TOLERANCE_SEC
};
