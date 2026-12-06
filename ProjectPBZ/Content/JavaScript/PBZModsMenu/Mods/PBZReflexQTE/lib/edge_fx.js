"use strict";

/**
 * Lightweight 3-layer screen-edge color vignette cue for PBZReflexQTE.
 * Renders subtle peripheral borders along the 4 screen edges during slow-motion
 * with zero popup text or button icons.
 */

const { safeUEType, safeStaticClass, isValidUObject } = require("./ue_utils");

const COLOR_PALETTE = {
    red: { R: 1.0, G: 0.16, B: 0.14 },
    blue: { R: 0.18, G: 0.62, B: 1.0 },
    dark: { R: 0.72, G: 0.25, B: 1.0 }
};

// Three progressive layers: inner sharp glow, mid bloom, outer soft feather
const LAYER_SPECS = [
    { thicknessPx: 5, baseAlpha: 0.55 },
    { thicknessPx: 14, baseAlpha: 0.28 },
    { thicknessPx: 28, baseAlpha: 0.12 }
];

const EDGE_DEFS = [
    { name: "Top", anchors: { Minimum: { X: 0, Y: 0 }, Maximum: { X: 1, Y: 0 } }, dir: "top" },
    { name: "Bottom", anchors: { Minimum: { X: 0, Y: 1 }, Maximum: { X: 1, Y: 1 } }, dir: "bottom" },
    { name: "Left", anchors: { Minimum: { X: 0, Y: 0 }, Maximum: { X: 0, Y: 1 } }, dir: "left" },
    { name: "Right", anchors: { Minimum: { X: 1, Y: 0 }, Maximum: { X: 1, Y: 1 } }, dir: "right" }
];

function buildEdgeOffsets(dir, thickness) {
    if (dir === "top") return { Left: 0, Top: 0, Right: 0, Bottom: thickness };
    if (dir === "bottom") return { Left: 0, Top: -thickness, Right: 0, Bottom: thickness };
    if (dir === "left") return { Left: 0, Top: 0, Right: thickness, Bottom: 0 };
    return { Left: -thickness, Top: 0, Right: thickness, Bottom: 0 };
}

function createEdgeFxController(logger) {
    let hostWidget = null;
    let hostPc = null;
    let strips = [];
    let visible = false;
    let currentColor = "";

    function ensureOverlay(pc) {
        if (!isValidUObject(pc)) return false;
        if (hostPc === pc && isValidUObject(hostWidget) && strips.length > 0) return true;
        destroyOverlay();

        const UserWidgetT = safeUEType("UserWidget");
        const CanvasT = safeUEType("CanvasPanel");
        const BorderT = safeUEType("Border");
        const NewObj = safeUEType("NewObject");
        const WBL = safeUEType("WidgetBlueprintLibrary");
        if (!UserWidgetT || !CanvasT || !BorderT) return false;

        try {
            let widget = null;
            const userWidgetCls = safeStaticClass("UserWidget");
            if (WBL && typeof WBL.Create === "function") {
                widget = WBL.Create(pc, userWidgetCls, pc);
            } else if (typeof NewObj === "function") {
                widget = NewObj(userWidgetCls, pc);
            }
            if (!isValidUObject(widget)) return false;

            const canvas = typeof NewObj === "function" ? NewObj(safeStaticClass("CanvasPanel"), widget) : null;
            if (!canvas || typeof canvas.AddChildToCanvas !== "function") return false;

            if (widget.WidgetTree && "RootWidget" in widget.WidgetTree) {
                widget.WidgetTree.RootWidget = canvas;
            } else if (typeof widget.SetRootWidget === "function") {
                widget.SetRootWidget(canvas);
            }

            const createdStrips = [];
            const borderCls = safeStaticClass("Border");

            for (let lIdx = 0; lIdx < LAYER_SPECS.length; lIdx++) {
                const spec = LAYER_SPECS[lIdx];
                for (let eIdx = 0; eIdx < EDGE_DEFS.length; eIdx++) {
                    const edge = EDGE_DEFS[eIdx];
                    const border = typeof NewObj === "function" ? NewObj(borderCls, widget) : null;
                    if (!border) continue;
                    const slot = canvas.AddChildToCanvas(border);
                    if (slot) {
                        if (typeof slot.SetAnchors === "function") slot.SetAnchors(edge.anchors);
                        if (typeof slot.SetOffsets === "function") slot.SetOffsets(buildEdgeOffsets(edge.dir, spec.thicknessPx));
                        if (typeof slot.SetZOrder === "function") slot.SetZOrder(10 - lIdx);
                    }
                    createdStrips.push({ border, baseAlpha: spec.baseAlpha });
                }
            }

            if (!createdStrips.length) return false;
            if (typeof widget.SetVisibility === "function") widget.SetVisibility(3); // Collapsed / Hidden initially
            if (typeof widget.AddToViewport === "function") widget.AddToViewport(999);

            hostWidget = widget;
            hostPc = pc;
            strips = createdStrips;
            visible = false;
            return true;
        } catch (err) {
            if (logger) logger.warn("Edge FX widget creation skipped: " + String(err && err.message || err));
            destroyOverlay();
            return false;
        }
    }

    function applyColorState(rgb, intensity) {
        for (const item of strips) {
            try {
                const color = {
                    R: rgb.R,
                    G: rgb.G,
                    B: rgb.B,
                    A: Math.max(0, Math.min(1, item.baseAlpha * intensity))
                };
                if (typeof item.border.SetBrushColor === "function") {
                    item.border.SetBrushColor(color);
                } else if ("BrushColor" in item.border) {
                    item.border.BrushColor = color;
                }
            } catch (_) {}
        }
    }

    function show(pc, colorKey, enabled, intensity) {
        if (!enabled) {
            hide();
            return false;
        }
        const rgb = COLOR_PALETTE[colorKey];
        if (!rgb) return false;
        currentColor = colorKey;
        if (!ensureOverlay(pc)) return false;

        try {
            if (typeof hostWidget.SetVisibility === "function") {
                hostWidget.SetVisibility(2); // SelfHitTestInvisible
            }
            applyColorState(rgb, intensity === undefined ? 1.0 : intensity);
            visible = true;
            return true;
        } catch (_) {
            return false;
        }
    }

    function hide() {
        if (visible && isValidUObject(hostWidget)) {
            try {
                if (typeof hostWidget.SetVisibility === "function") {
                    hostWidget.SetVisibility(1); // Collapsed
                }
            } catch (_) {}
        }
        visible = false;
        currentColor = "";
    }

    function destroyOverlay() {
        if (isValidUObject(hostWidget)) {
            try {
                if (typeof hostWidget.RemoveFromParent === "function") hostWidget.RemoveFromParent();
            } catch (_) {}
        }
        hostWidget = null;
        hostPc = null;
        strips = [];
        visible = false;
        currentColor = "";
    }

    return {
        COLOR_PALETTE,
        show,
        hide,
        destroyOverlay,
        isVisible: () => visible,
        getCurrentColor: () => currentColor,
        getLayerCount: () => LAYER_SPECS.length
    };
}

module.exports = {
    createEdgeFxController,
    COLOR_PALETTE,
    LAYER_SPECS
};
