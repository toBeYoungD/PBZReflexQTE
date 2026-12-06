"use strict";

/**
 * Buffered persistent logger for PBZReflexQTE.
 * Writes timestamped entries to %LOCALAPPDATA%/ProjectPBZ/Saved/PBZReflexQTE-*.log
 * with bounded per-part file rotation and safe console mirroring.
 */

const { resolveSavedFilePath, writeLocalText } = require("./ue_utils");

const LOG_TAG = "[PBZReflexQTE]";
const MAX_PART_BYTES = 1500000;
const FLUSH_INTERVAL_MS = 2000;

function pad2(n) {
    return n < 10 ? "0" + n : String(n);
}

function formatStartStamp(date) {
    return date.getFullYear()
        + pad2(date.getMonth() + 1)
        + pad2(date.getDate())
        + "-"
        + pad2(date.getHours())
        + pad2(date.getMinutes())
        + pad2(date.getSeconds());
}

function formatLineStamp(date) {
    const ms = date.getMilliseconds();
    const msStr = ms < 10 ? "00" + ms : ms < 100 ? "0" + ms : String(ms);
    return pad2(date.getHours()) + ":" + pad2(date.getMinutes()) + ":" + pad2(date.getSeconds()) + "." + msStr;
}

function createLogger() {
    const startStamp = formatStartStamp(new Date());
    let partIndex = 1;
    let lines = [];
    let partChars = 0;
    let dirty = false;
    let lastFlushMs = 0;

    function currentFilename() {
        const suffix = partIndex === 1 ? "" : "-part" + partIndex;
        return "PBZReflexQTE-" + startStamp + suffix + ".log";
    }

    function rotatePartIfNeeded() {
        if (partChars * 2 < MAX_PART_BYTES) return;
        flush(true);
        partIndex += 1;
        lines = [];
        partChars = 0;
    }

    function write(category, message) {
        const now = new Date();
        const safeMsg = String(message === undefined ? "" : message).replace(/[\r\n]+/g, " ");
        const line = formatLineStamp(now) + " " + LOG_TAG + " [" + category + "] " + safeMsg;
        try {
            console.log(LOG_TAG + " [" + category + "] " + safeMsg);
        } catch (_) {}
        rotatePartIfNeeded();
        lines.push(line);
        partChars += line.length + 2;
        dirty = true;
    }

    function flush(force) {
        if (!dirty && !force) return;
        const nowMs = Date.now();
        if (!force && nowMs - lastFlushMs < FLUSH_INTERVAL_MS) return;
        lastFlushMs = nowMs;
        if (!lines.length) {
            dirty = false;
            return;
        }
        const fullPath = resolveSavedFilePath(currentFilename());
        if (fullPath && writeLocalText(fullPath, lines.join("\r\n") + "\r\n")) {
            dirty = false;
        }
    }

    return {
        info: (msg) => write("INFO", msg),
        warn: (msg) => write("WARN", msg),
        perf: (msg) => write("PERF", msg),
        event: (tag, msg) => write(tag, msg),
        tickFlush: () => flush(false),
        flushNow: () => flush(true),
        getStats: () => ({ partIndex, bufferedLines: lines.length })
    };
}

module.exports = {
    createLogger,
    LOG_TAG
};
