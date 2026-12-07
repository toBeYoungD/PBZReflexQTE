"use strict";

/**
 * 3-layer peripheral edge vignette glow for PBZReflexQTE.
 * Attaches a fullscreen CanvasPanel to PBZHUDLayout -> Overlay_0 and renders
 * 12 hit-test-invisible Image strips with smooth fade-in, pulse, resolve, and
 * fade-out animations driven by tick(nowMs).
 */

const {
    safeUEType,
    safeStaticClass,
    safePathName,
    isValidUObject,
    makeLinearColor,
    makeAnchors,
    makeVector2D,
    makeSlateBrushBox
} = require("./ue_utils");

const RESOLVE_FADE_MS = 180;
const CANCEL_FADE_MS = 100;
const STALE_GLOBAL_KEY = "__PBZReflexQTEEdgeCanvas";

const COLOR_PALETTE = {
    red: { rgb: [1.0, 0.14, 0.10], alphas: [0.78, 0.38, 0.15] },
    blue: { rgb: [0.16, 0.56, 1.0], alphas: [0.78, 0.38, 0.15] },
    dark: { rgb: [0.01, 0.01, 0.02], alphas: [0.92, 0.58, 0.28] }
};

const LAYER_SPECS = [
    { thicknessPx: 12, zOrder: 993 },
    { thicknessPx: 28, zOrder: 992 },
    { thicknessPx: 52, zOrder: 991 }
];

const EDGE_LAYOUTS = [
    { name: "Top", minX: 0, minY: 0, maxX: 1, maxY: 0, alignX: 0, alignY: 0, fixedAxis: "y" },
    { name: "Bottom", minX: 0, minY: 1, maxX: 1, maxY: 1, alignX: 0, alignY: 1, fixedAxis: "y" },
    { name: "Left", minX: 0, minY: 0, maxX: 0, maxY: 1, alignX: 0, alignY: 0, fixedAxis: "x" },
    { name: "Right", minX: 1, minY: 0, maxX: 1, maxY: 1, alignX: 1, alignY: 0, fixedAxis: "x" }
];

function resolveVisibilityEnum() {
    const Vis = safeUEType("ESlateVisibility");
    return {
        Collapsed: Vis && Vis.Collapsed !== undefined ? Vis.Collapsed : 1,
        HitTestInvisible: Vis && Vis.HitTestInvisible !== undefined ? Vis.HitTestInvisible : 3
    };
}

function resolveAlignmentEnums() {
    const HAlign = safeUEType("EHorizontalAlignment");
    const VAlign = safeUEType("EVerticalAlignment");
    return {
        HFill: HAlign && HAlign.HAlign_Fill !== undefined ? HAlign.HAlign_Fill : 0,
        VFill: VAlign && VAlign.VAlign_Fill !== undefined ? VAlign.VAlign_Fill : 0
    };
}

function clamp01(val) {
    return val < 0 ? 0 : (val > 1 ? 1 : val);
}

function findOverlayInHud(hud) {
    const tree = hud && hud.WidgetTree;
    if (!tree) return null;
    const WidgetT = safeUEType("Widget");
    if (WidgetT && typeof WidgetT.Find === "function") {
        try {
            const found = WidgetT.Find("Overlay_0", tree);
            if (isValidUObject(found)) return found;
        } catch (_) {}
    }
    if (tree.RootWidget && isValidUObject(tree.RootWidget) && typeof tree.RootWidget.AddChildToOverlay === "function") {
        return tree.RootWidget;
    }
    return null;
}

function createEdgeFxController(logger) {
    let hostHud = null;
    let hostCanvas = null;
    let layers = [];
    let mode = "idle";
    let currentColor = "";
    let animStartMs = 0;
    let animDurMs = 0;
    let lastOpacity = 0;
    let loggedProbe = false;

    function clearStaleGlobalCanvas() {
        const stale = globalThis[STALE_GLOBAL_KEY];
        if (!stale || stale === hostCanvas) return;
        try {
            if (isValidUObject(stale) && typeof stale.RemoveFromParent === "function") stale.RemoveFromParent();
        } catch (_) {}
        globalThis[STALE_GLOBAL_KEY] = undefined;
    }

    function destroyOverlay() {
        if (isValidUObject(hostCanvas)) {
            try {
                if (typeof hostCanvas.RemoveFromParent === "function") hostCanvas.RemoveFromParent();
            } catch (_) {}
        }
        if (globalThis[STALE_GLOBAL_KEY] === hostCanvas) {
            globalThis[STALE_GLOBAL_KEY] = undefined;
        }
        hostHud = null;
        hostCanvas = null;
        layers = [];
        mode = "idle";
        currentColor = "";
        lastOpacity = 0;
    }

    function isAttachedCanvasHealthy(hud) {
        if (!isValidUObject(hostHud) || !isValidUObject(hostCanvas) || !layers.length) return false;
        if (safePathName(hostHud) !== safePathName(hud)) return false;
        try {
            if (typeof hostCanvas.GetParent === "function") {
                return isValidUObject(hostCanvas.GetParent());
            }
            return true;
        } catch (_) {
            return false;
        }
    }

    function ensureOverlay(world) {
        if (!isValidUObject(world)) return false;
        const HUDLayout = safeUEType("PBZHUDLayout");
        if (!HUDLayout || typeof HUDLayout.GetHUDLayout !== "function") return false;

        let hud = null;
        try {
            hud = HUDLayout.GetHUDLayout(world);
        } catch (err) {
            if (logger) logger.warn("Edge FX GetHUDLayout failed: " + String(err && err.message || err));
            return false;
        }
        if (!isValidUObject(hud)) return false;

        if (isAttachedCanvasHealthy(hud)) return true;

        destroyOverlay();
        clearStaleGlobalCanvas();

        const overlay = findOverlayInHud(hud);
        if (!isValidUObject(overlay) || typeof overlay.AddChildToOverlay !== "function") {
            return false;
        }

        const NewObj = safeUEType("NewObject");
        const canvasCls = safeStaticClass("CanvasPanel");
        const imageCls = safeStaticClass("Image");
        if (typeof NewObj !== "function" || !canvasCls || !imageCls) return false;

        try {
            const Vis = resolveVisibilityEnum();
            const Align = resolveAlignmentEnums();
            const canvas = NewObj(canvasCls, hud);
            if (!isValidUObject(canvas) || typeof canvas.AddChildToCanvas !== "function") return false;
            if (typeof canvas.SetVisibility === "function") canvas.SetVisibility(Vis.Collapsed);

            const overlaySlot = overlay.AddChildToOverlay(canvas);
            if (overlaySlot) {
                if (typeof overlaySlot.SetHorizontalAlignment === "function") {
                    overlaySlot.SetHorizontalAlignment(Align.HFill);
                }
                if (typeof overlaySlot.SetVerticalAlignment === "function") {
                    overlaySlot.SetVerticalAlignment(Align.VFill);
                }
            }

            const builtLayers = [];
            for (let lIdx = 0; lIdx < LAYER_SPECS.length; lIdx++) {
                const spec = LAYER_SPECS[lIdx];
                const bars = [];
                for (let eIdx = 0; eIdx < EDGE_LAYOUTS.length; eIdx++) {
                    const edge = EDGE_LAYOUTS[eIdx];
                    const img = NewObj(imageCls, hud);
                    if (!isValidUObject(img)) continue;
                    const brush = makeSlateBrushBox();
                    if (typeof img.SetBrush === "function") img.SetBrush(brush);
                    if (typeof img.SetVisibility === "function") img.SetVisibility(Vis.HitTestInvisible);

                    const slot = canvas.AddChildToCanvas(img);
                    if (slot) {
                        if (typeof slot.SetAnchors === "function") {
                            slot.SetAnchors(makeAnchors(edge.minX, edge.minY, edge.maxX, edge.maxY));
                        }
                        if (typeof slot.SetAlignment === "function") {
                            slot.SetAlignment(makeVector2D(edge.alignX, edge.alignY));
                        }
                        if (typeof slot.SetAutoSize === "function") {
                            slot.SetAutoSize(false);
                        }
                        const sizeX = edge.fixedAxis === "x" ? spec.thicknessPx : 0;
                        const sizeY = edge.fixedAxis === "y" ? spec.thicknessPx : 0;
                        if (typeof slot.SetSize === "function") {
                            slot.SetSize(makeVector2D(sizeX, sizeY));
                        }
                        if (typeof slot.SetPosition === "function") {
                            slot.SetPosition(makeVector2D(0, 0));
                        }
                        if (typeof slot.SetZOrder === "function") {
                            slot.SetZOrder(spec.zOrder);
                        }
                    }
                    try {
                        if (typeof img.SetRenderTransformPivot === "function") {
                            img.SetRenderTransformPivot(makeVector2D(0.5, 0.5));
                        }
                    } catch (_) {}
                    bars.push(img);
                }
                if (bars.length) builtLayers.push({ layerIdx: lIdx, bars });
            }

            if (!builtLayers.length) {
                if (typeof canvas.RemoveFromParent === "function") canvas.RemoveFromParent();
                return false;
            }

            hostHud = hud;
            hostCanvas = canvas;
            layers = builtLayers;
            globalThis[STALE_GLOBAL_KEY] = canvas;

            if (!loggedProbe && logger) {
                loggedProbe = true;
                const stripCount = builtLayers.reduce((acc, item) => acc + item.bars.length, 0);
                logger.event("PROBE", "EdgeFx attached=true host=PBZHUDLayout/Overlay_0 strips=" + stripCount);
            }
            return true;
        } catch (err) {
            if (logger) logger.warn("Edge FX build error: " + String(err && err.message || err));
            destroyOverlay();
            return false;
        }
    }

    function applyPalette(colorKey, alphaScale) {
        const spec = COLOR_PALETTE[colorKey] || COLOR_PALETTE.red;
        const scale = alphaScale === undefined ? 1.0 : alphaScale;
        let appliedAny = false;
        for (let i = 0; i < layers.length; i++) {
            const alpha = clamp01((spec.alphas[i] || 0.2) * scale);
            const lc = makeLinearColor(spec.rgb[0], spec.rgb[1], spec.rgb[2], alpha);
            for (const bar of layers[i].bars) {
                try {
                    if (typeof bar.SetColorAndOpacity === "function") {
                        bar.SetColorAndOpacity(lc);
                        appliedAny = true;
                    }
                } catch (_) {}
            }
        }
        return appliedAny;
    }

    function setCanvasOpacity(opacity) {
        lastOpacity = clamp01(opacity);
        if (isValidUObject(hostCanvas) && typeof hostCanvas.SetRenderOpacity === "function") {
            try { hostCanvas.SetRenderOpacity(lastOpacity); } catch (_) {}
        }
    }

    function collapseCanvas() {
        mode = "idle";
        currentColor = "";
        lastOpacity = 0;
        if (isValidUObject(hostCanvas)) {
            try {
                const Vis = resolveVisibilityEnum();
                if (typeof hostCanvas.SetRenderOpacity === "function") hostCanvas.SetRenderOpacity(0);
                if (typeof hostCanvas.SetVisibility === "function") hostCanvas.SetVisibility(Vis.Collapsed);
            } catch (_) {}
        }
    }

    function start(world, colorKey, enabled, nowMs) {
        if (!enabled) {
            cancel(true, nowMs);
            return false;
        }
        if (!COLOR_PALETTE[colorKey]) return false;
        if (!ensureOverlay(world)) return false;

        try {
            const Vis = resolveVisibilityEnum();
            mode = "active";
            currentColor = colorKey;
            animStartMs = nowMs !== undefined ? nowMs : Date.now();
            animDurMs = 0;
            setCanvasOpacity(0);
            if (typeof hostCanvas.SetVisibility === "function") {
                hostCanvas.SetVisibility(Vis.HitTestInvisible);
            }
            return applyPalette(colorKey, 1.0);
        } catch (err) {
            if (logger) logger.warn("Edge FX start error: " + String(err && err.message || err));
            return false;
        }
    }

    function resolve(world, colorKey, enabled, nowMs) {
        if (!enabled) {
            cancel(true, nowMs);
            return false;
        }
        if (!COLOR_PALETTE[colorKey]) return false;
        if (!layers.length && !ensureOverlay(world)) return false;

        try {
            const Vis = resolveVisibilityEnum();
            mode = "resolve";
            currentColor = colorKey;
            animStartMs = nowMs !== undefined ? nowMs : Date.now();
            animDurMs = RESOLVE_FADE_MS;
            if (typeof hostCanvas.SetVisibility === "function") {
                hostCanvas.SetVisibility(Vis.HitTestInvisible);
            }
            setCanvasOpacity(1.0);
            return applyPalette(colorKey, 1.15);
        } catch (err) {
            if (logger) logger.warn("Edge FX resolve error: " + String(err && err.message || err));
            return false;
        }
    }

    function cancel(immediate, nowMs) {
        if (mode === "idle" && !immediate) return;
        if (immediate || !isValidUObject(hostCanvas) || !layers.length) {
            collapseCanvas();
            return;
        }
        if (mode === "resolve") return;
        mode = "fade";
        animStartMs = nowMs !== undefined ? nowMs : Date.now();
        animDurMs = CANCEL_FADE_MS;
    }

    function tick(nowMs) {
        if (mode === "idle") return;
        if (!isValidUObject(hostCanvas) || !layers.length) {
            mode = "idle";
            currentColor = "";
            lastOpacity = 0;
            return;
        }
        const now = nowMs !== undefined ? nowMs : Date.now();
        const elapsed = Math.max(0, now - animStartMs);
        if (mode === "active") {
            const fadeIn = clamp01(elapsed / 60);
            const pulse = 0.84 + 0.16 * Math.sin(elapsed / 70);
            setCanvasOpacity(fadeIn * pulse);
            return;
        }
        if (mode === "resolve" || mode === "fade") {
            const progress = animDurMs > 0 ? clamp01(elapsed / animDurMs) : 1;
            if (progress >= 1) {
                collapseCanvas();
                return;
            }
            setCanvasOpacity(1 - progress);
        }
    }

    function show(world, _pc, colorKey, enabled, intensity) {
        const ok = start(world, colorKey, enabled, Date.now());
        if (ok && intensity !== undefined) {
            setCanvasOpacity(intensity);
        }
        return ok;
    }

    function hide() {
        cancel(true);
    }

    return {
        COLOR_PALETTE,
        LAYER_SPECS,
        start,
        resolve,
        cancel,
        tick,
        show,
        hide,
        destroyOverlay,
        isVisible: () => mode !== "idle",
        getMode: () => mode,
        getCurrentColor: () => currentColor,
        getLastOpacity: () => lastOpacity,
        getLayerCount: () => LAYER_SPECS.length
    };
}

module.exports = {
    createEdgeFxController,
    COLOR_PALETTE,
    LAYER_SPECS,
    RESOLVE_FADE_MS,
    CANCEL_FADE_MS
};
