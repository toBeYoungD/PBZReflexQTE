"use strict";

/**
 * Configuration schema, defaults, TXT/INI serialization, and validation
 * for PBZReflexQTE (Saved/PBZModsMenu/Settings/PBZReflexQTE.txt).
 */

const {
    readLocalText,
    writeLocalText,
    resolveModsConfigPath,
    resolveSavedFilePath
} = require("./ue_utils");

const CONFIG_FILENAME = "PBZReflexQTE.txt";
const SAVED_SUBDIR = "PBZModsMenu/Settings/";

const RATE_CHOICES = ["Off", "0.15", "0.2", "0.25", "0.3", "0.4", "0.5", "0.6", "0.7", "0.8", "0.9"];
const RELEASE_POLICIES = ["Smart", "AnyInput", "KeysOnly"];
const SCOPE_CHOICES = ["Always", "SlowMoOnly"];
const WINDOW_CHOICES = ["Off", "1.5", "2", "3", "Always"];
const SPAM_CD_CHOICES = ["Game", "0.2", "0.1", "Off"];

const SCHEMA = [
    { key: "RedRate", section: "SlowMo", kind: "choice", choices: RATE_CHOICES, default: "0.2" },
    { key: "BlueRate", section: "SlowMo", kind: "choice", choices: RATE_CHOICES, default: "0.2" },
    { key: "DarkRate", section: "SlowMo", kind: "choice", choices: RATE_CHOICES, default: "0.25" },
    { key: "RedProb", section: "SlowMo", kind: "int", min: 0, max: 100, step: 5, default: 100 },
    { key: "BlueProb", section: "SlowMo", kind: "int", min: 0, max: 100, step: 5, default: 100 },
    { key: "DarkProb", section: "SlowMo", kind: "int", min: 0, max: 100, step: 5, default: 100 },
    { key: "MinSlowMs", section: "SlowMo", kind: "int", min: 100, max: 2000, step: 50, default: 100 },
    { key: "StandardLeadMs", section: "SlowMo", kind: "int", min: 0, max: 350, step: 10, default: 150 },
    { key: "DarkLeadMs", section: "SlowMo", kind: "int", min: 0, max: 350, step: 10, default: 30 },

    { key: "InstantRelease", section: "QTE", kind: "bool", default: true },
    { key: "ReleasePolicy", section: "QTE", kind: "choice", choices: RELEASE_POLICIES, default: "Smart" },
    { key: "EdgeGlow", section: "QTE", kind: "bool", default: true },
    { key: "GasProbe", section: "QTE", kind: "bool", default: false },
    { key: "FilterAllies", section: "QTE", kind: "bool", default: true },

    { key: "AssistScope", section: "Defense", kind: "choice", choices: SCOPE_CHOICES, default: "Always" },
    { key: "ParryWindow", section: "Defense", kind: "choice", choices: WINDOW_CHOICES, default: "2" },
    { key: "EvadeWindow", section: "Defense", kind: "choice", choices: WINDOW_CHOICES, default: "2" },
    { key: "SpamGuardCd", section: "Defense", kind: "choice", choices: SPAM_CD_CHOICES, default: "Off" },
    { key: "PerfectEvadeAssist", section: "Defense", kind: "bool", default: true },
    { key: "SwitchCounterInvuln", section: "Defense", kind: "bool", default: true }
];

const SCHEMA_BY_KEY = Object.create(null);
for (const item of SCHEMA) {
    SCHEMA_BY_KEY[item.key] = item;
}

function createDefaults() {
    const out = {};
    for (const item of SCHEMA) {
        out[item.key] = item.default;
    }
    return out;
}

function parseBooleanValue(raw, fallback) {
    if (typeof raw === "boolean") return raw;
    const text = String(raw || "").trim().toLowerCase();
    if (text === "true" || text === "on" || text === "1" || text === "yes") return true;
    if (text === "false" || text === "off" || text === "0" || text === "no") return false;
    return fallback;
}

function parseIntValue(item, raw) {
    const num = Number(raw);
    if (!Number.isFinite(num)) return item.default;
    let clamped = Math.round(num);
    if (clamped < item.min) clamped = item.min;
    if (clamped > item.max) clamped = item.max;
    return clamped;
}

function parseChoiceValue(item, raw) {
    const text = String(raw === undefined ? "" : raw).trim();
    const lower = text.toLowerCase();
    for (const opt of item.choices) {
        if (String(opt).toLowerCase() === lower) return opt;
    }
    return item.default;
}

function normalizeConfig(input) {
    const base = createDefaults();
    if (!input || typeof input !== "object") return base;
    for (const item of SCHEMA) {
        if (input[item.key] === undefined) continue;
        if (item.kind === "bool") base[item.key] = parseBooleanValue(input[item.key], item.default);
        else if (item.kind === "int") base[item.key] = parseIntValue(item, input[item.key]);
        else if (item.kind === "choice") base[item.key] = parseChoiceValue(item, input[item.key]);
    }
    return base;
}

function parseIniText(text) {
    const rawMap = Object.create(null);
    if (typeof text !== "string" || !text.trim()) return rawMap;
    const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
        const cleaned = lines[i].replace(/[;#].*$/, "").trim();
        if (!cleaned || /^\[.*\]$/.test(cleaned)) continue;
        const m = /^([A-Za-z0-9_]+)\s*=\s*(.+)$/.exec(cleaned);
        if (!m) continue;
        const key = m[1];
        if (SCHEMA_BY_KEY[key]) {
            rawMap[key] = m[2].trim();
        }
    }
    return rawMap;
}

function serializeIni(config) {
    const norm = normalizeConfig(config);
    const sections = ["SlowMo", "QTE", "Defense"];
    const header = [
        "; PBZReflexQTE Configuration File",
        "; You can adjust these options live in-game via F9 -> Mods Menu -> Reflex QTE Assist.",
        ""
    ];
    const lines = [...header];
    for (const sec of sections) {
        lines.push("[" + sec + "]");
        for (const item of SCHEMA) {
            if (item.section !== sec) continue;
            const val = item.kind === "bool" ? (norm[item.key] ? "true" : "false") : String(norm[item.key]);
            lines.push(item.key + "=" + val);
        }
        lines.push("");
    }
    return lines.join("\r\n");
}

function createConfigManager(logger) {
    let activeConfig = createDefaults();
    let lastRawText = "";
    let lastPollMs = 0;
    const listeners = new Set();

    function notify(nextCfg) {
        for (const fn of listeners) {
            try { fn(nextCfg); } catch (_) {}
        }
    }

    function resolveActiveConfigPath() {
        try {
            const mm = globalThis.PBZModsMenu;
            if (mm && typeof mm.settingsPath === "function") {
                const p = mm.settingsPath("PBZReflexQTE");
                if (typeof p === "string" && p.length > 0) return p;
            }
        } catch (_) {}
        return resolveSavedFilePath(SAVED_SUBDIR + CONFIG_FILENAME)
            || resolveModsConfigPath(CONFIG_FILENAME);
    }

    function applyNormalized(nextCfg, persistIfMissing) {
        const changedKeys = [];
        for (const item of SCHEMA) {
            if (activeConfig[item.key] !== nextCfg[item.key]) changedKeys.push(item.key);
        }
        activeConfig = nextCfg;
        if (persistIfMissing) {
            const path = resolveActiveConfigPath();
            if (path) {
                const body = serializeIni(activeConfig);
                writeLocalText(path, body);
                lastRawText = body;
            }
        }
        if (changedKeys.length) {
            notify(activeConfig);
            if (logger) logger.info("Settings updated (" + changedKeys.join(", ") + ")");
        }
        return activeConfig;
    }

    function loadFromDisk(forceCreate) {
        const path = resolveActiveConfigPath();
        if (!path) return activeConfig;
        let text = readLocalText(path);
        if (typeof text !== "string") {
            const legacyPath = resolveModsConfigPath(CONFIG_FILENAME);
            const legacyText = legacyPath && legacyPath !== path ? readLocalText(legacyPath) : undefined;
            if (typeof legacyText === "string") {
                const normalizedLegacy = normalizeConfig(parseIniText(legacyText));
                const migratedBody = serializeIni(normalizedLegacy);
                writeLocalText(path, migratedBody);
                lastRawText = migratedBody;
                if (logger) logger.info("Migrated settings from ~mods to writable Saved path");
                return applyNormalized(normalizedLegacy, false);
            }
            if (forceCreate) {
                const defaults = createDefaults();
                const body = serializeIni(defaults);
                if (writeLocalText(path, body)) {
                    lastRawText = body;
                    if (logger) logger.info("Created default config: " + path);
                }
                activeConfig = defaults;
            }
            return activeConfig;
        }
        if (text === lastRawText) return activeConfig;
        lastRawText = text;
        const parsed = parseIniText(text);
        const normalized = normalizeConfig(parsed);
        return applyNormalized(normalized, false);
    }

    function updateFromMenuValues(values) {
        if (!values || typeof values !== "object") return;
        const merged = Object.assign({}, activeConfig, values);
        const normalized = normalizeConfig(merged);
        applyNormalized(normalized, false);
    }

    function pollIfDue() {
        const now = Date.now();
        if (now - lastPollMs < 15000) return;
        lastPollMs = now;
        loadFromDisk(false);
    }

    function subscribe(fn) {
        if (typeof fn === "function") listeners.add(fn);
        return () => listeners.delete(fn);
    }

    function summaryString() {
        return [
            "Red=" + activeConfig.RedRate + "(" + activeConfig.RedProb + "%)",
            "Blue=" + activeConfig.BlueRate + "(" + activeConfig.BlueProb + "%)",
            "Dark=" + activeConfig.DarkRate + "(" + activeConfig.DarkProb + "%)",
            "Lead=" + activeConfig.StandardLeadMs + "ms/" + activeConfig.DarkLeadMs + "ms",
            "Release=" + (activeConfig.InstantRelease ? activeConfig.ReleasePolicy : "Off"),
            "EdgeGlow=" + activeConfig.EdgeGlow,
            "GasProbe=" + activeConfig.GasProbe,
            "Scope=" + activeConfig.AssistScope,
            "Parry=" + activeConfig.ParryWindow,
            "Evade=" + activeConfig.EvadeWindow,
            "SpamCd=" + activeConfig.SpamGuardCd,
            "SwitchInvuln=" + activeConfig.SwitchCounterInvuln
        ].join(" ");
    }

    return {
        get: () => activeConfig,
        loadFromDisk,
        pollIfDue,
        updateFromMenuValues,
        subscribe,
        summaryString
    };
}

module.exports = {
    CONFIG_FILENAME,
    SCHEMA,
    RATE_CHOICES,
    RELEASE_POLICIES,
    SCOPE_CHOICES,
    WINDOW_CHOICES,
    SPAM_CD_CHOICES,
    createDefaults,
    normalizeConfig,
    parseIniText,
    serializeIni,
    createConfigManager
};
