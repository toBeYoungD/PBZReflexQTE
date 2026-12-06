"use strict";

/**
 * Dual-channel instant early-exit detector for PBZReflexQTE.
 * Channel 1: Edge-triggered physical keyboard, mouse, and gamepad inputs.
 * Channel 2: Fresh player GAS counter/dodge/weapon-switch ability activations.
 */

const { isValidUObject, safeClassName, safeName, readProp, getAbilitySystemComponent, arrayLikeToJs } = require("./ue_utils");

const DEFENSE_KEY_NAMES = [
    "RightMouseButton", "LeftMouseButton", "ThumbMouseButton", "ThumbMouseButton2",
    "SpaceBar", "LeftShift", "LeftAlt", "Q", "E", "R", "F", "C", "V",
    "One", "Two", "Three", "Four",
    "Gamepad_LeftShoulder", "Gamepad_RightShoulder",
    "Gamepad_LeftTrigger", "Gamepad_RightTrigger",
    "Gamepad_FaceButton_Bottom", "Gamepad_FaceButton_Right",
    "Gamepad_FaceButton_Left", "Gamepad_FaceButton_Top",
    "Gamepad_DPad_Up", "Gamepad_DPad_Down", "Gamepad_DPad_Left", "Gamepad_DPad_Right"
];

const EXTRA_INPUT_KEY_NAMES = [
    "W", "A", "S", "D", "Z", "X", "Tab",
    "Gamepad_LeftThumbstick", "Gamepad_RightThumbstick"
];

const COUNTER_ABILITY_RE = /_SWT|GuardPoint|Deflect|Parry|Dodge|PerfectDodge|Dash|Evade|Counter/i;

function makeKeyStruct(name) {
    return { KeyName: name };
}

function getActiveAbilityTokens(player) {
    const tokens = new Set();
    const asc = getAbilitySystemComponent(player);
    if (!asc) return tokens;

    const specs = typeof asc.GetActivatableAbilities === "function"
        ? arrayLikeToJs(asc.GetActivatableAbilities())
        : arrayLikeToJs(readProp(asc, ["ActivatableAbilities"]));

    for (let i = 0; i < specs.length; i++) {
        const spec = specs[i];
        if (!spec) continue;
        const activeProp = readProp(spec, ["ActiveCount", "bIsActive", "IsActive"]);
        const isActive = typeof activeProp === "number" ? activeProp > 0 : !!activeProp ||
            (typeof spec.IsActive === "function" && !!spec.IsActive());
        if (!isActive) continue;

        const inst = readProp(spec, ["PrimaryInstance", "AbilityInstance", "Ability"]);
        const cls = safeClassName(inst || spec);
        const nm = safeName(inst || spec);
        tokens.add((cls || nm) + "#" + i);
    }
    return tokens;
}

function createEarlyExitMonitor(logger) {
    const keyStructs = new Map();
    const prevKeyState = new Map();
    let baselineAbilities = new Set();

    function getStruct(name) {
        let s = keyStructs.get(name);
        if (!s) {
            s = makeKeyStruct(name);
            keyStructs.set(name, s);
        }
        return s;
    }

    function keyListForPolicy(policy) {
        return policy === "AnyInput"
            ? DEFENSE_KEY_NAMES.concat(EXTRA_INPUT_KEY_NAMES)
            : DEFENSE_KEY_NAMES;
    }

    function isKeyDownSafe(pc, name) {
        if (!isValidUObject(pc) || typeof pc.IsInputKeyDown !== "function") return false;
        try {
            return !!pc.IsInputKeyDown(getStruct(name));
        } catch (_) {
            return false;
        }
    }

    function captureBaseline(pc, player, policy) {
        prevKeyState.clear();
        const keys = keyListForPolicy(policy);
        for (const name of keys) {
            prevKeyState.set(name, isKeyDownSafe(pc, name));
        }
        baselineAbilities = getActiveAbilityTokens(player);
    }

    function checkReleaseTrigger(pc, player, cfg) {
        if (!cfg.InstantRelease) return null;

        const policy = cfg.ReleasePolicy || "Smart";
        const keys = keyListForPolicy(policy);

        // Channel 1: Rising-edge detection on physical keys
        for (const name of keys) {
            const down = isKeyDownSafe(pc, name);
            const wasDown = prevKeyState.get(name) === true;
            prevKeyState.set(name, down);
            if (!wasDown && down) {
                if (logger) logger.event("QTE_EXIT", "Input edge detected: " + name);
                return "input:" + name;
            }
        }

        // Channel 2: Fresh GAS ability activation (Smart or AnyInput)
        if (policy !== "KeysOnly" && isValidUObject(player)) {
            const current = getActiveAbilityTokens(player);
            for (const tok of current) {
                if (baselineAbilities.has(tok)) continue;
                baselineAbilities.add(tok);
                if (policy === "AnyInput" || COUNTER_ABILITY_RE.test(tok)) {
                    if (logger) logger.event("QTE_EXIT", "Player counter/action ability started: " + tok);
                    return "ability:" + tok;
                }
            }
            // Keep baseline clean when abilities finish
            for (const oldTok of baselineAbilities) {
                if (!current.has(oldTok)) baselineAbilities.delete(oldTok);
            }
        }

        return null;
    }

    function reset() {
        prevKeyState.clear();
        baselineAbilities.clear();
    }

    return {
        captureBaseline,
        checkReleaseTrigger,
        reset,
        getActiveAbilityTokens
    };
}

module.exports = {
    createEarlyExitMonitor,
    getActiveAbilityTokens,
    COUNTER_ABILITY_RE
};
