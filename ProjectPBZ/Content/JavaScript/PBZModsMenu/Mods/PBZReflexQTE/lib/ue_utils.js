"use strict";

/**
 * Safe UE5 / Puerts runtime helpers for PBZReflexQTE.
 * Written from scratch with defensive guards around UObject validity,
 * world transitions, and cross-version property naming.
 */

function getUE() {
    if (globalThis.__PBZReflexTestUE) return globalThis.__PBZReflexTestUE;
    return require("ue");
}

function getPuerts() {
    if (globalThis.__PBZReflexTestPuerts) return globalThis.__PBZReflexTestPuerts;
    return require("puerts");
}

function isValidUObject(obj) {
    if (!obj || (typeof obj !== "object" && typeof obj !== "function")) return false;
    try {
        const UE = getUE();
        if (UE && UE.KismetSystemLibrary && typeof UE.KismetSystemLibrary.IsValid === "function") {
            return !!UE.KismetSystemLibrary.IsValid(obj);
        }
    } catch (_) {
        return false;
    }
    if (obj.__invalid === true) return false;
    return true;
}

function safeName(obj) {
    if (!obj) return "";
    try {
        if (typeof obj.GetName === "function") return String(obj.GetName() || "");
        if (typeof obj.GetFName === "function") return String(obj.GetFName() || "");
        if (obj.Name !== undefined) return String(obj.Name || "");
    } catch (_) {}
    return "";
}

function safeClassName(obj) {
    if (!obj) return "";
    try {
        if (typeof obj.GetClass === "function") {
            const cls = obj.GetClass();
            if (cls) {
                if (typeof cls.GetName === "function") return String(cls.GetName() || "");
                if (cls.Name !== undefined) return String(cls.Name || "");
            }
        }
        if (obj.Class && typeof obj.Class.GetName === "function") {
            return String(obj.Class.GetName() || "");
        }
    } catch (_) {}
    return "";
}

function safePathName(obj) {
    if (!obj) return "";
    try {
        const UE = getUE();
        if (UE && UE.KismetSystemLibrary && typeof UE.KismetSystemLibrary.GetPathName === "function") {
            return String(UE.KismetSystemLibrary.GetPathName(obj) || "");
        }
        if (typeof obj.GetPathName === "function") return String(obj.GetPathName() || "");
    } catch (_) {}
    return safeClassName(obj) || safeName(obj);
}

function getGameInstance() {
    try {
        const puerts = getPuerts();
        if (puerts && puerts.argv && typeof puerts.argv.getByName === "function") {
            const gi = puerts.argv.getByName("GameInstance");
            if (isValidUObject(gi)) return gi;
        }
    } catch (_) {}
    return undefined;
}

function getWorld(giOverride) {
    const UE = getUE();
    const gi = giOverride || getGameInstance();
    if (!gi) return undefined;
    try {
        if (typeof gi.GetWorld === "function") {
            const w = gi.GetWorld();
            if (isValidUObject(w)) return w;
        }
    } catch (_) {}
    try {
        if (UE && UE.GameplayStatics && typeof UE.GameplayStatics.GetPlayerController === "function") {
            const pc = UE.GameplayStatics.GetPlayerController(gi, 0);
            if (isValidUObject(pc) && typeof pc.GetWorld === "function") {
                const w = pc.GetWorld();
                if (isValidUObject(w)) return w;
            }
        }
    } catch (_) {}
    return undefined;
}

function getPlayerController(worldOrGi) {
    const UE = getUE();
    const ctx = worldOrGi || getWorld() || getGameInstance();
    if (!ctx || !UE || !UE.GameplayStatics) return undefined;
    try {
        const pc = UE.GameplayStatics.GetPlayerController(ctx, 0);
        return isValidUObject(pc) ? pc : undefined;
    } catch (_) {
        return undefined;
    }
}

function getPlayerCharacter(worldOrGi) {
    const UE = getUE();
    const ctx = worldOrGi || getWorld() || getGameInstance();
    if (!ctx || !UE || !UE.GameplayStatics) return undefined;
    try {
        if (typeof UE.GameplayStatics.GetPlayerCharacter === "function") {
            const ch = UE.GameplayStatics.GetPlayerCharacter(ctx, 0);
            if (isValidUObject(ch)) return ch;
        }
    } catch (_) {}
    try {
        const pc = getPlayerController(ctx);
        if (pc) {
            const pawn = typeof pc.K2_GetPawn === "function" ? pc.K2_GetPawn() : pc.Pawn || pc.Character;
            if (isValidUObject(pawn)) return pawn;
        }
    } catch (_) {}
    return undefined;
}

function getGameTimeSeconds(world) {
    if (!world) return 0;
    try {
        const UE = getUE();
        if (UE && UE.GameplayStatics && typeof UE.GameplayStatics.GetTimeSeconds === "function") {
            const t = UE.GameplayStatics.GetTimeSeconds(world);
            if (Number.isFinite(t)) return t;
        }
    } catch (_) {}
    try {
        if (typeof world.GetTimeSeconds === "function") {
            const t = world.GetTimeSeconds();
            if (Number.isFinite(t)) return t;
        }
    } catch (_) {}
    return 0;
}

function readProp(obj, candidates) {
    if (!obj) return undefined;
    for (let i = 0; i < candidates.length; i++) {
        const key = candidates[i];
        try {
            if (obj[key] !== undefined) return obj[key];
        } catch (_) {}
    }
    return undefined;
}

function writeProp(obj, candidates, value) {
    if (!obj) return false;
    for (let i = 0; i < candidates.length; i++) {
        const key = candidates[i];
        try {
            if (obj[key] !== undefined) {
                obj[key] = value;
                return true;
            }
        } catch (_) {}
    }
    return false;
}

function getAbilitySystemComponent(actor) {
    if (!isValidUObject(actor)) return undefined;
    try {
        if (typeof actor.GetAbilitySystemComponent === "function") {
            const asc = actor.GetAbilitySystemComponent();
            if (isValidUObject(asc)) return asc;
        }
    } catch (_) {}
    const direct = readProp(actor, ["AbilitySystemComponent", "AbilitySystem"]);
    return isValidUObject(direct) ? direct : undefined;
}

function arrayLikeToJs(container) {
    if (!container) return [];
    if (Array.isArray(container)) return container;
    try {
        if (typeof container.Num === "function" && typeof container.Get === "function") {
            const count = container.Num();
            const out = new Array(count);
            for (let i = 0; i < count; i++) out[i] = container.Get(i);
            return out;
        }
        if (typeof container.Num === "function" && typeof container.GetRef === "function") {
            const count = container.Num();
            const out = new Array(count);
            for (let i = 0; i < count; i++) out[i] = container.GetRef(i);
            return out;
        }
    } catch (_) {}
    return [];
}

function readLocalText(fullPath) {
    const UE = getUE();
    const puerts = getPuerts();
    if (!fullPath || !UE || !UE.BlueprintPathsLibrary || !UE.EasyCsv || !puerts) return undefined;
    try {
        if (!UE.BlueprintPathsLibrary.FileExists(fullPath)) return undefined;
        const outRef = puerts.$ref("");
        if (!UE.EasyCsv.LoadStringFromLocalFile(fullPath, outRef)) return undefined;
        return String(puerts.$unref(outRef));
    } catch (_) {
        return undefined;
    }
}

function writeLocalText(fullPath, content) {
    const UE = getUE();
    if (!fullPath || !UE || !UE.EasyCsv || typeof UE.EasyCsv.SaveStringToFileWithFullPath !== "function") {
        return false;
    }
    try {
        return !!UE.EasyCsv.SaveStringToFileWithFullPath(String(content), fullPath);
    } catch (_) {
        return false;
    }
}

function resolveModsConfigPath(filename) {
    const UE = getUE();
    if (!UE || !UE.KismetSystemLibrary) return undefined;
    try {
        const K = UE.KismetSystemLibrary;
        const contentDir = String(K.GetProjectContentDirectory() || "").replace(/[\\/]?$/, "/");
        return String(K.ConvertToAbsolutePath(contentDir + "Paks/~mods/" + filename));
    } catch (_) {
        return undefined;
    }
}

function resolveSavedFilePath(filename) {
    const UE = getUE();
    if (!UE || !UE.KismetSystemLibrary) return undefined;
    try {
        const K = UE.KismetSystemLibrary;
        const savedDir = String(K.GetProjectSavedDirectory() || "").replace(/[\\/]?$/, "/");
        return String(K.ConvertToAbsolutePath(savedDir + filename));
    } catch (_) {
        return undefined;
    }
}

function toLocalizedText(text) {
    if (!text) return "";
    try {
        const UE = getUE();
        if (UE && UE.KismetTextLibrary && typeof UE.KismetTextLibrary.Conv_StringToText === "function") {
            return UE.KismetTextLibrary.Conv_StringToText(String(text));
        }
    } catch (_) {}
    return String(text);
}

function getAllActorsOfClass(world, cls) {
    const UE = getUE();
    const puerts = getPuerts();
    if (!world || !cls || !UE || !UE.GameplayStatics || !puerts) return [];
    try {
        const ref = puerts.$ref(UE.NewArray ? UE.NewArray(UE.Actor || cls) : []);
        UE.GameplayStatics.GetAllActorsOfClass(world, cls, ref);
        return arrayLikeToJs(puerts.$unref(ref));
    } catch (_) {
        return [];
    }
}

function getAllObjectsOfClass(cls) {
    const UE = getUE();
    const puerts = getPuerts();
    if (!cls || !UE || !UE.GameplayStatics || !puerts) return [];
    try {
        if (typeof UE.GameplayStatics.GetAllObjectsOfClass === "function") {
            const ref = puerts.$ref(UE.NewArray ? UE.NewArray(UE.Object || cls) : []);
            UE.GameplayStatics.GetAllObjectsOfClass(cls, ref);
            return arrayLikeToJs(puerts.$unref(ref));
        }
    } catch (_) {}
    return [];
}

function loadClassSafe(pathStr) {
    const UE = getUE();
    if (!UE || !pathStr) return undefined;
    try {
        if (typeof UE.Class?.Load === "function") {
            const loaded = UE.Class.Load(pathStr);
            if (loaded) return loaded;
        }
    } catch (_) {}
    try {
        if (UE.KismetSystemLibrary && typeof UE.KismetSystemLibrary.LoadClassAsset_Blocking === "function") {
            const ref = UE.KismetSystemLibrary.Conv_SoftClassPathToSoftClassRef ?
                UE.KismetSystemLibrary.Conv_SoftClassPathToSoftClassRef(pathStr) : pathStr;
            const loaded = UE.KismetSystemLibrary.LoadClassAsset_Blocking(ref);
            if (loaded) return loaded;
        }
    } catch (_) {}
    return undefined;
}

module.exports = {
    getUE,
    getPuerts,
    isValidUObject,
    safeName,
    safeClassName,
    safePathName,
    getGameInstance,
    getWorld,
    getPlayerController,
    getPlayerCharacter,
    getGameTimeSeconds,
    readProp,
    writeProp,
    getAbilitySystemComponent,
    arrayLikeToJs,
    readLocalText,
    writeLocalText,
    resolveModsConfigPath,
    resolveSavedFilePath,
    toLocalizedText,
    getAllActorsOfClass,
    getAllObjectsOfClass,
    loadClassSafe
};
