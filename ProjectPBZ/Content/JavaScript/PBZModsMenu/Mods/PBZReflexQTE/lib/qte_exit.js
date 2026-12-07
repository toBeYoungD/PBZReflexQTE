"use strict";

/**
 * Color-specific dual-channel instant early-exit detector for PBZReflexQTE.
 * Channel 1: Edge-triggered physical inputs scoped by alert color (red=dodge, blue=parry, dark=either)
 *            or expanded combat keys in AnyInput mode.
 * Channel 2: Fresh player GAS ability activations classified by action kind (dodge / parry / both),
 *            plus optional GasProbe diagnostic logging and active switch-ability detection.
 */

const {
    isValidUObject,
    safeClassName,
    safeName,
    getAbilitySystemComponent,
    getAbilitySpecs,
    getSpecAbilityInstances,
    isAbilitySpecActive,
    makeKeyStruct
} = require("./ue_utils");

const RED_KEYS = [
    "SpaceBar",
    "LeftShift",
    "Gamepad_RightShoulder",
    "Gamepad_FaceButton_Right"
];

const BLUE_KEYS = [
    "RightMouseButton",
    "Gamepad_LeftShoulder"
];

const EXTRA_ACTION_KEYS = [
    "Q",
    "E",
    "R",
    "Gamepad_DPad_Left",
    "Gamepad_DPad_Right",
    "Gamepad_FaceButton_Top"
];

const PLAYER_SWITCH_RE = /switchweapon|weaponswitch|swapweapon|yiwu|changeweapon|qiehuan|_swt\b|swt_|GuardPoint/i;
const PLAYER_DODGE_RE = /dodge|evade|roll|dash|shanbi|guibu|ghoststep|stepback|blink/i;
const PLAYER_PARRY_RE = /parry|deflect|guard|block|\bgp\b|_gp_|counter|gedang|tanfan|fangfan|liushui|kanpo|clash/i;
const SWT_DETECT_RE = /_SWT|SwitchWeapon|GuardPoint/i;

function classifyAbility(abilityName) {
    if (!abilityName || abilityName === "?") return null;
    if (PLAYER_SWITCH_RE.test(abilityName)) return "both";
    const isDodge = PLAYER_DODGE_RE.test(abilityName);
    const isParry = PLAYER_PARRY_RE.test(abilityName);
    if (isDodge && isParry) return "both";
    if (isDodge) return "dodge";
    if (isParry) return "parry";
    return null;
}

function gasMatchesColor(kind, color) {
    if (!kind) return false;
    if (kind === "both") return true;
    const c = color || "dark";
    if (c === "dark" || c === "purple") return kind === "dodge" || kind === "parry";
    if (c === "red") return kind === "dodge";
    if (c === "blue") return kind === "parry";
    return false;
}

function keyListForColorAndPolicy(color, policy) {
    const out = [];
    const seen = new Set();
    const pushAll = (list) => {
        for (const k of list) {
            if (!seen.has(k)) {
                seen.add(k);
                out.push(k);
            }
        }
    };

    if (policy === "AnyInput") {
        pushAll(RED_KEYS);
        pushAll(BLUE_KEYS);
        pushAll(EXTRA_ACTION_KEYS);
        return out;
    }

    const c = color || "dark";
    if (c === "red") {
        pushAll(RED_KEYS);
    } else if (c === "blue") {
        pushAll(BLUE_KEYS);
    } else {
        pushAll(RED_KEYS);
        pushAll(BLUE_KEYS);
    }
    return out;
}

function getActiveAbilityTokens(player) {
    const tokens = new Set();
    const asc = getAbilitySystemComponent(player);
    if (!asc) return tokens;

    const specs = getAbilitySpecs(asc);
    for (let i = 0; i < specs.length; i++) {
        const spec = specs[i];
        if (!isAbilitySpecActive(spec)) continue;
        const instances = getSpecAbilityInstances(spec);
        const primary = instances[0] || spec;
        const cls = safeClassName(primary);
        const nm = safeName(primary);
        tokens.add((cls || nm) + "#" + i);
    }
    return tokens;
}

function abilityNameFromToken(tok) {
    const hashIdx = tok.lastIndexOf("#");
    return hashIdx >= 0 ? tok.slice(0, hashIdx) : tok;
}

function createEarlyExitMonitor(logger) {
    const keyStructs = new Map();
    const keyArmed = new Map();
    const abilityClassCache = new Map();
    let baselineAbilities = new Set();
    let probedAbilities = new Set();
    let activeColor = "dark";
    let activePolicy = "Smart";

    function getStruct(name) {
        let s = keyStructs.get(name);
        if (!s) {
            s = makeKeyStruct(name);
            keyStructs.set(name, s);
        }
        return s;
    }

    function isKeyDownSafe(pc, name) {
        if (!isValidUObject(pc) || typeof pc.IsInputKeyDown !== "function") return false;
        try {
            return !!pc.IsInputKeyDown(getStruct(name));
        } catch (_) {
            return false;
        }
    }

    function classifyCached(abilityName) {
        if (abilityClassCache.has(abilityName)) return abilityClassCache.get(abilityName);
        const kind = classifyAbility(abilityName);
        abilityClassCache.set(abilityName, kind);
        return kind;
    }

    function captureBaseline(pc, player, policy, color) {
        activePolicy = policy || "Smart";
        activeColor = color || "dark";
        keyArmed.clear();
        const keys = keyListForColorAndPolicy(activeColor, activePolicy);
        for (const name of keys) {
            const held = isKeyDownSafe(pc, name);
            keyArmed.set(name, !held);
        }
        baselineAbilities = getActiveAbilityTokens(player);
        probedAbilities = new Set();
    }

    function checkReleaseTrigger(pc, player, cfg, color, onSwitchAbility) {
        if (!cfg || !cfg.InstantRelease) return null;

        const policy = cfg.ReleasePolicy || "Smart";
        const effectiveColor = color || activeColor || "dark";
        if (effectiveColor !== activeColor || policy !== activePolicy) {
            activeColor = effectiveColor;
            activePolicy = policy;
            for (const name of keyListForColorAndPolicy(effectiveColor, policy)) {
                if (!keyArmed.has(name)) {
                    keyArmed.set(name, !isKeyDownSafe(pc, name));
                }
            }
        }

        const keys = keyListForColorAndPolicy(effectiveColor, policy);

        // Channel 1: Armed key press detection (held keys arm upon release)
        for (const name of keys) {
            const down = isKeyDownSafe(pc, name);
            const armed = keyArmed.get(name);
            if (!armed) {
                if (!down) keyArmed.set(name, true);
            } else if (down) {
                if (logger) logger.event("QTE_EXIT", "Input matched color=" + effectiveColor + " key=" + name);
                return "input:" + name;
            }
        }

        // Channel 2: Fresh GAS ability activation (Smart / AnyInput) + GasProbe
        const runGas = policy !== "KeysOnly" || !!cfg.GasProbe;
        if (runGas && isValidUObject(player)) {
            const current = getActiveAbilityTokens(player);
            for (const tok of current) {
                if (baselineAbilities.has(tok)) continue;
                baselineAbilities.add(tok);
                const abName = abilityNameFromToken(tok);
                const kind = classifyCached(abName);

                if (cfg.GasProbe && !probedAbilities.has(abName)) {
                    probedAbilities.add(abName);
                    if (logger) {
                        logger.event("GAS_PROBE", "Ability=" + abName + " kind=" + (kind || "unmatched"));
                    }
                }

                if (SWT_DETECT_RE.test(abName) && typeof onSwitchAbility === "function") {
                    try { onSwitchAbility(abName); } catch (_) {}
                }

                if (policy !== "KeysOnly") {
                    const matched = policy === "AnyInput" || gasMatchesColor(kind, effectiveColor);
                    if (matched) {
                        if (logger) {
                            logger.event("QTE_EXIT", "Ability matched color=" + effectiveColor + " ability=" + abName + " kind=" + (kind || "any"));
                        }
                        return "ability:" + tok;
                    }
                }
            }
            for (const oldTok of baselineAbilities) {
                if (!current.has(oldTok)) baselineAbilities.delete(oldTok);
            }
        }

        return null;
    }

    function reset() {
        keyArmed.clear();
        baselineAbilities.clear();
        probedAbilities.clear();
        activeColor = "dark";
        activePolicy = "Smart";
    }

    return {
        captureBaseline,
        checkReleaseTrigger,
        reset,
        getActiveAbilityTokens
    };
}

module.exports = {
    RED_KEYS,
    BLUE_KEYS,
    EXTRA_ACTION_KEYS,
    createEarlyExitMonitor,
    getActiveAbilityTokens,
    classifyAbility,
    gasMatchesColor,
    keyListForColorAndPolicy
};
