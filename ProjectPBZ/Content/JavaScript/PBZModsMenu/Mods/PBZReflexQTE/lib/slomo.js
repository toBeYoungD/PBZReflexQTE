"use strict";

/**
 * Native SlomoWorldSubsystem time-dilation controller for PBZReflexQTE.
 * Uses PBZ's priority slomo channel ("PBZReflexQTE.Slow") to avoid fighting
 * per-frame engine dilation resets, with transparent fallback to GameplayStatics
 * when the subsystem is absent.
 */

const { getUE, isValidUObject } = require("./ue_utils");

const SLOMO_TOKEN = "PBZReflexQTE.Slow";

function createSlomoController(logger) {
    let active = false;
    let activeRate = 1.0;
    let activeColor = "";
    let endRealMs = 0;
    let startRealMs = 0;
    let usedFallback = false;
    let cachedWorld = null;
    let cachedSub = null;
    let loggedMode = "";

    function resolveSubsystem(world) {
        if (!isValidUObject(world)) return null;
        if (cachedWorld === world && isValidUObject(cachedSub)) return cachedSub;
        cachedWorld = world;
        cachedSub = null;

        const UE = getUE();
        if (!UE || !UE.SlomoWorldSubsystem) return null;

        try {
            const cls = typeof UE.SlomoWorldSubsystem.StaticClass === "function"
                ? UE.SlomoWorldSubsystem.StaticClass()
                : UE.SlomoWorldSubsystem;
            if (UE.SubsystemBlueprintLibrary && typeof UE.SubsystemBlueprintLibrary.GetWorldSubsystem === "function") {
                const sub = UE.SubsystemBlueprintLibrary.GetWorldSubsystem(world, cls);
                if (isValidUObject(sub)) { cachedSub = sub; return sub; }
            }
            if (UE.GameplayStatics && typeof UE.GameplayStatics.GetWorldSubsystem === "function") {
                const sub = UE.GameplayStatics.GetWorldSubsystem(world, cls);
                if (isValidUObject(sub)) { cachedSub = sub; return sub; }
            }
            if (typeof UE.SlomoWorldSubsystem.Get === "function") {
                const sub = UE.SlomoWorldSubsystem.Get(world);
                if (isValidUObject(sub)) { cachedSub = sub; return sub; }
            }
            if (typeof world.GetSubsystem === "function") {
                const sub = world.GetSubsystem(cls);
                if (isValidUObject(sub)) { cachedSub = sub; return sub; }
            }
        } catch (_) {}
        return null;
    }

    function readGlobalDilation(world) {
        if (!isValidUObject(world)) return 1.0;
        const UE = getUE();
        try {
            if (UE && UE.GameplayStatics && typeof UE.GameplayStatics.GetGlobalTimeDilation === "function") {
                const d = UE.GameplayStatics.GetGlobalTimeDilation(world);
                if (Number.isFinite(d) && d > 0) return d;
            }
        } catch (_) {}
        return 1.0;
    }

    function applyNative(world, rate) {
        const UE = getUE();
        const sub = resolveSubsystem(world);
        if (sub && typeof sub.ApplySlomo === "function") {
            sub.ApplySlomo(SLOMO_TOKEN, rate);
            return "subsystem";
        }
        if (UE && UE.SlomoWorldSubsystem && typeof UE.SlomoWorldSubsystem.ApplySlomo === "function") {
            UE.SlomoWorldSubsystem.ApplySlomo(world, SLOMO_TOKEN, rate);
            return "static";
        }
        return "";
    }

    function clearNative(world) {
        const UE = getUE();
        const sub = resolveSubsystem(world);
        try {
            if (sub) {
                if (typeof sub.RemoveSlomo === "function") { sub.RemoveSlomo(SLOMO_TOKEN); return true; }
                if (typeof sub.ClearSlomo === "function") { sub.ClearSlomo(SLOMO_TOKEN); return true; }
                if (typeof sub.ApplySlomo === "function") { sub.ApplySlomo(SLOMO_TOKEN, 1.0); return true; }
            }
            if (UE && UE.SlomoWorldSubsystem) {
                if (typeof UE.SlomoWorldSubsystem.RemoveSlomo === "function") { UE.SlomoWorldSubsystem.RemoveSlomo(world, SLOMO_TOKEN); return true; }
                if (typeof UE.SlomoWorldSubsystem.ApplySlomo === "function") { UE.SlomoWorldSubsystem.ApplySlomo(world, SLOMO_TOKEN, 1.0); return true; }
            }
        } catch (_) {}
        return false;
    }

    function start(world, rate, durationMs, colorTag, nowMs) {
        if (!isValidUObject(world)) return false;
        const target = Math.max(0.05, Math.min(1.0, Number(rate) || 0.5));
        const currentDilation = readGlobalDilation(world);
        const appliedRate = !active && currentDilation < target ? currentDilation : target;

        let mode = "";
        try {
            mode = applyNative(world, appliedRate);
        } catch (_) {
            mode = "";
        }

        if (mode) {
            usedFallback = false;
            if (loggedMode !== mode && logger) {
                loggedMode = mode;
                logger.info("Slomo channel active via SlomoWorldSubsystem (" + mode + ")");
            }
        } else {
            const UE = getUE();
            usedFallback = true;
            if (loggedMode !== "fallback" && logger) {
                loggedMode = "fallback";
                logger.info("SlomoWorldSubsystem unavailable; using SetGlobalTimeDilation fallback");
            }
            try {
                if (UE && UE.GameplayStatics && typeof UE.GameplayStatics.SetGlobalTimeDilation === "function") {
                    UE.GameplayStatics.SetGlobalTimeDilation(world, appliedRate);
                }
            } catch (_) {}
        }

        active = true;
        activeRate = appliedRate;
        activeColor = colorTag || "";
        startRealMs = nowMs;
        endRealMs = nowMs + Math.max(50, durationMs | 0);
        return true;
    }

    function maintain(world, nowMs) {
        if (!active) return false;
        if (nowMs >= endRealMs) {
            release(world, "timeout");
            return false;
        }
        if (usedFallback) {
            const UE = getUE();
            try {
                const cur = readGlobalDilation(world);
                if (cur > activeRate + 0.02 && UE && UE.GameplayStatics && typeof UE.GameplayStatics.SetGlobalTimeDilation === "function") {
                    UE.GameplayStatics.SetGlobalTimeDilation(world, activeRate);
                }
            } catch (_) {}
        }
        return true;
    }

    function release(world, reason) {
        if (!active) return false;
        const elapsed = Date.now() - startRealMs;
        const measured = isValidUObject(world) ? readGlobalDilation(world) : activeRate;
        if (isValidUObject(world)) {
            const clearedNative = clearNative(world);
            if (!clearedNative || usedFallback) {
                const UE = getUE();
                try {
                    if (UE && UE.GameplayStatics && typeof UE.GameplayStatics.SetGlobalTimeDilation === "function") {
                        UE.GameplayStatics.SetGlobalTimeDilation(world, 1.0);
                    }
                } catch (_) {}
            }
        }
        if (logger) {
            logger.event(
                "SLOW",
                "Released (" + (reason || "done") + ") color=" + activeColor
                + " rate=" + activeRate.toFixed(2)
                + " elapsed=" + elapsed + "ms"
                + " dilation=" + measured.toFixed(2)
            );
        }
        active = false;
        activeRate = 1.0;
        activeColor = "";
        endRealMs = 0;
        usedFallback = false;
        return true;
    }

    function resetWorld() {
        cachedWorld = null;
        cachedSub = null;
    }

    return {
        SLOMO_TOKEN,
        start,
        maintain,
        release,
        resetWorld,
        isActive: () => active,
        getColor: () => activeColor,
        getRate: () => activeRate,
        getRemainingMs: (nowMs) => active ? Math.max(0, endRealMs - nowMs) : 0
    };
}

module.exports = {
    SLOMO_TOKEN,
    createSlomoController
};
