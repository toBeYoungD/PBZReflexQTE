"use strict";

/**
 * Native SlomoWorldSubsystem time-dilation controller for PBZReflexQTE.
 * Uses PBZ's named channel ("PBZReflexQTE.Slow") via PlayerPawn/World context,
 * tracks RuntimeSlomoData cleanup for 3 seconds post-release, marks fallback
 * GlobalTimeDilation with SLOW_MARK to distinguish from game-owned slow-mo,
 * and cleans up leftover slow-motion across world loads and reloads.
 */

const { safeUEType, safeStaticClass, isValidUObject } = require("./ue_utils");

const SLOMO_TOKEN = "PBZReflexQTE.Slow";
const SLOW_MARK = 0.000137;
const POST_RELEASE_GUARD_MS = 3000;
const MAX_SLOW_CEILING_MS = 4000;

function isMarkedDilation(val, rate) {
    return Math.abs(val - (rate + SLOW_MARK)) < 1e-5;
}

function hasAnySlowMark(val) {
    if (!(val > 0 && val < 1)) return false;
    const base = val - SLOW_MARK;
    return Math.abs(Math.round(base * 100) / 100 - base) < 1e-5;
}

function isGameSlowerThan(cur, rate) {
    return cur > 0 && cur < rate - 1e-4 && !isMarkedDilation(cur, rate);
}

function slomoHasKey(sub) {
    try {
        const data = sub && sub.RuntimeSlomoData && sub.RuntimeSlomoData.SlomoData;
        if (!data || typeof data.GetMaxIndex !== "function") return false;
        const maxIdx = data.GetMaxIndex();
        for (let i = 0; i < maxIdx; i++) {
            if (data.IsValidIndex(i) && String(data.GetKey(i)) === SLOMO_TOKEN) return true;
        }
    } catch (_) {}
    return false;
}

function createSlomoController(logger) {
    let active = false;
    let activeRate = 1.0;
    let activeColor = "";
    let endRealMs = 0;
    let startRealMs = 0;
    let usedFallback = false;
    let cachedWorld = null;
    let cachedSub = null;
    let subDead = false;
    let pendingSubClear = null;
    let guardUntilMs = 0;
    let guardFallbackRate = 0;
    let loggedMode = "";

    function resolveSubsystem(world) {
        if (!isValidUObject(world)) return null;
        if (cachedWorld === world) {
            if (subDead) return null;
            if (isValidUObject(cachedSub)) return cachedSub;
        }
        cachedWorld = world;
        cachedSub = null;
        subDead = false;

        const SlomoClsObj = safeUEType("SlomoWorldSubsystem");
        if (!SlomoClsObj) {
            subDead = true;
            return null;
        }

        try {
            const cls = safeStaticClass("SlomoWorldSubsystem");
            const SBL = safeUEType("SubsystemBlueprintLibrary");
            const GS = safeUEType("GameplayStatics");
            let ctx = null;
            try {
                if (GS && typeof GS.GetPlayerPawn === "function") ctx = GS.GetPlayerPawn(world, 0);
            } catch (_) { ctx = null; }
            if (!isValidUObject(ctx)) ctx = world;

            if (SBL && typeof SBL.GetWorldSubsystem === "function") {
                const sub = SBL.GetWorldSubsystem(ctx, cls);
                if (isValidUObject(sub) && typeof sub.ApplySlomo === "function") {
                    cachedSub = sub;
                    return sub;
                }
            }
            if (GS && typeof GS.GetWorldSubsystem === "function") {
                const sub = GS.GetWorldSubsystem(ctx, cls);
                if (isValidUObject(sub) && typeof sub.ApplySlomo === "function") {
                    cachedSub = sub;
                    return sub;
                }
            }
            if (typeof world.GetSubsystem === "function") {
                const sub = world.GetSubsystem(cls);
                if (isValidUObject(sub) && typeof sub.ApplySlomo === "function") {
                    cachedSub = sub;
                    return sub;
                }
            }
        } catch (_) {
            subDead = true;
        }
        return null;
    }

    function readGlobalDilation(world) {
        if (!isValidUObject(world)) return 1.0;
        const GS = safeUEType("GameplayStatics");
        try {
            if (GS && typeof GS.GetGlobalTimeDilation === "function") {
                const d = Number(GS.GetGlobalTimeDilation(world));
                if (Number.isFinite(d) && d > 0) return d;
            }
        } catch (_) {}
        return 1.0;
    }

    function setFallbackDilation(world, val) {
        const GS = safeUEType("GameplayStatics");
        try {
            if (GS && typeof GS.SetGlobalTimeDilation === "function") {
                GS.SetGlobalTimeDilation(world, val);
                return true;
            }
        } catch (_) {}
        return false;
    }

    function clearLeftoverSlow(world) {
        if (!isValidUObject(world)) return false;
        let cleared = false;
        try {
            const sub = resolveSubsystem(world);
            if (sub && slomoHasKey(sub)) {
                sub.ApplySlomo(SLOMO_TOKEN, 1.0);
                if (logger) logger.event("SLOW", "Cleared leftover SlomoWorldSubsystem entry");
                cleared = true;
            }
        } catch (_) {}
        try {
            const cur = readGlobalDilation(world);
            if (hasAnySlowMark(cur)) {
                setFallbackDilation(world, 1.0);
                if (logger) logger.event("SLOW", "Cleared leftover marked time dilation (" + cur.toFixed(6) + ")");
                cleared = true;
            }
        } catch (_) {}
        return cleared;
    }

    function extendOrSwitch(world, rate, durationMs, colorTag, nowMs) {
        if (!active || !isValidUObject(world)) return false;
        const target = Math.max(0.05, Math.min(0.95, Number(rate) || activeRate));
        if (colorTag && colorTag !== activeColor) {
            activeColor = colorTag;
        }
        if (Math.abs(target - activeRate) > 1e-4) {
            activeRate = target;
            if (!usedFallback && isValidUObject(cachedSub)) {
                try { cachedSub.ApplySlomo(SLOMO_TOKEN, activeRate); } catch (_) {}
            } else if (usedFallback) {
                const cur = readGlobalDilation(world);
                if (!isGameSlowerThan(cur, activeRate)) {
                    setFallbackDilation(world, activeRate + SLOW_MARK);
                }
            }
        }
        const candidateEnd = nowMs + Math.max(50, durationMs | 0);
        endRealMs = Math.min(startRealMs + MAX_SLOW_CEILING_MS, Math.max(endRealMs, candidateEnd));
        return true;
    }

    function start(world, rate, durationMs, colorTag, nowMs) {
        if (!isValidUObject(world)) return false;
        if (active) {
            return extendOrSwitch(world, rate, durationMs, colorTag, nowMs);
        }

        const target = Math.max(0.05, Math.min(0.95, Number(rate) || 0.2));
        const currentDilation = readGlobalDilation(world);
        const gameSlower = isGameSlowerThan(currentDilation, target);
        const effRate = gameSlower ? currentDilation : target;

        let sub = resolveSubsystem(world);
        let nativeOk = false;
        if (sub) {
            try {
                sub.ApplySlomo(SLOMO_TOKEN, target);
                nativeOk = true;
                pendingSubClear = null;
            } catch (_) {
                nativeOk = false;
            }
        }

        if (nativeOk) {
            usedFallback = false;
            if (loggedMode !== "subsystem" && logger) {
                loggedMode = "subsystem";
                logger.info("Slomo channel active via SlomoWorldSubsystem");
            }
        } else {
            usedFallback = true;
            if (loggedMode !== "fallback" && logger) {
                loggedMode = "fallback";
                logger.info("SlomoWorldSubsystem unavailable; using marked SetGlobalTimeDilation fallback");
            }
            if (!gameSlower) {
                setFallbackDilation(world, target + SLOW_MARK);
            }
        }

        active = true;
        activeRate = effRate;
        activeColor = colorTag || "";
        startRealMs = nowMs;
        endRealMs = nowMs + Math.min(MAX_SLOW_CEILING_MS, Math.max(50, durationMs | 0));
        guardUntilMs = 0;
        guardFallbackRate = 0;
        return true;
    }

    function maintain(world, nowMs) {
        if (!active) return false;
        if (nowMs >= endRealMs) {
            release(world, "timeout");
            return false;
        }
        if (usedFallback) {
            const cur = readGlobalDilation(world);
            if (!isGameSlowerThan(cur, activeRate) && !isMarkedDilation(cur, activeRate)) {
                setFallbackDilation(world, activeRate + SLOW_MARK);
            }
        } else if (activeRate < 0.9 && (nowMs - startRealMs) >= 45) {
            const cur = readGlobalDilation(world);
            if (cur > 0.95) {
                usedFallback = true;
                setFallbackDilation(world, activeRate + SLOW_MARK);
                if (logger) logger.info("SlomoWorldSubsystem dilation unchanged; switched to marked fallback");
            }
        }
        return true;
    }

    function maintainGuard(world, nowMs) {
        if (active || nowMs >= guardUntilMs) return;
        if (isValidUObject(pendingSubClear)) {
            if (slomoHasKey(pendingSubClear)) {
                try { pendingSubClear.ApplySlomo(SLOMO_TOKEN, 1.0); } catch (_) {}
                if (!slomoHasKey(pendingSubClear)) pendingSubClear = null;
            } else {
                pendingSubClear = null;
            }
            return;
        }
        if (guardFallbackRate > 0 && isValidUObject(world)) {
            const cur = readGlobalDilation(world);
            if (isMarkedDilation(cur, guardFallbackRate)) {
                setFallbackDilation(world, 1.0);
            }
        }
    }

    function release(world, reason) {
        if (!active) return false;
        const nowMs = Date.now();
        const elapsed = nowMs - startRealMs;
        const preDilation = isValidUObject(world) ? readGlobalDilation(world) : activeRate;
        const wasFallback = usedFallback;
        const releasedRate = activeRate;

        if (isValidUObject(world)) {
            if (!wasFallback) {
                const sub = resolveSubsystem(world);
                if (sub && typeof sub.ApplySlomo === "function") {
                    try {
                        sub.ApplySlomo(SLOMO_TOKEN, 1.0);
                        if (slomoHasKey(sub)) {
                            pendingSubClear = sub;
                        } else {
                            pendingSubClear = null;
                        }
                    } catch (_) {}
                }
            } else {
                const cur = readGlobalDilation(world);
                if (isMarkedDilation(cur, releasedRate)) {
                    setFallbackDilation(world, 1.0);
                }
                guardFallbackRate = releasedRate;
            }
        }

        const postDilation = isValidUObject(world) ? readGlobalDilation(world) : 1.0;
        if (logger) {
            logger.event(
                "SLOW",
                "Released (" + (reason || "done") + ") color=" + activeColor
                + " rate=" + releasedRate.toFixed(2)
                + " elapsed=" + elapsed + "ms"
                + " dilation=" + preDilation.toFixed(2) + "->" + postDilation.toFixed(2)
            );
        }

        active = false;
        activeRate = 1.0;
        activeColor = "";
        endRealMs = 0;
        usedFallback = false;
        guardUntilMs = nowMs + POST_RELEASE_GUARD_MS;
        return true;
    }

    function resetWorld() {
        active = false;
        activeRate = 1.0;
        activeColor = "";
        endRealMs = 0;
        usedFallback = false;
        cachedWorld = null;
        cachedSub = null;
        subDead = false;
        pendingSubClear = null;
        guardUntilMs = 0;
        guardFallbackRate = 0;
    }

    return {
        SLOMO_TOKEN,
        SLOW_MARK,
        start,
        extendOrSwitch,
        maintain,
        maintainGuard,
        release,
        clearLeftoverSlow,
        resetWorld,
        isActive: () => active,
        getColor: () => activeColor,
        getRate: () => activeRate,
        getRemainingMs: (nowMs) => active ? Math.max(0, endRealMs - nowMs) : 0
    };
}

module.exports = {
    SLOMO_TOKEN,
    SLOW_MARK,
    createSlomoController,
    slomoHasKey
};
