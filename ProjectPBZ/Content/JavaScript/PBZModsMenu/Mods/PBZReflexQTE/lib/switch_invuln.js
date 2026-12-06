"use strict";

/**
 * Generic all-weapon switch-counter (*_SWT*) invulnerability repair module.
 *
 * Repairs two structural gaps across all switch-weapon counter timelines:
 * 1) Seals micro-gaps (< 60ms) between consecutive GAA_DodgeInvulnerable_C windows.
 * 2) On timelines containing GAA_InSpecialPerform_C, extends performance-phase
 *    GAA_DodgeInvulnerable_C and paired LGAAction_GameplayTags (baseline duration >= 0.8s)
 *    to the montage end so special counter animations are fully protected.
 *
 * Strict invariants:
 * - Startup GP invulnerability windows (~0.396s - 0.454s, baseDur < 0.8s) and startup
 *   gameplay tags are NEVER stretched to montage end.
 * - GAA_InSpecialPerform_C itself is NEVER modified.
 */

const {
    isValidUObject,
    safeName,
    safeClassName,
    readProp,
    writeProp,
    getAbilitySystemComponent,
    arrayLikeToJs,
    getAbilitySpecs,
    getSpecAbilityInstances
} = require("./ue_utils");

const START_FIELDS = ["StartTime", "BeginTime", "TriggerTime", "Time"];
const DURATION_FIELDS = ["Duration", "Length", "ActiveDuration"];

const MAX_MICRO_GAP_SEC = 0.060;
const MIN_MICRO_GAP_SEC = 0.0005;
const PERFORM_MIN_BASE_DUR_SEC = 0.8;
const TAG_PAIR_TOLERANCE_SEC = 0.05;

function readTiming(action) {
    const start = readProp(action, START_FIELDS);
    const dur = readProp(action, DURATION_FIELDS);
    return {
        start: Number.isFinite(start) ? start : 0,
        dur: Number.isFinite(dur) ? dur : 0
    };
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
            if (!/_SWT/i.test(abName)) continue;

            const tlCandidates = [];
            const direct = readProp(ability, ["Timeline", "LGATimeline", "ActionTimeline"]);
            if (direct) tlCandidates.push(direct);
            for (const tl of arrayLikeToJs(readProp(ability, ["Timelines", "TimelineList"]))) {
                if (tl) tlCandidates.push(tl);
            }

            for (let tIdx = 0; tIdx < tlCandidates.length; tIdx++) {
                const tl = tlCandidates[tIdx];
                if (!isValidUObject(tl)) continue;
                const tlKey = (safeClassName(ability) || abName) + "::" + (safeName(tl) || ("tl" + tIdx));
                if (seen.has(tlKey)) continue;
                seen.add(tlKey);
                out.push({ key: tlKey, tl, ability });
            }
        }
    }
    return out;
}

function getActionsInTimeline(tl) {
    const actions = [];
    for (const a of arrayLikeToJs(readProp(tl, ["Actions", "ActionList", "TimelineActions"]))) {
        if (isValidUObject(a)) actions.push(a);
    }
    for (const tr of arrayLikeToJs(readProp(tl, ["Tracks", "ActionTracks", "Sections"]))) {
        if (!tr) continue;
        for (const a of arrayLikeToJs(readProp(tr, ["Actions", "Items", "Events"]))) {
            if (isValidUObject(a)) actions.push(a);
        }
    }
    return actions;
}

function computeMontageEnd(tl, ability, actions) {
    let maxEnd = 0;
    const tlLen = readProp(tl, ["SequenceLength", "MontageLength", "TotalLength", "Duration", "Length"]);
    if (Number.isFinite(tlLen) && tlLen > maxEnd) maxEnd = tlLen;

    const montage = readProp(tl, ["Montage", "AnimMontage"]) || readProp(ability, ["CurrentMontage", "Montage"]);
    if (isValidUObject(montage)) {
        const mLen = readProp(montage, ["SequenceLength", "PlayLength"]);
        if (Number.isFinite(mLen) && mLen > maxEnd) maxEnd = mLen;
        try {
            if (typeof montage.GetPlayLength === "function") {
                const pl = montage.GetPlayLength();
                if (Number.isFinite(pl) && pl > maxEnd) maxEnd = pl;
            }
        } catch (_) {}
    }

    for (const act of actions) {
        const { start, dur } = readTiming(act);
        if (start + dur > maxEnd) maxEnd = start + dur;
    }
    return maxEnd;
}

function createSwitchInvulnManager(logger) {
    const baselineDurations = new Map();
    const patchedSignatures = new Set();
    let lastScanMs = 0;
    let loggedProbe = false;

    function getOrSaveBaseline(actionKey, action) {
        let rec = baselineDurations.get(actionKey);
        if (!rec) {
            const { start, dur } = readTiming(action);
            if (!Number.isFinite(dur) || dur <= 0) return null;
            rec = { action, start, baseDur: dur };
            baselineDurations.set(actionKey, rec);
        }
        return rec;
    }

    function applyDuration(actionKey, action, newDur, label) {
        const rec = getOrSaveBaseline(actionKey, action);
        if (!rec) return false;
        const current = readTiming(action).dur;
        if (Math.abs(current - newDur) < 0.0005) return false;
        if (writeProp(action, DURATION_FIELDS, newDur)) {
            if (logger && !patchedSignatures.has(actionKey)) {
                patchedSignatures.add(actionKey);
                logger.event("SWITCH_INVULN", label + " " + actionKey + " " + rec.baseDur.toFixed(3) + "s -> " + newDur.toFixed(3) + "s");
            }
            return true;
        }
        return false;
    }

    function processTimeline(entry) {
        const { key, tl, ability } = entry;
        const actions = getActionsInTimeline(tl);
        if (!actions.length) return;

        const invulnList = [];
        const tagList = [];
        let hasSpecialPerform = false;

        for (let i = 0; i < actions.length; i++) {
            const act = actions[i];
            const cls = safeClassName(act);
            const actionKey = key + "::" + i;

            if (/GAA_InSpecialPerform/i.test(cls)) {
                // Invariant: NEVER modify GAA_InSpecialPerform_C duration
                hasSpecialPerform = true;
                continue;
            }

            if (/GAA_DodgeInvulnerable/i.test(cls)) {
                const rec = getOrSaveBaseline(actionKey, act);
                if (rec) invulnList.push({ actionKey, act, start: rec.start, baseDur: rec.baseDur });
            } else if (/LGAAction_GameplayTags/i.test(cls)) {
                const rec = getOrSaveBaseline(actionKey, act);
                if (rec) tagList.push({ actionKey, act, start: rec.start, baseDur: rec.baseDur });
            }
        }

        if (!invulnList.length) return;
        invulnList.sort((a, b) => a.start - b.start);

        const montageEnd = hasSpecialPerform ? computeMontageEnd(tl, ability, actions) : 0;

        // Pass 1: Extend special-perform phase invulnerability (baseDur >= 0.8s) + paired tags
        const extendedStarts = [];
        if (hasSpecialPerform && montageEnd > 0) {
            for (const inv of invulnList) {
                // Invariant: never stretch startup GP window (< 0.8s)
                if (inv.baseDur < PERFORM_MIN_BASE_DUR_SEC) continue;
                const desiredDur = Math.max(inv.baseDur, montageEnd - inv.start);
                if (desiredDur > inv.baseDur + 0.0005) {
                    applyDuration(inv.actionKey, inv.act, desiredDur, "SpecialPerformInvuln");
                    extendedStarts.push(inv.start);
                }
            }
            for (const tagAct of tagList) {
                if (tagAct.baseDur < PERFORM_MIN_BASE_DUR_SEC) continue;
                const paired = extendedStarts.some((s) => Math.abs(tagAct.start - s) <= TAG_PAIR_TOLERANCE_SEC);
                if (!paired) continue;
                const desiredDur = Math.max(tagAct.baseDur, montageEnd - tagAct.start);
                if (desiredDur > tagAct.baseDur + 0.0005) {
                    applyDuration(tagAct.actionKey, tagAct.act, desiredDur, "SpecialPerformTags");
                }
            }
        }

        // Pass 2: Seal micro-gaps (< 60ms) between consecutive GAA_DodgeInvulnerable_C windows
        for (let i = 0; i < invulnList.length - 1; i++) {
            const cur = invulnList[i];
            const nxt = invulnList[i + 1];
            const curEffectiveDur = readTiming(cur.act).dur;
            const curEnd = cur.start + curEffectiveDur;
            const gap = nxt.start - curEnd;
            if (gap > MIN_MICRO_GAP_SEC && gap < MAX_MICRO_GAP_SEC) {
                const bridgedDur = nxt.start - cur.start;
                applyDuration(cur.actionKey, cur.act, bridgedDur, "GapBridge(" + Math.round(gap * 1000) + "ms)");
            }
        }
    }

    function tick(player, enabled, nowMs) {
        if (!enabled) {
            if (baselineDurations.size > 0) restoreAll();
            return;
        }
        if (!isValidUObject(player)) return;
        if (nowMs - lastScanMs < 500) return;
        lastScanMs = nowMs;

        const timelines = collectPlayerSwitchTimelines(player);
        if (!loggedProbe && timelines.length > 0 && logger) {
            loggedProbe = true;
            logger.event("PROBE", "SwitchInvuln timelines=" + timelines.length);
        }
        for (const entry of timelines) {
            processTimeline(entry);
        }
    }

    function restoreAll() {
        for (const rec of baselineDurations.values()) {
            if (isValidUObject(rec.action)) {
                writeProp(rec.action, DURATION_FIELDS, rec.baseDur);
            }
        }
        baselineDurations.clear();
        patchedSignatures.clear();
    }

    return {
        tick,
        processTimeline,
        restoreAll,
        getPatchedCount: () => patchedSignatures.size
    };
}

module.exports = {
    createSwitchInvulnManager,
    MAX_MICRO_GAP_SEC,
    PERFORM_MIN_BASE_DUR_SEC
};
