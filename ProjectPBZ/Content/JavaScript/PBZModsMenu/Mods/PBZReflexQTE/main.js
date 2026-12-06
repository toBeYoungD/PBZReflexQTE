"use strict";

/**
 * PBZReflexQTE (瞬影反应辅助) - Entry Point & Runtime Orchestrator
 * Clean-room standalone mod built for Phantom Blade Zero + PBZModsMenu.
 */

Object.defineProperty(exports, "__esModule", { value: true });

const {
    getWorld,
    getPlayerController,
    getPlayerCharacter,
    getGameTimeSeconds,
    isValidUObject,
    safeName
} = require("./lib/ue_utils");
const { createLogger } = require("./lib/logger");
const { createConfigManager, serializeIni } = require("./lib/config");
const { createMenuIntegration, MOD_VERSION } = require("./lib/menu");
const { createSlomoController } = require("./lib/slomo");
const { createEnemyScanner } = require("./lib/scanner");
const { createEarlyExitMonitor } = require("./lib/qte_exit");
const { createEdgeFxController } = require("./lib/edge_fx");
const { createDefenseManager } = require("./lib/defense");
const { createSwitchInvulnManager } = require("./lib/switch_invuln");

const ACTIVE_TICK_MS = 16;
const IDLE_TICK_MS = 32;
const PERF_WINDOW_MS = 60000;

function createRuntime() {
    const logger = createLogger();
    const configMgr = createConfigManager(logger);
    const menu = createMenuIntegration(configMgr, logger);
    const slomo = createSlomoController(logger);
    const scanner = createEnemyScanner(logger);
    const earlyExit = createEarlyExitMonitor(logger);
    const edgeFx = createEdgeFxController(logger);
    const defense = createDefenseManager(logger);
    const switchInvuln = createSwitchInvulnManager(logger);

    let running = false;
    let timerId = null;
    let lastWorld = null;
    let lastWorldName = "";
    let lastGameTime = -1;

    // 60s lightweight profiler counters
    let perfWindowStart = Date.now();
    let perfTicks = 0;
    let perfSumMs = 0;
    let perfMaxMs = 0;
    let perfSlowTriggers = 0;
    let perfEarlyExits = 0;

    function resetRuntimeStateOnWorldShift(world, reason) {
        if (slomo.isActive()) {
            slomo.release(lastWorld, reason);
            scanner.notifySlowMoEnded(Date.now());
        }
        slomo.resetWorld();
        scanner.clearState();
        earlyExit.reset();
        edgeFx.hide();
        if (lastWorld && lastWorld !== world) {
            edgeFx.destroyOverlay();
        }
        defense.restoreAll(getPlayerCharacter(world));
        lastWorld = world || null;
        lastWorldName = world ? safeName(world) : "";
        lastGameTime = world ? getGameTimeSeconds(world) : -1;
        logger.event("WORLD", "Reset runtime state (" + reason + ") world=" + (lastWorldName || "none"));
    }

    function maybeFlushPerf(nowMs) {
        if (nowMs - perfWindowStart < PERF_WINDOW_MS) return;
        const avg = perfTicks > 0 ? (perfSumMs / perfTicks).toFixed(3) : "0.000";
        logger.perf(
            "60s summary: ticks=" + perfTicks
            + " avgTick=" + avg + "ms"
            + " maxTick=" + perfMaxMs.toFixed(2) + "ms"
            + " triggers=" + perfSlowTriggers
            + " earlyExits=" + perfEarlyExits
        );
        perfWindowStart = nowMs;
        perfTicks = 0;
        perfSumMs = 0;
        perfMaxMs = 0;
        perfSlowTriggers = 0;
        perfEarlyExits = 0;
    }

    function step() {
        const t0 = Date.now();
        try {
            menu.tryRegister();
            configMgr.pollIfDue();

            const cfg = configMgr.get();
            const world = getWorld();
            const worldName = world ? safeName(world) : "";
            const gameTime = world ? getGameTimeSeconds(world) : 0;

            if (!isValidUObject(world)) {
                if (lastWorld !== null) {
                    resetRuntimeStateOnWorldShift(null, "world-lost");
                }
                return;
            }

            if (world !== lastWorld || worldName !== lastWorldName) {
                resetRuntimeStateOnWorldShift(world, "world-changed");
                return;
            } else if (lastGameTime >= 0 && gameTime + 0.25 < lastGameTime) {
                // Same-map save reload or rewind detected
                resetRuntimeStateOnWorldShift(world, "clock-rollback");
                return;
            }
            lastGameTime = gameTime;

            const pc = getPlayerController(world);
            const player = getPlayerCharacter(world);

            if (slomo.isActive()) {
                const exitReason = earlyExit.checkReleaseTrigger(pc, player, cfg);
                if (exitReason) {
                    perfEarlyExits += 1;
                    slomo.release(world, exitReason);
                    edgeFx.hide();
                    scanner.notifySlowMoEnded(t0);
                } else {
                    const stillActive = slomo.maintain(world, t0);
                    if (stillActive) {
                        const rem = slomo.getRemainingMs(t0);
                        const intensity = rem < 180 ? Math.max(0.2, rem / 180) : 1.0;
                        edgeFx.show(pc, slomo.getColor(), cfg.EdgeGlow, intensity);
                    } else {
                        edgeFx.hide();
                        scanner.notifySlowMoEnded(t0);
                    }
                }
            } else {
                const trig = scanner.scanForTrigger(world, player, cfg, t0);
                if (trig) {
                    perfSlowTriggers += 1;
                    earlyExit.captureBaseline(pc, player, cfg.ReleasePolicy);
                    slomo.start(world, trig.rate, trig.durationMs, trig.color, t0);
                    edgeFx.show(pc, trig.color, cfg.EdgeGlow, 1.0);
                } else {
                    edgeFx.hide();
                }
            }

            defense.tick(player, cfg, slomo.isActive(), t0);
            switchInvuln.tick(player, cfg.SwitchCounterInvuln, t0);
            logger.tickFlush();
            maybeFlushPerf(t0);
        } catch (err) {
            logger.warn("Step exception: " + String(err && err.message || err));
        } finally {
            const elapsed = Date.now() - t0;
            perfTicks += 1;
            perfSumMs += elapsed;
            if (elapsed > perfMaxMs) perfMaxMs = elapsed;
        }
    }

    function scheduleNext() {
        if (!running) return;
        const delay = slomo.isActive() ? ACTIVE_TICK_MS : IDLE_TICK_MS;
        timerId = setTimeout(() => {
            if (!running) return;
            step();
            scheduleNext();
        }, delay);
    }

    function start() {
        if (running) return;
        running = true;
        configMgr.loadFromDisk(true);
        menu.tryRegister();
        logger.info("Started PBZReflexQTE " + MOD_VERSION + " | " + configMgr.summaryString());
        if (typeof setTimeout === "function") {
            scheduleNext();
        }
    }

    function stop() {
        if (!running) return;
        running = false;
        if (timerId !== null && typeof clearTimeout === "function") {
            clearTimeout(timerId);
            timerId = null;
        }
        const world = getWorld();
        const player = getPlayerCharacter(world);
        if (slomo.isActive()) slomo.release(world, "stop");
        edgeFx.destroyOverlay();
        defense.restoreAll(player);
        switchInvuln.restoreAll();
        earlyExit.reset();
        scanner.clearState();
        menu.dispose();
        logger.info("Stopped PBZReflexQTE cleanly");
        logger.flushNow();
    }

    return {
        start,
        stop,
        step,
        serializeCurrentConfig: () => serializeIni(configMgr.get()),
        isRunning: () => running,
        getModules: () => ({
            logger,
            configMgr,
            menu,
            slomo,
            scanner,
            earlyExit,
            edgeFx,
            defense,
            switchInvuln
        })
    };
}

let activeRuntime = null;

function stop() {
    if (activeRuntime) {
        activeRuntime.stop();
        activeRuntime = null;
    }
}

function canBootInHost() {
    if (globalThis.__PBZReflexTestAutoBoot === false) return false;
    try {
        if (globalThis.__PBZReflexTestUE) return true;
        require("ue");
        return true;
    } catch (_) {
        return false;
    }
}

if (canBootInHost()) {
    activeRuntime = createRuntime();
    activeRuntime.start();
}

exports.ready = true;
exports.stop = stop;
exports.createRuntime = createRuntime;
