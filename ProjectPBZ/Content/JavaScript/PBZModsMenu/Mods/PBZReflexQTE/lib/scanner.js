"use strict";

/**
 * Enemy combat attack scanner for PBZReflexQTE.
 * Scans nearby hostile characters' active GAS ability timelines for
 * standard red/blue warning particles and DeflectBulletType (2=blue, 3=red, 4=dark)
 * judgment events, while filtering allied/friendly NPCs cleanly.
 */

const {
    safeStaticClass,
    isValidUObject,
    safeName,
    safeClassName,
    safePathName,
    getGameTimeSeconds,
    readProp,
    readEventDuration,
    getAbilitySystemComponent,
    arrayLikeToJs,
    getAbilitySpecs,
    getSpecAbilityInstances,
    isAbilitySpecActive,
    getAllActorsOfClass,
    makeGameplayTag,
    extractActionEvent
} = require("./ue_utils");

const MAX_SCAN_DIST_CM = 2500;
const ENEMY_RESCAN_MS = 500;
const LOOKBACK_WINDOW_SEC = 1.0;
const GLOW_END_TOLERANCE_SEC = 0.06;
const STD_COVER_AFTER_SEC = 0.15;
const JUDGE_LOOKAHEAD_SEC = 1.5;
const JUDGE_TAIL_GAME_MS = 30;
const NO_JUDGE_TAIL_REAL_MS = 120;
const TRIGGER_EARLY_TOL_SEC = 0.004;
const TRIGGER_LATE_TOL_SEC = 0.15;
const EVENT_DEDUP_MS = 800;
const RETRIGGER_COOLDOWN_MS = 300;
const HOSTILE_CACHE_TTL_MS = 30000;
const MAX_SLOW_DURATION_MS = 4000;

const BULLET_COLOR_MAP = {
    2: "blue",
    3: "red",
    4: "dark"
};

const ALLY_CLASS_RE = /^BP_NPC_|NpcHelper|Ally|Partner|Companion|Friendly|FriendlyNPC|FriendlyBot|TeamMate/i;
const HOSTILE_OVERRIDE_RE = /(?:Enemy|Boss|Monster|PengMeng|MuXiaoKui|WanJun)/i;
const ALLY_ACTOR_TAG_RE = /Ally|Friendly|Companion|Partner/i;
const STD_ALERT_ACTION_RE = /WeaponParticle_BlueRedEye/i;
const STD_ALERT_EFFECT_RE = /NS_AttackAlert_(Red|Blue)(?:_\d+|\b)/i;

const TEAM_ID_FIELDS = ["TeamId", "TeamID", "CampType", "Camp", "FactionType", "Faction", "GroupId", "GroupID", "GenericTeamId"];

function readControllerSafe(actor) {
    try {
        if (typeof actor.GetController === "function") {
            const ctrl = actor.GetController();
            if (isValidUObject(ctrl)) return ctrl;
        }
    } catch (_) {}
    return null;
}

function readTeamId(actor) {
    if (!isValidUObject(actor)) return undefined;
    try {
        if (typeof actor.GetGenericTeamId === "function") {
            const g = actor.GetGenericTeamId();
            if (g && g.TeamID !== undefined) return Number(g.TeamID);
        }
    } catch (_) {}
    const direct = readProp(actor, TEAM_ID_FIELDS);
    if (typeof direct === "number" || typeof direct === "string") return direct;

    const ctrl = readControllerSafe(actor);
    if (ctrl) {
        try {
            if (typeof ctrl.GetGenericTeamId === "function") {
                const g = ctrl.GetGenericTeamId();
                if (g && g.TeamID !== undefined) return Number(g.TeamID);
            }
        } catch (_) {}
        const ctrlTeam = readProp(ctrl, TEAM_ID_FIELDS);
        if (typeof ctrlTeam === "number" || typeof ctrlTeam === "string") return ctrlTeam;
    }
    return undefined;
}

function tryAttitude(a, b) {
    if (!isValidUObject(a) || !isValidUObject(b)) return undefined;
    try {
        if (typeof a.GetTeamAttitudeTowards === "function") {
            const att = Number(a.GetTeamAttitudeTowards(b));
            if (Number.isFinite(att)) return att;
        }
    } catch (_) {}
    const ctrl = readControllerSafe(a);
    if (ctrl) {
        try {
            if (typeof ctrl.GetTeamAttitudeTowards === "function") {
                const att = Number(ctrl.GetTeamAttitudeTowards(b));
                if (Number.isFinite(att)) return att;
            }
        } catch (_) {}
    }
    return undefined;
}

function hasAllyTag(actor) {
    try {
        for (const tag of arrayLikeToJs(readProp(actor, ["Tags"]))) {
            if (ALLY_ACTOR_TAG_RE.test(String(tag))) return true;
        }
    } catch (_) {}
    try {
        if (typeof actor.HasMatchingGameplayTag === "function") {
            const checks = [
                "Character.Camp.Ally",
                "Character.Camp.Player",
                "Character.Faction.Ally",
                "Faction.Player"
            ];
            for (const tagName of checks) {
                if (actor.HasMatchingGameplayTag(makeGameplayTag(tagName))) return true;
            }
        }
    } catch (_) {}
    return false;
}

function evaluateHostility(actor, player) {
    if (!isValidUObject(actor) || actor === player) return { hostile: false, why: "self" };
    if (readProp(actor, ["bIsPlayerControlled", "IsPlayerControlled"]) === true) return { hostile: false, why: "player-ctrl" };
    try {
        if (typeof actor.IsPlayerControlled === "function" && actor.IsPlayerControlled()) {
            return { hostile: false, why: "IsPlayerControlled" };
        }
    } catch (_) {}

    const att = tryAttitude(actor, player);
    if (att === 0 || att === 1) return { hostile: false, why: "attitude=" + att };
    if (att === 2) return { hostile: true, why: "attitude=2" };

    const pAtt = tryAttitude(player, actor);
    if (pAtt === 0 || pAtt === 1) return { hostile: false, why: "p_attitude=" + pAtt };
    if (pAtt === 2) return { hostile: true, why: "p_attitude=2" };

    try {
        if (typeof actor.IsFriendly === "function" && actor.IsFriendly(player)) {
            return { hostile: false, why: "IsFriendly" };
        }
        if (typeof actor.IsHostile === "function") {
            const h = actor.IsHostile(player);
            if (h === false) return { hostile: false, why: "IsHostile=false" };
            if (h === true) return { hostile: true, why: "IsHostile=true" };
        }
    } catch (_) {}

    if (readProp(actor, ["bIsFriendly", "IsFriendly", "bIsAlly", "bAlly"]) === true) {
        return { hostile: false, why: "flag-friendly" };
    }

    const actorTeam = readTeamId(actor);
    const playerTeam = readTeamId(player);
    if (actorTeam !== undefined && playerTeam !== undefined && actorTeam === playerTeam) {
        return { hostile: false, why: "same-team=" + actorTeam };
    }

    if (hasAllyTag(actor)) return { hostile: false, why: "ally-tag" };

    const clsName = safeClassName(actor);
    if (HOSTILE_OVERRIDE_RE.test(clsName)) return { hostile: true, why: "hostile-class" };
    if (ALLY_CLASS_RE.test(clsName)) return { hostile: false, why: "ally-class" };

    return { hostile: true, why: "default" };
}

function isFriendlyNpc(actor, player) {
    return !evaluateHostility(actor, player).hostile;
}

function isActorDead(actor) {
    try {
        if (readProp(actor, ["bIsDead", "IsDead", "bDead"]) === true) return true;
        if (typeof actor.IsDead === "function" && actor.IsDead()) return true;
    } catch (_) {}
    return false;
}

function actorDistance(a, b) {
    try {
        if (typeof a.GetDistanceTo === "function") {
            const d = a.GetDistanceTo(b);
            if (Number.isFinite(d)) return d;
        }
        const locA = typeof a.K2_GetActorLocation === "function" ? a.K2_GetActorLocation() : a.ActorLocation;
        const locB = typeof b.K2_GetActorLocation === "function" ? b.K2_GetActorLocation() : b.ActorLocation;
        if (locA && locB) {
            const dx = locA.X - locB.X;
            const dy = locA.Y - locB.Y;
            const dz = locA.Z - locB.Z;
            return Math.sqrt(dx * dx + dy * dy + dz * dz);
        }
    } catch (_) {}
    return Infinity;
}

function readActionTiming(ev, act) {
    const startRaw = readProp(ev, ["StartTime", "BeginTime", "TriggerTime", "Time"]);
    const fallbackStart = startRaw !== undefined ? startRaw : readProp(act, ["StartTime", "BeginTime", "TriggerTime", "Time"]);
    const { value: dur } = readEventDuration(ev, act);
    return {
        start: Number.isFinite(Number(fallbackStart)) ? Number(fallbackStart) : 0,
        duration: Number.isFinite(dur) ? Math.max(0, dur) : 0
    };
}

function resolveActivePlayback(abilityObj, trackedElapsedSec) {
    if (abilityObj && typeof abilityObj.GetPlayTimelineTask === "function") {
        try {
            const task = abilityObj.GetPlayTimelineTask();
            const taskTl = task ? readProp(task, ["Timeline"]) : undefined;
            if (isValidUObject(task) && isValidUObject(taskTl)) {
                const curRaw = readProp(task, ["CurrentTime"]);
                const curTime = curRaw !== undefined ? Number(curRaw) : NaN;
                const taskId = safePathName(task) || safeName(task);
                const abId = safePathName(abilityObj) || safeName(abilityObj);
                const tlId = safePathName(taskTl) || safeName(taskTl);
                const playKey = (taskId ? taskId + "|" : "") + abId + "|" + tlId;
                return {
                    task,
                    timelines: [taskTl],
                    elapsed: Number.isFinite(curTime) ? curTime : (Number.isFinite(trackedElapsedSec) ? trackedElapsedSec : 0),
                    playKey
                };
            }
        } catch (_) {}
    }

    const timelines = [];
    const directTl = readProp(abilityObj, ["Timeline", "LGATimeline", "ActionTimeline", "ActiveTimeline"]);
    if (directTl) timelines.push(directTl);

    for (const tl of arrayLikeToJs(readProp(abilityObj, ["Timelines", "TimelineList"]))) {
        if (tl) timelines.push(tl);
    }

    const tl0 = timelines[0];
    const t = readProp(tl0, ["CurrentTime", "ElapsedTime", "PlayTime"]);
    const alt = readProp(abilityObj, ["CurrentTimelineTime", "ElapsedTime", "ActiveTime"]);
    let elapsed = 0;
    if (Number.isFinite(t) && t > 0) elapsed = t;
    else if (Number.isFinite(alt) && alt > 0) elapsed = alt;
    else {
        try {
            if (typeof abilityObj.GetCurrentTime === "function") {
                const v = abilityObj.GetCurrentTime();
                if (Number.isFinite(v) && v > 0) elapsed = v;
            }
        } catch (_) {}
        if (!elapsed && Number.isFinite(trackedElapsedSec)) elapsed = trackedElapsedSec;
    }

    return {
        task: null,
        timelines,
        elapsed,
        playKey: ""
    };
}

function extractGroupedActions(timelines) {
    const groups = [];
    for (let tlIdx = 0; tlIdx < timelines.length; tlIdx++) {
        const tl = timelines[tlIdx];
        const mainItems = [];
        for (const raw of arrayLikeToJs(readProp(tl, ["Actions", "ActionList", "TimelineActions", "ActionEvents", "Events"]))) {
            const unwrapped = extractActionEvent(raw);
            if (unwrapped) mainItems.push(unwrapped);
        }
        if (mainItems.length) groups.push({ groupName: "main" + tlIdx, items: mainItems });

        const layers = arrayLikeToJs(readProp(tl, ["RoleLayers"]));
        for (let lIdx = 0; lIdx < layers.length; lIdx++) {
            const layer = layers[lIdx];
            if (!layer) continue;
            const layerItems = [];
            for (const raw of arrayLikeToJs(readProp(layer, ["Actions", "ActionList", "TimelineActions"]))) {
                const unwrapped = extractActionEvent(raw);
                if (unwrapped) layerItems.push(unwrapped);
            }
            if (layerItems.length) groups.push({ groupName: "layer" + tlIdx + "_" + lIdx, items: layerItems });
        }

        const tracks = arrayLikeToJs(readProp(tl, ["Tracks", "ActionTracks", "Sections"]));
        for (let tIdx = 0; tIdx < tracks.length; tIdx++) {
            const tr = tracks[tIdx];
            if (!tr) continue;
            const trackItems = [];
            for (const raw of arrayLikeToJs(readProp(tr, ["Actions", "Items", "Events", "ActionEvents"]))) {
                const unwrapped = extractActionEvent(raw);
                if (unwrapped) trackItems.push(unwrapped);
            }
            if (trackItems.length) groups.push({ groupName: "track" + tlIdx + "_" + tIdx, items: trackItems });
        }
    }
    return groups;
}

function readStandardParticleColor(act) {
    const path = safePathName(act);
    const cls = safeClassName(act);
    const nm = safeName(act);
    if (!STD_ALERT_ACTION_RE.test(path + " " + cls + " " + nm)) return "";
    const fxVal = readProp(act, ["NiagaraEffect", "NiagaraSystem", "ParticleSystem", "Effect"]);
    const fx = typeof fxVal === "string"
        ? fxVal
        : (fxVal ? (safePathName(fxVal) + " " + safeName(fxVal)) : "");
    const m = STD_ALERT_EFFECT_RE.exec(fx);
    return m ? m[1].toLowerCase() : "";
}

function classifyGenericParticle(act) {
    const std = readStandardParticleColor(act);
    if (std) return { stdColor: std, particleColor: std };

    const cls = safeClassName(act);
    const nm = safeName(act);
    const fxVal = readProp(act, ["NiagaraEffect", "NiagaraSystem", "ParticleSystem", "Effect", "AssetName", "System", "Particle"]);
    const fx = typeof fxVal === "string"
        ? fxVal
        : (fxVal ? (safeName(fxVal) + " " + safePathName(fxVal)) : "");
    const combined = cls + " " + nm + " " + fx;

    if (/PowerAttack|ZiGuang|DarkAlert|BlackAlert/i.test(combined)) {
        return { stdColor: "", particleColor: "dark" };
    }
    if (/Particle/i.test(cls)) {
        if (/Red/i.test(combined) && !/Blue/i.test(combined)) return { stdColor: "", particleColor: "red" };
        if (/Blue/i.test(combined) && !/Red/i.test(combined)) return { stdColor: "", particleColor: "blue" };
        return { stdColor: "", particleColor: "any" };
    }
    return { stdColor: "", particleColor: "" };
}

function findMatchingGlow(annotated, judgeStart, targetColor) {
    let best = null;
    for (const item of annotated) {
        if (!item.particleColor) continue;
        if (item.start > judgeStart + 0.001) continue;
        if (judgeStart - item.start > LOOKBACK_WINDOW_SEC) continue;
        const end = item.start + item.duration;
        if (end < judgeStart - GLOW_END_TOLERANCE_SEC) continue;
        if (item.stdColor && item.stdColor !== targetColor) continue;
        if (item.particleColor !== targetColor && item.particleColor !== "any" && item.particleColor !== "dark") continue;

        const isStd = !!item.stdColor;
        const bestIsStd = !!(best && best.stdColor);
        if (!best || (isStd && !bestIsStd) || (isStd === bestIsStd && item.start > best.start)) {
            best = item;
        }
    }
    return best;
}

function isCoveredByStandardAlert(annotated, judgeIdx, judgeStart, color) {
    for (let i = 0; i < annotated.length; i++) {
        if (i === judgeIdx) continue;
        const item = annotated[i];
        if (item.stdColor !== color) continue;
        if (item.start >= judgeStart - LOOKBACK_WINDOW_SEC && item.start <= judgeStart + STD_COVER_AFTER_SEC) {
            return true;
        }
    }
    return false;
}

function findJudgeAfterStandardGlow(annotated, glowStart, color) {
    let best = null;
    for (const item of annotated) {
        if (item.bulletColor !== color) continue;
        if (item.start < glowStart - 0.02 || item.start > glowStart + JUDGE_LOOKAHEAD_SEC) continue;
        if (!best || item.start < best.start) best = item;
    }
    return best;
}

function buildGroupSpecs(annotated) {
    const specs = [];
    for (let i = 0; i < annotated.length; i++) {
        const item = annotated[i];
        if (item.stdColor) {
            const judge = findJudgeAfterStandardGlow(annotated, item.start, item.stdColor);
            specs.push({
                idx: i,
                eventKeySuffix: "|S" + i,
                color: item.stdColor,
                glowStart: item.start,
                glowDuration: item.duration,
                judgeStart: judge ? judge.start : NaN,
                source: "standard-particle"
            });
            continue;
        }

        if (item.bulletColor) {
            const glow = findMatchingGlow(annotated, item.start, item.bulletColor);
            if ((glow && glow.stdColor) || isCoveredByStandardAlert(annotated, i, item.start, item.bulletColor)) {
                continue;
            }
            specs.push({
                idx: i,
                eventKeySuffix: "|J" + i,
                color: item.bulletColor,
                glowStart: glow ? glow.start : null,
                glowDuration: glow ? glow.duration : 0,
                judgeStart: item.start,
                source: "bullet"
            });
        }
    }
    return specs;
}

function inspectAbilityCandidate(abilityObj, abilityKey, trackedElapsedSec) {
    const playback = resolveActivePlayback(abilityObj, trackedElapsedSec);
    if (!playback.timelines.length) return null;

    const groups = extractGroupedActions(playback.timelines);
    if (!groups.length) return null;

    const elapsed = playback.elapsed;
    const effectiveKey = playback.playKey || abilityKey;
    const candidates = [];

    for (const group of groups) {
        const annotated = [];
        for (let i = 0; i < group.items.length; i++) {
            const { ev, act } = group.items[i];
            const cls = safeClassName(act);
            const timing = readActionTiming(ev, act);
            const bulletRaw = readProp(act, ["DeflectBulletType", "Deflect Bullet Type"]);
            const isJudgment = /DurationBulletWithDeflect|DelayDeflectProjectileBullet/i.test(cls) || bulletRaw !== undefined;
            const bulletColor = isJudgment ? (BULLET_COLOR_MAP[Number(bulletRaw)] || "") : "";
            const { stdColor, particleColor } = classifyGenericParticle(act);

            annotated.push({
                idx: i,
                cls,
                start: timing.start,
                duration: timing.duration,
                bulletColor,
                stdColor,
                particleColor
            });
        }

        const specs = buildGroupSpecs(annotated);
        for (const spec of specs) {
            candidates.push({
                color: spec.color,
                glowAt: spec.glowStart,
                glowDurSec: spec.glowDuration,
                judgeAt: spec.judgeStart,
                elapsed,
                attackId: effectiveKey + "|" + group.groupName + spec.eventKeySuffix,
                source: spec.source
            });
        }
    }

    if (!candidates.length) return null;

    // Return earliest relevant upcoming candidate for inspect helpers
    let best = null;
    for (const c of candidates) {
        const anchor = Number.isFinite(c.judgeAt) ? c.judgeAt : c.glowAt;
        if (anchor + 0.15 < elapsed) continue;
        if (!best || anchor < (Number.isFinite(best.judgeAt) ? best.judgeAt : best.glowAt)) {
            best = c;
        }
    }
    if (best) best._allCandidates = candidates;
    return best;
}

function getRateAndProb(cfg, color) {
    if (color === "red") return { rateStr: cfg.RedRate, prob: cfg.RedProb, leadMs: cfg.StandardLeadMs };
    if (color === "blue") return { rateStr: cfg.BlueRate, prob: cfg.BlueProb, leadMs: cfg.StandardLeadMs };
    if (color === "dark") return { rateStr: cfg.DarkRate, prob: cfg.DarkProb, leadMs: cfg.DarkLeadMs };
    return { rateStr: "Off", prob: 0, leadMs: 0 };
}

function createEnemyScanner(logger) {
    const eventSeen = new Map();
    const enemyColorCooldown = new Map();
    const hostileCache = new Map();
    const abilityStartTimes = new Map();
    let cachedEnemies = [];
    let lastEnemyScanMs = 0;
    let globalCooldownUntil = 0;
    let loggedScanProbe = false;

    function pruneCaches(nowMs) {
        for (const [k, ts] of eventSeen.entries()) {
            if (nowMs - ts > 5000) eventSeen.delete(k);
        }
        for (const [k, until] of enemyColorCooldown.entries()) {
            if (nowMs > until + 5000) enemyColorCooldown.delete(k);
        }
        for (const [k, rec] of hostileCache.entries()) {
            if (nowMs - rec.at > HOSTILE_CACHE_TTL_MS) hostileCache.delete(k);
        }
    }

    function clearState() {
        eventSeen.clear();
        enemyColorCooldown.clear();
        hostileCache.clear();
        abilityStartTimes.clear();
        cachedEnemies = [];
        lastEnemyScanMs = 0;
        globalCooldownUntil = 0;
        loggedScanProbe = false;
    }

    function notifySlowMoEnded(nowMs) {
        globalCooldownUntil = nowMs + RETRIGGER_COOLDOWN_MS;
    }

    function checkHostileCached(actor, player, cfg, nowMs) {
        if (!isValidUObject(actor) || actor === player) return false;
        if (!cfg.FilterAllies) return true;
        const key = safePathName(actor) || safeClassName(actor) || safeName(actor);
        const cached = hostileCache.get(key);
        if (cached !== undefined && (nowMs - cached.at) <= HOSTILE_CACHE_TTL_MS) {
            return cached.hostile;
        }
        const res = evaluateHostility(actor, player);
        hostileCache.set(key, { hostile: res.hostile, at: nowMs });
        if (!res.hostile && logger) {
            logger.event("ALLY", "Ignored friendly actor=" + safeClassName(actor) + " reason=" + res.why);
        }
        return res.hostile;
    }

    function resolveEnemyActors(world, nowMs) {
        if (lastEnemyScanMs > 0 && (nowMs - lastEnemyScanMs) < ENEMY_RESCAN_MS) {
            return cachedEnemies;
        }
        lastEnemyScanMs = nowMs;
        const npcClass = safeStaticClass("PBZCharacter_NPC") || safeStaticClass("PBZCharacter") || safeStaticClass("Character");
        if (!npcClass) {
            cachedEnemies = [];
            return cachedEnemies;
        }
        cachedEnemies = getAllActorsOfClass(world, npcClass);
        return cachedEnemies;
    }

    function scanForTrigger(world, player, cfg, nowMs, allowDuringActive) {
        if (!isValidUObject(world) || !isValidUObject(player)) return null;
        if (!allowDuringActive && nowMs < globalCooldownUntil) return null;

        pruneCaches(nowMs);
        const gameTime = getGameTimeSeconds(world) || (nowMs / 1000);
        const seenActiveKeys = new Set();
        const actors = resolveEnemyActors(world, nowMs);

        for (const actor of actors) {
            if (!isValidUObject(actor) || actor === player) continue;
            if (isActorDead(actor)) continue;
            if (!checkHostileCached(actor, player, cfg, nowMs)) continue;
            if (actorDistance(player, actor) > MAX_SCAN_DIST_CM) continue;

            const actorKey = safePathName(actor) || safeName(actor) || safeClassName(actor);
            const asc = getAbilitySystemComponent(actor);
            if (!asc) continue;

            const specs = getAbilitySpecs(asc);
            if (!loggedScanProbe && logger) {
                loggedScanProbe = true;
                logger.event("PROBE", "Enemy sample=" + (safeName(actor) || actorKey) + " cls=" + safeClassName(actor) + " specs=" + specs.length);
            }

            for (let sIdx = 0; sIdx < specs.length; sIdx++) {
                const spec = specs[sIdx];
                if (!isAbilitySpecActive(spec)) continue;

                const instances = getSpecAbilityInstances(spec);
                for (let iIdx = 0; iIdx < instances.length; iIdx++) {
                    const abilityObj = instances[iIdx];
                    const abKey = actorKey + ":" + (safeClassName(abilityObj) || safeName(abilityObj)) + ":" + sIdx + ":" + iIdx;
                    seenActiveKeys.add(abKey);
                    if (!abilityStartTimes.has(abKey)) {
                        abilityStartTimes.set(abKey, gameTime);
                    }
                    const trackedElapsed = Math.max(0, gameTime - abilityStartTimes.get(abKey));
                    const best = inspectAbilityCandidate(abilityObj, abKey, trackedElapsed);
                    if (!best) continue;

                    const candList = best._allCandidates || [best];
                    for (const cand of candList) {
                        const { rateStr, prob, leadMs } = getRateAndProb(cfg, cand.color);
                        if (!rateStr || rateStr === "Off") continue;
                        const rate = Number(rateStr);
                        if (!Number.isFinite(rate) || rate <= 0 || rate >= 1) continue;

                        const leadSec = (Number(leadMs) || 0) / 1000;
                        const triggerAt = Number.isFinite(cand.judgeAt)
                            ? (cand.glowAt !== null ? Math.max(cand.glowAt, cand.judgeAt - leadSec) : (cand.judgeAt - leadSec))
                            : cand.glowAt;
                        const delta = cand.elapsed - triggerAt;
                        if (delta < -TRIGGER_EARLY_TOL_SEC || delta > TRIGGER_LATE_TOL_SEC + 1e-4) continue;

                        const lastEventAt = eventSeen.get(cand.attackId) || 0;
                        if ((nowMs - lastEventAt) < EVENT_DEDUP_MS) continue;
                        eventSeen.set(cand.attackId, nowMs);

                        if (prob <= 0 || (prob < 100 && Math.random() * 100 >= prob)) {
                            if (logger) logger.event("SCAN", "Skipped by probability (" + prob + "%) " + cand.color);
                            continue;
                        }

                        const colorKey = actorKey + "|" + cand.color;
                        const colorReadyAt = enemyColorCooldown.get(colorKey) || 0;
                        if (nowMs < colorReadyAt) continue;
                        enemyColorCooldown.set(colorKey, nowMs + RETRIGGER_COOLDOWN_MS);

                        const remainGameMs = Number.isFinite(cand.judgeAt)
                            ? Math.max(0, (cand.judgeAt - cand.elapsed) * 1000)
                            : 0;
                        const computedSlowMs = remainGameMs > 0
                            ? Math.round((remainGameMs + JUDGE_TAIL_GAME_MS) / rate)
                            : Math.round((cand.glowDurSec * 1000) / rate + NO_JUDGE_TAIL_REAL_MS);
                        const durationMs = Math.min(
                            MAX_SLOW_DURATION_MS,
                            Math.max(cfg.MinSlowMs, computedSlowMs)
                        );

                        if (logger) {
                            logger.event(
                                "SCAN",
                                "Trigger color=" + cand.color
                                + " src=" + cand.source
                                + " rate=" + rate
                                + " remain=" + Math.round(remainGameMs) + "ms"
                                + " lead=" + leadMs + "ms"
                                + " slowMs=" + durationMs
                            );
                        }

                        return {
                            color: cand.color,
                            rate,
                            durationMs,
                            enemy: safeName(actor) || actorKey,
                            remainToJudgeSec: remainGameMs / 1000
                        };
                    }
                }
            }
        }

        for (const k of abilityStartTimes.keys()) {
            if (!seenActiveKeys.has(k)) {
                abilityStartTimes.delete(k);
            }
        }
        return null;
    }

    return {
        scanForTrigger,
        notifySlowMoEnded,
        clearState,
        isFriendlyNpc,
        inspectAbilityCandidate
    };
}

module.exports = {
    MAX_SCAN_DIST_CM,
    ENEMY_RESCAN_MS,
    RETRIGGER_COOLDOWN_MS,
    TRIGGER_LATE_TOL_SEC,
    JUDGE_TAIL_GAME_MS,
    createEnemyScanner,
    isFriendlyNpc,
    inspectAbilityCandidate
};
