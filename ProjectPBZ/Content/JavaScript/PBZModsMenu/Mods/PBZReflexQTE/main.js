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
    isGamePaused,
    isValidUObject,
    safeName,
    safePathName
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
const IDLE_TICK_MS = 16;
const PERF_WINDOW_MS = 60000;
const IDENTITY_RECHECK_MS = 1000;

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
    let lastPlayer = null;
    let lastPlayerPath = "";
    let lastIdentityCheckMs = 0;
    let lastGameTime = -1;

    let perfWindowStart = Date.now();
    let perfTicks = 0;
    let perfSumMs = 0;
    let perfMaxMs = 0;
    let perfMaxCause = "none";
    let perfScanMs = 0;
    let perfDefMs = 0;
    let perfSwtMs = 0;
    let perfSlowTriggers = 0;
    let perfEarlyExits = 0;

    function resetRuntimeStateOnWorldShift(world, reason) {
        if (slomo.isActive() && isValidUObject(lastWorld)) {
            slomo.release(lastWorld, reason);
            scanner.notifySlowMoEnded(Date.now());
        }
        slomo.resetWorld();
        if (isValidUObject(world)) {
            slomo.clearLeftoverSlow(world);
        }
        scanner.clearState();
        earlyExit.reset();
        edgeFx.cancel(true);
        edgeFx.destroyOverlay();
        defense.resetForWorldChange();
        switchInvuln.resetForWorldChange();
        lastWorld = world || null;
        lastWorldName = world ? (safePathName(world) || safeName(world)) : "";
        lastPlayer = null;
        lastPlayerPath = "";
        lastIdentityCheckMs = Date.now();
        lastGameTime = world ? getGameTimeSeconds(world) : -1;
        logger.event("WORLD", "Reset runtime state (" + reason + ") world=" + (lastWorldName || "none"));
    }

    function maybeFlushPerf(nowMs) {
        if (nowMs - perfWindowStart < PERF_WINDOW_MS) return;
        const avg = perfTicks > 0 ? (perfSumMs / perfTicks).toFixed(3) : "0.000";
        const hostiles = typeof scanner.getHostileCount === "function" ? scanner.getHostileCount() : 0;
        logger.perf(
            "60s summary: ticks=" + perfTicks
            + " avgTick=" + avg + "ms"
            + " maxTick=" + perfMaxMs.toFixed(2) + "ms"
            + " maxCause=" + perfMaxCause
            + " hostiles=" + hostiles
            + " scan=" + perfScanMs + "ms"
            + " def=" + perfDefMs + "ms"
            + " swt=" + perfSwtMs + "ms"
            + " triggers=" + perfSlowTriggers
            + " earlyExits=" + perfEarlyExits
        );
        perfWindowStart = nowMs;
        perfTicks = 0;
        perfSumMs = 0;
        perfMaxMs = 0;
        perfMaxCause = "none";
        perfScanMs = 0;
        perfDefMs = 0;
        perfSwtMs = 0;
        perfSlowTriggers = 0;
        perfEarlyExits = 0;
    }

    function step() {
        const t0 = Date.now();
        let stepScanMs = 0;
        let stepDefMs = 0;
        let stepSwtMs = 0;
        try {
            if (!menu.isRegistered()) {
                menu.tryRegister();
                configMgr.pollIfDue();
            }

            const cfg = configMgr.get();
            const world = getWorld();

            if (!isValidUObject(world)) {
                if (lastWorld !== null) {
                    resetRuntimeStateOnWorldShift(null, "world-lost");
                }
                return;
            }

            const identityDue = (t0 - lastIdentityCheckMs) >= IDENTITY_RECHECK_MS;
            if (world !== lastWorld) {
                resetRuntimeStateOnWorldShift(world, "world-changed");
                return;
            } else if (identityDue) {
                const worldName = safePathName(world) || safeName(world);
                if (worldName !== lastWorldName) {
                    resetRuntimeStateOnWorldShift(world, "world-changed");
                    return;
                }
            }

            const gameTime = getGameTimeSeconds(world);
            if (lastGameTime >= 0 && gameTime + 0.25 < lastGameTime) {
                resetRuntimeStateOnWorldShift(world, "clock-rollback");
                return;
            }
            lastGameTime = gameTime;

            const pc = getPlayerController(world);
            const player = getPlayerCharacter(world);
            const validPlayer = isValidUObject(player);
            const playerPath = validPlayer && (player !== lastPlayer || !lastPlayerPath || identityDue)
                ? (safePathName(player) || safeName(player))
                : lastPlayerPath;
            if (validPlayer && playerPath && lastPlayerPath && playerPath !== lastPlayerPath) {
                scanner.clearState();
                earlyExit.reset();
                edgeFx.cancel(true, t0);
                edgeFx.destroyOverlay();
                defense.resetForWorldChange();
                switchInvuln.resetForWorldChange();
                logger.event("PLAYER", "Player actor rebuilt; refreshed defense & overlays");
                defense.tick(player, cfg, slomo.isActive(), t0, world);
            }
            lastPlayer = validPlayer ? player : null;
            if (validPlayer && playerPath) lastPlayerPath = playerPath;
            if (identityDue) lastIdentityCheckMs = t0;

            if (isGamePaused(world)) {
                if (slomo.isActive()) {
                    slomo.release(world, "paused");
                    scanner.notifySlowMoEnded(t0);
                }
                edgeFx.cancel(true, t0);
                return;
            }

            if (!cfg.EdgeGlow && edgeFx.isVisible()) {
                edgeFx.cancel(true, t0);
            }

            if (slomo.isActive()) {
                const exitReason = earlyExit.checkReleaseTrigger(
                    pc,
                    player,
                    cfg,
                    slomo.getColor(),
                    (abName) => switchInvuln.patchActiveSwitchAbility(player, abName, cfg.SwitchCounterInvuln)
                );
                if (exitReason) {
                    perfEarlyExits += 1;
                    edgeFx.resolve(world, slomo.getColor(), cfg.EdgeGlow, t0);
                    slomo.release(world, exitReason);
                    scanner.notifySlowMoEnded(t0);
                } else {
                    const stillActive = slomo.maintain(world, t0);
                    if (!stillActive) {
                        edgeFx.cancel(false, t0);
                        scanner.notifySlowMoEnded(t0);
                    } else {
                        const ts0 = Date.now();
                        const nextTrig = scanner.scanForTrigger(world, player, cfg, t0, true);
                        stepScanMs += Date.now() - ts0;
                        if (nextTrig) {
                            perfSlowTriggers += 1;
                            earlyExit.captureBaseline(pc, player, cfg.ReleasePolicy, nextTrig.color);
                            slomo.start(world, nextTrig.rate, nextTrig.durationMs, nextTrig.color, t0);
                            edgeFx.start(world, nextTrig.color, cfg.EdgeGlow, t0);
                        }
                    }
                }
            } else {
                slomo.maintainGuard(world, t0);
                const ts0 = Date.now();
                const trig = scanner.scanForTrigger(world, player, cfg, t0, false);
                stepScanMs += Date.now() - ts0;
                if (trig) {
                    perfSlowTriggers += 1;
                    earlyExit.captureBaseline(pc, player, cfg.ReleasePolicy, trig.color);
                    slomo.start(world, trig.rate, trig.durationMs, trig.color, t0);
                    edgeFx.start(world, trig.color, cfg.EdgeGlow, t0);
                }
            }

            edgeFx.tick(t0);
            const td0 = Date.now();
            defense.tick(player, cfg, slomo.isActive(), t0, world);
            stepDefMs = Date.now() - td0;
            const tw0 = Date.now();
            switchInvuln.tick(player, cfg.SwitchCounterInvuln, t0);
            stepSwtMs = Date.now() - tw0;
            logger.tickFlush();
            maybeFlushPerf(t0);
        } catch (err) {
            logger.warn("Step exception: " + String(err && err.message || err));
        } finally {
            const elapsed = Date.now() - t0;
            perfTicks += 1;
            perfSumMs += elapsed;
            perfScanMs += stepScanMs;
            perfDefMs += stepDefMs;
            perfSwtMs += stepSwtMs;
            if (elapsed > perfMaxMs) {
                perfMaxMs = elapsed;
                if (stepScanMs >= stepDefMs && stepScanMs >= stepSwtMs && stepScanMs > 0) perfMaxCause = "scan";
                else if (stepDefMs >= stepSwtMs && stepDefMs > 0) perfMaxCause = "def";
                else if (stepSwtMs > 0) perfMaxCause = "swt";
                else perfMaxCause = "other";
            }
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
        const world = getWorld();
        if (isValidUObject(world)) {
            slomo.clearLeftoverSlow(world);
        }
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
        edgeFx.cancel(true);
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
