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

function getTestHooks() {
    return globalThis.__PBZReflexTestHooks || null;
}

function safeUEType(name) {
    if (!name) return undefined;
    try {
        const UE = getUE();
        return UE ? UE[name] : undefined;
    } catch (_) {
        return undefined;
    }
}

function safeStaticClass(name) {
    const typeObj = safeUEType(name);
    if (!typeObj) return undefined;
    try {
        if (typeof typeObj.StaticClass === "function") {
            return typeObj.StaticClass();
        }
    } catch (_) {}
    return typeObj;
}

function getPuerts() {
    if (globalThis.__PBZReflexTestPuerts) return globalThis.__PBZReflexTestPuerts;
    return require("puerts");
}

function isValidUObject(obj) {
    if (!obj || (typeof obj !== "object" && typeof obj !== "function")) return false;
    try {
        const K = safeUEType("KismetSystemLibrary");
        if (K && typeof K.IsValid === "function") {
            return !!K.IsValid(obj);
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
        const K = safeUEType("KismetSystemLibrary");
        if (K && typeof K.GetPathName === "function") {
            return String(K.GetPathName(obj) || "");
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
    const GS = safeUEType("GameplayStatics");
    const gi = giOverride || getGameInstance();
    if (!gi) return undefined;
    try {
        if (typeof gi.GetWorld === "function") {
            const w = gi.GetWorld();
            if (isValidUObject(w)) return w;
        }
    } catch (_) {}
    try {
        if (GS && typeof GS.GetPlayerController === "function") {
            const pc = GS.GetPlayerController(gi, 0);
            if (isValidUObject(pc) && typeof pc.GetWorld === "function") {
                const w = pc.GetWorld();
                if (isValidUObject(w)) return w;
            }
        }
    } catch (_) {}
    return undefined;
}

function getPlayerController(worldOrGi) {
    const GS = safeUEType("GameplayStatics");
    const ctx = worldOrGi || getWorld() || getGameInstance();
    if (!ctx || !GS) return undefined;
    try {
        const pc = GS.GetPlayerController(ctx, 0);
        return isValidUObject(pc) ? pc : undefined;
    } catch (_) {
        return undefined;
    }
}

function getPlayerCharacter(worldOrGi) {
    const GS = safeUEType("GameplayStatics");
    const ctx = worldOrGi || getWorld() || getGameInstance();
    if (!ctx || !GS) return undefined;
    try {
        if (typeof GS.GetPlayerCharacter === "function") {
            const ch = GS.GetPlayerCharacter(ctx, 0);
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
        const GS = safeUEType("GameplayStatics");
        if (GS && typeof GS.GetTimeSeconds === "function") {
            const t = GS.GetTimeSeconds(world);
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

function getAbilitySpecs(asc) {
    if (!isValidUObject(asc)) return [];
    try {
        if (typeof asc.GetActivatableAbilities === "function") {
            const res = arrayLikeToJs(asc.GetActivatableAbilities());
            if (res.length) return res;
        }
    } catch (_) {}
    try {
        const container = readProp(asc, ["ActivatableAbilities", "ActivatableAbilitySpecs"]);
        if (container) {
            const items = readProp(container, ["Items"]);
            if (items) {
                const res = arrayLikeToJs(items);
                if (res.length) return res;
            }
            const direct = arrayLikeToJs(container);
            if (direct.length) return direct;
        }
    } catch (_) {}
    return [];
}

function getSpecAbilityInstances(spec) {
    if (!spec) return [];
    const seen = new Set();
    const out = [];
    const addIfValid = (obj) => {
        if (!isValidUObject(obj) || seen.has(obj)) return;
        seen.add(obj);
        out.push(obj);
    };

    addIfValid(readProp(spec, ["PrimaryInstance", "AbilityInstance"]));
    for (const inst of arrayLikeToJs(readProp(spec, ["NonReplicatedInstances"]))) addIfValid(inst);
    for (const inst of arrayLikeToJs(readProp(spec, ["ReplicatedInstances"]))) addIfValid(inst);
    addIfValid(readProp(spec, ["Ability"]));
    return out;
}

function isAbilitySpecActive(spec) {
    if (!spec) return false;
    try {
        const activeProp = readProp(spec, ["ActiveCount", "bIsActive", "IsActive"]);
        if (typeof activeProp === "number") return activeProp > 0;
        if (activeProp) return true;
        if (typeof spec.IsActive === "function") return !!spec.IsActive();
    } catch (_) {}
    return false;
}

function readLocalText(fullPath) {
    const BPL = safeUEType("BlueprintPathsLibrary");
    const EasyCsv = safeUEType("EasyCsv");
    const puerts = getPuerts();
    if (!fullPath || !BPL || !EasyCsv || !puerts) return undefined;
    try {
        if (!BPL.FileExists(fullPath)) return undefined;
        const outRef = puerts.$ref("");
        if (!EasyCsv.LoadStringFromLocalFile(fullPath, outRef)) return undefined;
        return String(puerts.$unref(outRef));
    } catch (_) {
        return undefined;
    }
}

function writeLocalText(fullPath, content) {
    const EasyCsv = safeUEType("EasyCsv");
    if (!fullPath || !EasyCsv || typeof EasyCsv.SaveStringToFileWithFullPath !== "function") {
        return false;
    }
    try {
        return !!EasyCsv.SaveStringToFileWithFullPath(String(content), fullPath);
    } catch (_) {
        return false;
    }
}

function resolveModsConfigPath(filename) {
    const K = safeUEType("KismetSystemLibrary");
    if (!K) return undefined;
    try {
        const contentDir = String(K.GetProjectContentDirectory() || "").replace(/[\\/]?$/, "/");
        return String(K.ConvertToAbsolutePath(contentDir + "Paks/~mods/" + filename));
    } catch (_) {
        return undefined;
    }
}

function resolveSavedFilePath(filename) {
    const K = safeUEType("KismetSystemLibrary");
    if (!K) return undefined;
    try {
        const savedDir = String(K.GetProjectSavedDirectory() || "").replace(/[\\/]?$/, "/");
        return String(K.ConvertToAbsolutePath(savedDir + filename));
    } catch (_) {
        return undefined;
    }
}

function toLocalizedText(text) {
    if (!text) return "";
    try {
        const KTL = safeUEType("KismetTextLibrary");
        if (KTL && typeof KTL.Conv_StringToText === "function") {
            return KTL.Conv_StringToText(String(text));
        }
    } catch (_) {}
    return String(text);
}

function getAllActorsOfClass(world, cls) {
    const GS = safeUEType("GameplayStatics");
    const puerts = getPuerts();
    if (!world || !cls || !GS || !puerts) return [];
    try {
        const NewArray = safeUEType("NewArray");
        const elemType = safeUEType("Actor") || cls;
        let container = [];
        if (typeof NewArray === "function") {
            try { container = NewArray(elemType); } catch (_) { container = []; }
        }
        const ref = puerts.$ref(container);
        GS.GetAllActorsOfClass(world, cls, ref);
        return arrayLikeToJs(puerts.$unref(ref));
    } catch (_) {
        return [];
    }
}

function getAllObjectsOfClass(cls) {
    const GS = safeUEType("GameplayStatics");
    const puerts = getPuerts();
    if (!cls || !GS || !puerts) return [];
    try {
        if (typeof GS.GetAllObjectsOfClass === "function") {
            const NewArray = safeUEType("NewArray");
            const elemType = safeUEType("Object") || cls;
            let container = [];
            if (typeof NewArray === "function") {
                try { container = NewArray(elemType); } catch (_) { container = []; }
            }
            const ref = puerts.$ref(container);
            GS.GetAllObjectsOfClass(cls, ref);
            return arrayLikeToJs(puerts.$unref(ref));
        }
    } catch (_) {}
    return [];
}

function loadClassSafe(pathStr) {
    if (!pathStr) return undefined;
    try {
        const Cls = safeUEType("Class");
        if (Cls && typeof Cls.Load === "function") {
            const loaded = Cls.Load(pathStr);
            if (loaded) return loaded;
        }
    } catch (_) {}
    try {
        const K = safeUEType("KismetSystemLibrary");
        if (K && typeof K.LoadClassAsset_Blocking === "function") {
            const ref = typeof K.Conv_SoftClassPathToSoftClassRef === "function"
                ? K.Conv_SoftClassPathToSoftClassRef(pathStr) : pathStr;
            const loaded = K.LoadClassAsset_Blocking(ref);
            if (loaded) return loaded;
        }
    } catch (_) {}
    return undefined;
}

function loadAssetSafe(pathStr) {
    if (!pathStr) return undefined;
    try {
        const Obj = safeUEType("Object");
        if (Obj && typeof Obj.Load === "function") {
            const loaded = Obj.Load(pathStr);
            if (loaded) return loaded;
        }
    } catch (_) {}
    try {
        const K = safeUEType("KismetSystemLibrary");
        if (K && typeof K.LoadAsset_Blocking === "function") {
            const ref = typeof K.Conv_SoftObjectPathToSoftObjectRef === "function"
                ? K.Conv_SoftObjectPathToSoftObjectRef(pathStr) : pathStr;
            const loaded = K.LoadAsset_Blocking(ref);
            if (loaded) return loaded;
        }
    } catch (_) {}
    return undefined;
}

module.exports = {
    getUE,
    getTestHooks,
    safeUEType,
    safeStaticClass,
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
    getAbilitySpecs,
    getSpecAbilityInstances,
    isAbilitySpecActive,
    readLocalText,
    writeLocalText,
    resolveModsConfigPath,
    resolveSavedFilePath,
    toLocalizedText,
    getAllActorsOfClass,
    getAllObjectsOfClass,
    loadClassSafe,
    loadAssetSafe
};
