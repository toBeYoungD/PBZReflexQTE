"use strict";

/**
 * Enemy combat attack scanner for PBZReflexQTE.
 * Scans nearby hostile characters' active GAS ability timelines for
 * red (type 3), blue (type 2), and black/dark (type 4) deflect judgments
 * plus warning particle windows, while filtering friendly NPCs cleanly.
 */

const {
    safeStaticClass,
    isValidUObject,
    safeName,
    safeClassName,
    readProp,
    getAbilitySystemComponent,
    arrayLikeToJs,
    getAbilitySpecs,
    getSpecAbilityInstances,
    isAbilitySpecActive,
    getAllActorsOfClass
} = require("./ue_utils");

const MAX_SCAN_DIST_CM = 2500;
const LOOKBACK_WINDOW_SEC = 1.0;
const GLOW_END_TOLERANCE_SEC = 0.06;
const RETRIGGER_COOLDOWN_MS = 300;
const MAX_SLOW_DURATION_MS = 4000;

const BULLET_COLOR_MAP = {
    2: "blue",
    3: "red",
    4: "dark"
};

const ALLY_CLASS_HINT_RE = /(?:Ally|Partner|Companion|FriendlyNPC|FriendlyBot|TeamMate)/i;
const HOSTILE_OVERRIDE_RE = /(?:Enemy|Boss|Monster|PengMeng|MuXiaoKui|WanJun)/i;

function hasAllyTag(actor) {
    try {
        if (typeof actor.HasMatchingGameplayTag === "function") {
            const checks = [
                "Character.Camp.Ally",
                "Character.Camp.Player",
                "Character.Faction.Ally",
                "Faction.Player"
            ];
            for (const tagName of checks) {
                if (actor.HasMatchingGameplayTag({ TagName: tagName })) return true;
            }
        }
    } catch (_) {}
    return false;
}

function isFriendlyNpc(actor, player) {
    if (!isValidUObject(actor) || actor === player) return true;
    const isPlayerCtrl = readProp(actor, ["bIsPlayerControlled", "IsPlayerControlled"]);
    if (isPlayerCtrl === true) return true;
    try {
        if (typeof actor.IsPlayerControlled === "function" && actor.IsPlayerControlled()) return true;
    } catch (_) {}

    const explicitFriendly = readProp(actor, ["bIsFriendly", "IsFriendly", "bAlly"]);
    if (explicitFriendly === true) return true;

    const actorTeam = readProp(actor, ["TeamId", "Camp", "Faction", "GenericTeamId"]);
    const playerTeam = readProp(player, ["TeamId", "Camp", "Faction", "GenericTeamId"]);
    if (actorTeam !== undefined && playerTeam !== undefined && actorTeam === playerTeam) {
        return true;
    }

    if (hasAllyTag(actor)) return true;

    const clsName = safeClassName(actor);
    if (HOSTILE_OVERRIDE_RE.test(clsName)) return false;
    if (ALLY_CLASS_HINT_RE.test(clsName)) return true;

    return false;
}

function isActorDead(actor) {
    try {
        const deadFlag = readProp(actor, ["bIsDead", "IsDead", "bDead"]);
        if (deadFlag === true) return true;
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

function readActionTiming(action) {
    const start = readProp(action, ["StartTime", "BeginTime", "TriggerTime", "Time"]);
    const dur = readProp(action, ["Duration", "Length", "ActiveDuration"]);
    return {
        start: Number.isFinite(start) ? start : 0,
        duration: Number.isFinite(dur) ? Math.max(0, dur) : 0
    };
}

function extractTimelineActions(abilityObj) {
    const timelines = [];
    const directTl = readProp(abilityObj, ["Timeline", "LGATimeline", "ActionTimeline", "ActiveTimeline"]);
    if (directTl) timelines.push(directTl);

    const tlList = readProp(abilityObj, ["Timelines", "TimelineList"]);
    for (const tl of arrayLikeToJs(tlList)) {
        if (tl) timelines.push(tl);
    }

    const actions = [];
    for (const tl of timelines) {
        const directActions = readProp(tl, ["Actions", "ActionList", "TimelineActions", "ActionEvents", "Events"]);
        for (const act of arrayLikeToJs(directActions)) {
            if (act) actions.push({ tl, act });
        }
        const tracks = readProp(tl, ["Tracks", "ActionTracks", "Sections"]);
        for (const tr of arrayLikeToJs(tracks)) {
            if (!tr) continue;
            const nested = readProp(tr, ["Actions", "Items", "Events", "ActionEvents"]);
            for (const act of arrayLikeToJs(nested)) {
                if (act) actions.push({ tl, act });
            }
        }
    }
    return actions;
}

function resolveAbilityElapsedTime(abilityObj, timeline) {
    const t = readProp(timeline, ["CurrentTime", "ElapsedTime", "PlayTime"]);
    if (Number.isFinite(t)) return t;
    const alt = readProp(abilityObj, ["CurrentTimelineTime", "ElapsedTime", "ActiveTime"]);
    if (Number.isFinite(alt)) return alt;
    try {
        if (typeof abilityObj.GetCurrentTime === "function") {
            const v = abilityObj.GetCurrentTime();
            if (Number.isFinite(v)) return v;
        }
    } catch (_) {}
    return 0;
}

function classifyParticleColor(action) {
    const cls = safeClassName(action);
    const nm = safeName(action);
    const fx = String(readProp(action, ["NiagaraSystem", "ParticleSystem", "Effect", "AssetName", "System"]) || "");
    const combined = cls + " " + nm + " " + fx;

    if (/PowerAttack|ZiGuang|DarkAlert|BlackAlert/i.test(combined)) return "dark";
    const m = /NS_AttackAlert_(Red|Blue)/i.exec(combined);
    if (m) return m[1].toLowerCase();
    if (/BlueRedEye|Particle/i.test(cls)) {
        if (/Red/i.test(combined) && !/Blue/i.test(combined)) return "red";
        if (/Blue/i.test(combined) && !/Red/i.test(combined)) return "blue";
        return "any";
    }
    return "";
}

function matchWarningGlow(entries, judgeStart, targetColor) {
    let bestSameColor = null;
    let latestAnyGlow = null;

    for (const entry of entries) {
        if (!entry.particleColor) continue;
        if (entry.start > judgeStart + 0.001) continue;
        if (judgeStart - entry.start > LOOKBACK_WINDOW_SEC) continue;
        const end = entry.start + entry.duration;
        if (entry.duration > 0 && end + GLOW_END_TOLERANCE_SEC < judgeStart) continue;

        if (entry.particleColor === targetColor) {
            if (!bestSameColor || entry.start > bestSameColor.start) bestSameColor = entry;
        } else if (entry.particleColor === "any") {
            if (!latestAnyGlow || entry.start > latestAnyGlow.start) latestAnyGlow = entry;
        }
    }

    const chosen = bestSameColor || latestAnyGlow;
    return chosen ? chosen.start : null;
}

function inspectAbilityCandidate(abilityObj, abilityKey) {
    const entries = extractTimelineActions(abilityObj);
    if (!entries.length) return null;

    const annotated = [];
    let activeTimeline = null;

    for (let i = 0; i < entries.length; i++) {
        const { tl, act } = entries[i];
        if (!activeTimeline) activeTimeline = tl;
        if (!isValidUObject(act)) continue;
        const cls = safeClassName(act);
        const timing = readActionTiming(act);
        const bulletRaw = readProp(act, ["DeflectBulletType", "Deflect Bullet Type"]);
        const isJudgment = /DurationBulletWithDeflect|DelayDeflectProjectileBullet/i.test(cls) || bulletRaw !== undefined;
        const bulletColor = isJudgment ? (BULLET_COLOR_MAP[Number(bulletRaw)] || "") : "";
        const particleColor = classifyParticleColor(act);

        annotated.push({
            idx: i,
            act,
            cls,
            start: timing.start,
            duration: timing.duration,
            bulletColor,
            particleColor
        });
    }

    const elapsed = resolveAbilityElapsedTime(abilityObj, activeTimeline);
    let best = null;

    for (const item of annotated) {
        if (!item.bulletColor) continue;
        if (item.start + 0.04 < elapsed) continue;
        const glowAt = matchWarningGlow(annotated, item.start, item.bulletColor);
        const candidate = {
            color: item.bulletColor,
            judgeAt: item.start,
            glowAt,
            elapsed,
            attackId: abilityKey + "#J" + item.idx,
            source: "bullet"
        };
        if (!best || candidate.judgeAt < best.judgeAt) best = candidate;
    }

    if (!best) {
        for (const item of annotated) {
            if (item.particleColor !== "red" && item.particleColor !== "blue" && item.particleColor !== "dark") continue;
            if (item.start + 0.05 < elapsed) continue;
            const candidate = {
                color: item.particleColor,
                judgeAt: item.start,
                glowAt: item.start,
                elapsed,
                attackId: abilityKey + "#P" + item.idx,
                source: "particle"
            };
            if (!best || candidate.judgeAt < best.judgeAt) best = candidate;
        }
    }

    return best;
}

function getRateAndProb(cfg, color) {
    if (color === "red") return { rateStr: cfg.RedRate, prob: cfg.RedProb, leadMs: cfg.StandardLeadMs };
    if (color === "blue") return { rateStr: cfg.BlueRate, prob: cfg.BlueProb, leadMs: cfg.StandardLeadMs };
    if (color === "dark") return { rateStr: cfg.DarkRate, prob: cfg.DarkProb, leadMs: cfg.DarkLeadMs };
    return { rateStr: "Off", prob: 0, leadMs: 0 };
}

function createEnemyScanner(logger) {
    const rolledAttacks = new Map();
    const enemyCooldownUntil = new Map();
    let globalCooldownUntil = 0;
    let loggedScanProbe = false;

    function pruneCaches(nowMs) {
        if (rolledAttacks.size > 256) {
            for (const [k, ts] of rolledAttacks.entries()) {
                if (nowMs - ts > 15000) rolledAttacks.delete(k);
            }
        }
        if (enemyCooldownUntil.size > 128) {
            for (const [k, until] of enemyCooldownUntil.entries()) {
                if (nowMs > until + 5000) enemyCooldownUntil.delete(k);
            }
        }
    }

    function clearState() {
        rolledAttacks.clear();
        enemyCooldownUntil.clear();
        globalCooldownUntil = 0;
        loggedScanProbe = false;
    }

    function notifySlowMoEnded(nowMs) {
        globalCooldownUntil = nowMs + RETRIGGER_COOLDOWN_MS;
    }

    function scanForTrigger(world, player, cfg, nowMs) {
        if (!isValidUObject(world) || !isValidUObject(player)) return null;
        if (nowMs < globalCooldownUntil) return null;

        pruneCaches(nowMs);
        const charClass = safeStaticClass("PBZCharacter") || safeStaticClass("Character");
        if (!charClass) return null;

        const actors = getAllActorsOfClass(world, charClass);
        for (const actor of actors) {
            if (!isValidUObject(actor) || actor === player) continue;
            if (isActorDead(actor)) continue;
            if (cfg.FilterAllies && isFriendlyNpc(actor, player)) continue;
            if (actorDistance(player, actor) > MAX_SCAN_DIST_CM) continue;

            const actorKey = safeName(actor) || safeClassName(actor);
            const enemyNextAt = enemyCooldownUntil.get(actorKey) || 0;
            if (nowMs < enemyNextAt) continue;

            const asc = getAbilitySystemComponent(actor);
            if (!asc) continue;

            const specs = getAbilitySpecs(asc);
            if (!loggedScanProbe && logger) {
                loggedScanProbe = true;
                logger.event("PROBE", "Enemy sample=" + actorKey + " cls=" + safeClassName(actor) + " specs=" + specs.length);
            }

            for (let sIdx = 0; sIdx < specs.length; sIdx++) {
                const spec = specs[sIdx];
                if (!isAbilitySpecActive(spec)) continue;

                const instances = getSpecAbilityInstances(spec);
                for (let iIdx = 0; iIdx < instances.length; iIdx++) {
                    const abilityObj = instances[iIdx];
                    const abKey = actorKey + ":" + (safeClassName(abilityObj) || safeName(abilityObj)) + ":" + sIdx + ":" + iIdx;
                    const cand = inspectAbilityCandidate(abilityObj, abKey);
                    if (!cand) continue;

                    const { rateStr, prob, leadMs } = getRateAndProb(cfg, cand.color);
                    if (!rateStr || rateStr === "Off") continue;
                    const rate = Number(rateStr);
                    if (!Number.isFinite(rate) || rate <= 0 || rate >= 1) continue;

                    const leadSec = (Number(leadMs) || 0) / 1000;
                    const rawTrigger = cand.judgeAt - leadSec;
                    const triggerAt = cand.glowAt !== null ? Math.max(cand.glowAt, rawTrigger) : rawTrigger;
                    if (cand.elapsed + 0.005 < triggerAt) continue;

                    if (rolledAttacks.has(cand.attackId)) continue;
                    rolledAttacks.set(cand.attackId, nowMs);

                    if (prob <= 0 || (prob < 100 && Math.random() * 100 >= prob)) {
                        if (logger) logger.event("SCAN", "Skipped by probability (" + prob + "%) " + cand.color);
                        continue;
                    }

                    const remainToJudge = Math.max(0, cand.judgeAt - cand.elapsed);
                    const durationMs = Math.min(
                        MAX_SLOW_DURATION_MS,
                        Math.max(cfg.MinSlowMs, Math.round((remainToJudge + 0.2) * 1000 / rate))
                    );

                    enemyCooldownUntil.set(actorKey, nowMs + RETRIGGER_COOLDOWN_MS);
                    if (logger) {
                        logger.event(
                            "SCAN",
                            "Trigger color=" + cand.color
                            + " src=" + cand.source
                            + " rate=" + rate
                            + " remain=" + Math.round(remainToJudge * 1000) + "ms"
                            + " lead=" + leadMs + "ms"
                            + " slowMs=" + durationMs
                        );
                    }

                    return {
                        color: cand.color,
                        rate,
                        durationMs,
                        enemy: actorKey,
                        remainToJudgeSec: remainToJudge
                    };
                }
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
    RETRIGGER_COOLDOWN_MS,
    createEnemyScanner,
    isFriendlyNpc,
    inspectAbilityCandidate
};
