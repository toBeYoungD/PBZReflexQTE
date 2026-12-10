"use strict";

/**
 * Comprehensive Feature-Parity Gating Test Suite for PBZReflexQTE.
 * Enforces strict UE5 Puerts runtime contracts (PBZHUDLayout/Overlay_0, CanvasPanel,
 * Image+SlateBrush, value-copy TArray Set(), SlomoWorldSubsystem.RuntimeSlomoData,
 * SGameAIFunctionLibrary, WaitGameplayEventToActor, DeflectComponent, IsGamePaused)
 * and verifies 1-to-1 behavioral parity across all 12 functional domains.
 */

const assert = require("assert");
const path = require("path");

const MOD_ROOT = path.resolve(__dirname, "..", "ProjectPBZ", "Content", "JavaScript", "PBZModsMenu", "Mods", "PBZReflexQTE");

globalThis.__PBZReflexTestAutoBoot = false;

class MockValueTArray {
    constructor(items = []) {
        this._items = items;
        this._freed = false;
    }
    _assertLive() {
        if (this._freed) throw new Error("USE_AFTER_FREE");
    }
    Num() {
        this._assertLive();
        return this._items.length;
    }
    Get(i) {
        this._assertLive();
        // Value-copy semantics matching UE5 Puerts TArray<FLGAActionEvent>
        const item = this._items[i];
        return item && typeof item === "object" ? Object.assign({}, item) : item;
    }
    Set(i, val) {
        this._assertLive();
        this._items[i] = val;
    }
    _raw(i) {
        return this._items[i];
    }
}

function createMockEnv() {
    const files = Object.create(null);
    const logs = [];
    const worldSlomos = new Map();
    let globalDilation = 1.0;
    let gamePaused = false;
    let keepSubKeySticky = false;
    let forcePerfectDeflectCvar = 0;

    function createNameObj(name, clsName) {
        return {
            Name: name,
            Class: { GetName: () => clsName },
            GetName: () => name,
            GetClass: () => ({ GetName: () => clsName })
        };
    }

    const slomoDataView = {
        _keys: () => Array.from(worldSlomos.keys()),
        GetMaxIndex: () => slomoDataView._keys().length,
        IsValidIndex: (i) => i >= 0 && i < slomoDataView._keys().length,
        GetKey: (i) => slomoDataView._keys()[i]
    };

    function recomputeDilationFromSub() {
        let minRate = 1.0;
        for (const v of worldSlomos.values()) {
            if (v < minRate) minRate = v;
        }
        globalDilation = minRate;
    }

    const SlomoSubsystem = {
        GetName: () => "SlomoWorldSubsystem_0",
        GetClass: () => ({ GetName: () => "SlomoWorldSubsystem" }),
        RuntimeSlomoData: { SlomoData: slomoDataView },
        ApplySlomo: (token, rate) => {
            if (rate >= 1.0) {
                if (!keepSubKeySticky) {
                    worldSlomos.delete(token);
                } else {
                    worldSlomos.set(token, 1.0);
                }
            } else {
                worldSlomos.set(token, rate);
            }
            recomputeDilationFromSub();
        }
    };

    const downKeys = new Set();
    const playerTags = new Set();
    const looseTags = new Set();
    const appliedGEs = new Set();
    const triggeredExternal = [];
    const actorsInWorld = [];
    const waitEventListeners = [];
    let nearestDodgeFrame = { handle: -1, frame: null };
    let currentTimeSec = 10.0;

    class MockVector2D {
        constructor(x = 0, y = 0) { this.X = x; this.Y = y; this.__isStruct = true; }
    }
    class MockAnchors {
        constructor(min = new MockVector2D(0, 0), max = new MockVector2D(0, 0)) {
            if (!(min instanceof MockVector2D) || !(max instanceof MockVector2D)) {
                throw new TypeError("Anchors requires UE.Vector2D structs");
            }
            this.Minimum = min;
            this.Maximum = max;
            this.__isStruct = true;
        }
    }
    class MockMargin {
        constructor(l = 0, t = 0, r = 0, b = 0) {
            this.Left = l; this.Top = t; this.Right = r; this.Bottom = b; this.__isStruct = true;
        }
    }
    class MockLinearColor {
        constructor(r = 0, g = 0, b = 0, a = 1) {
            this.R = r; this.G = g; this.B = b; this.A = a; this.__isStruct = true;
        }
    }
    class MockSlateBrush {
        constructor() { this.DrawAs = 0; this.__isStruct = true; }
    }
    class MockGameplayTag {
        constructor() { this.TagName = ""; this.__isStruct = true; }
    }
    class MockKey {
        constructor() { this.KeyName = ""; this.__isStruct = true; }
    }

    class MockImage {
        constructor() {
            this.Brush = null;
            this.ColorAndOpacity = null;
            this.Visibility = 0;
            this.Pivot = null;
        }
        GetName() { return "EdgeImage"; }
        GetClass() { return { GetName: () => "Image" }; }
        SetBrush(b) {
            if (!(b instanceof MockSlateBrush)) throw new TypeError("SetBrush requires UE.SlateBrush");
            this.Brush = b;
        }
        SetVisibility(v) { this.Visibility = v; }
        SetColorAndOpacity(c) {
            if (!(c instanceof MockLinearColor)) throw new TypeError("SetColorAndOpacity requires UE.LinearColor");
            this.ColorAndOpacity = c;
        }
        SetRenderTransformPivot(v) {
            if (!(v instanceof MockVector2D)) throw new TypeError("SetRenderTransformPivot requires UE.Vector2D");
            this.Pivot = v;
        }
    }

    class MockCanvasPanel {
        constructor() {
            this.children = [];
            this.parent = null;
            this.Visibility = 0;
            this.RenderOpacity = 1.0;
        }
        GetName() { return "EdgeCanvas"; }
        GetClass() { return { GetName: () => "CanvasPanel" }; }
        GetParent() { return this.parent; }
        SetVisibility(v) { this.Visibility = v; }
        SetRenderOpacity(o) { this.RenderOpacity = o; }
        RemoveFromParent() {
            if (this.parent && Array.isArray(this.parent.children)) {
                this.parent.children = this.parent.children.filter((s) => s.child !== this);
            }
            this.parent = null;
        }
        AddChildToCanvas(child) {
            const slot = {
                child,
                anchors: null,
                alignment: null,
                autoSize: true,
                size: null,
                position: null,
                zOrder: 0,
                SetAnchors(a) {
                    if (!(a instanceof MockAnchors)) throw new TypeError("SetAnchors requires UE.Anchors");
                    this.anchors = a;
                },
                SetAlignment(v) {
                    if (!(v instanceof MockVector2D)) throw new TypeError("SetAlignment requires UE.Vector2D");
                    this.alignment = v;
                },
                SetAutoSize(flag) { this.autoSize = !!flag; },
                SetSize(v) {
                    if (!(v instanceof MockVector2D)) throw new TypeError("SetSize requires UE.Vector2D");
                    this.size = v;
                },
                SetPosition(v) {
                    if (!(v instanceof MockVector2D)) throw new TypeError("SetPosition requires UE.Vector2D");
                    this.position = v;
                },
                SetZOrder(z) { this.zOrder = z; }
            };
            this.children.push(slot);
            return slot;
        }
    }

    class MockOverlay {
        constructor() { this.children = []; }
        GetName() { return "Overlay_0"; }
        GetClass() { return { GetName: () => "Overlay" }; }
        AddChildToOverlay(child) {
            child.parent = this;
            const slot = {
                child,
                hAlign: null,
                vAlign: null,
                SetHorizontalAlignment(a) { this.hAlign = a; },
                SetVerticalAlignment(a) { this.vAlign = a; }
            };
            this.children.push(slot);
            return slot;
        }
    }

    let hudOverlay = new MockOverlay();
    let hudLayout = {
        GetName: () => "PBZHUDLayout_0",
        GetClass: () => ({ GetName: () => "PBZHUDLayout" }),
        WidgetTree: {
            RootWidget: hudOverlay,
            _widgets: { Overlay_0: hudOverlay }
        }
    };

    const playerAbilities = [];
    const playerAsc = {
        GetName: () => "PlayerASC",
        GetClass: () => ({ GetName: () => "AbilitySystemComponent" }),
        GetActivatableAbilities: () => playerAbilities,
        HasMatchingGameplayTag: (tag) => {
            if (!(tag instanceof MockGameplayTag)) throw new TypeError("HasMatchingGameplayTag requires UE.GameplayTag");
            return playerTags.has(tag.TagName) || looseTags.has(tag.TagName);
        },
        AddLooseGameplayTag: (tag) => {
            if (!(tag instanceof MockGameplayTag)) throw new TypeError("AddLooseGameplayTag requires UE.GameplayTag");
            looseTags.add(tag.TagName);
        },
        RemoveLooseGameplayTag: (tag) => {
            if (!(tag instanceof MockGameplayTag)) throw new TypeError("RemoveLooseGameplayTag requires UE.GameplayTag");
            looseTags.delete(tag.TagName);
        },
        MakeEffectContext: () => ({ __isEffectCtx: true }),
        BP_ApplyGameplayEffectToSelf: (cls, _lvl, _ctx) => {
            const k = (cls && cls._path) || "GE";
            appliedGEs.add(k);
            playerTags.add("CharacterState.EditorDebug.Deflect.AlwaysPerfect");
            return true;
        },
        RemoveActiveGameplayEffectBySourceEffect: (cls) => {
            const k = (cls && cls._path) || "GE";
            appliedGEs.delete(k);
            playerTags.delete("CharacterState.EditorDebug.Deflect.AlwaysPerfect");
            return 1;
        },
        TryActivateExternalActionAbilityInterruptLowerByTag: (tag, ia, prio) => {
            if (!(tag instanceof MockGameplayTag)) throw new TypeError("Requires UE.GameplayTag");
            triggeredExternal.push({ tag: tag.TagName, ia, prio });
            return true;
        }
    };

    const deflectComp = {
        GetName: () => "DeflectComponent_0",
        GetClass: () => ({ GetName: () => "DeflectComponent" }),
        GetNearestValidReceivedFrame: (_angle, _dist, _allow, _exclude, outRef) => {
            outRef.value = nearestDodgeFrame.frame;
            return nearestDodgeFrame.handle;
        }
    };

    const playerChar = {
        ...createNameObj("PBZCharacter_Player", "PBZ_Hun_Character_C"),
        bIsPlayerControlled: true,
        TeamId: 1,
        ActorLocation: { X: 0, Y: 0, Z: 0 },
        IA_Dodge: { Name: "IA_Dodge" },
        GetAbilitySystemComponent: () => playerAsc,
        GetComponentByClass: (cls) => {
            if (cls === "DeflectComponent") return deflectComp;
            if (cls === "AbilityInputComponent") return playerChar.AbilityInputComponent || null;
            return null;
        },
        GetDistanceTo: (other) => {
            const loc = other.ActorLocation || { X: 0, Y: 0, Z: 0 };
            return Math.sqrt(loc.X * loc.X + loc.Y * loc.Y + loc.Z * loc.Z);
        }
    };

    const pc = {
        ...createNameObj("PBZPlayerController_0", "PBZPlayerController"),
        IsInputKeyDown: (k) => {
            if (!(k instanceof MockKey)) throw new TypeError("IsInputKeyDown requires UE.Key");
            return downKeys.has(k.KeyName);
        },
        K2_GetPawn: () => playerChar
    };

    const worldObj = {
        ...createNameObj("Arena_Main", "World"),
        GetTimeSeconds: () => currentTimeSec,
        GetSubsystem: () => SlomoSubsystem
    };

    const combatConfig = {
        ...createNameObj("GlobalConfig_Combat_Default", "GlobalConfig_Combat_C"),
        "Deflect Perfect Window Frames": 10,
        "Deflect Perfect Window Frames On Break": 6,
        "Deflect Quickclick Punish Cooldown": 0.4
    };

    const perfectDashCdo = {
        ...createNameObj("Default__GE_PerfectDash_C", "GE_PerfectDash_C"),
        DurationMagnitude: {
            ScalableFloatMagnitude: { Value: 0.25 }
        }
    };

    const rawUE = {
        KismetSystemLibrary: {
            IsValid: (o) => !!o && o.__invalid !== true && o.__isStruct !== true,
            GetProjectContentDirectory: () => "C:/PBZ/ProjectPBZ/Content/",
            GetProjectSavedDirectory: () => "C:/Saved/",
            ConvertToAbsolutePath: (p) => p,
            GetConsoleVariableIntValue: (name) => name === "pbz.ForcePerfectDeflect" ? forcePerfectDeflectCvar : 0
        },
        BlueprintPathsLibrary: {
            FileExists: (p) => Object.prototype.hasOwnProperty.call(files, p)
        },
        EasyCsv: {
            LoadStringFromLocalFile: (p, ref) => {
                if (!Object.prototype.hasOwnProperty.call(files, p)) return false;
                ref.value = files[p];
                return true;
            },
            SaveStringToFileWithFullPath: (str, p) => {
                files[p] = String(str);
                return true;
            }
        },
        GameplayStatics: {
            GetPlayerController: () => pc,
            GetPlayerCharacter: () => playerChar,
            GetPlayerPawn: () => playerChar,
            GetTimeSeconds: () => currentTimeSec,
            IsGamePaused: () => gamePaused,
            GetGlobalTimeDilation: () => globalDilation,
            SetGlobalTimeDilation: (_w, d) => { globalDilation = d; },
            GetWorldSubsystem: (_w, _cls) => SlomoSubsystem,
            GetAllActorsOfClass: (_w, _cls, ref) => { ref.value = actorsInWorld.slice(); },
            GetAllObjectsOfClass: (_cls, ref) => { ref.value = [combatConfig, perfectDashCdo]; }
        },
        SubsystemBlueprintLibrary: {
            GetWorldSubsystem: () => SlomoSubsystem
        },
        SlomoWorldSubsystem: {
            StaticClass: () => "SlomoWorldSubsystem"
        },
        PBZCharacter_NPC: {
            StaticClass: () => "PBZCharacter_NPC"
        },
        PBZCharacter: {
            StaticClass: () => "PBZCharacter"
        },
        Character: {
            StaticClass: () => "Character"
        },
        Object: {
            StaticClass: () => "Object",
            Find: () => undefined,
            Load: () => undefined
        },
        Class: {
            Load: () => undefined
        },
        SGameAIFunctionLibrary: {
            GetClassDefaultObject: (cls) => (cls && typeof cls.GetDefaultObject === "function" ? cls.GetDefaultObject() : null)
        },
        PBZAbilityBlueprintLibrary: {
            AddLooseGameplayTag: (actor, tag) => {
                if (!(tag instanceof MockGameplayTag)) throw new TypeError("AddLooseGameplayTag requires UE.GameplayTag");
                if (actor === playerChar) looseTags.add(tag.TagName);
            },
            RemoveLooseGameplayTag: (actor, tag) => {
                if (!(tag instanceof MockGameplayTag)) throw new TypeError("RemoveLooseGameplayTag requires UE.GameplayTag");
                if (actor === playerChar) looseTags.delete(tag.TagName);
            }
        },
        AbilityInputComponent: {
            StaticClass: () => "AbilityInputComponent"
        },
        DeflectComponent: {
            StaticClass: () => "DeflectComponent"
        },
        AbilityAsync_WaitGameplayEvent: {
            WaitGameplayEventToActor: (actor, tag) => {
                if (!(tag instanceof MockGameplayTag)) throw new TypeError("WaitGameplayEventToActor requires UE.GameplayTag");
                const handlers = [];
                const task = {
                    actor,
                    tag: tag.TagName,
                    activated: false,
                    EventReceived: { Add: (fn) => handlers.push(fn) },
                    Activate: () => { task.activated = true; },
                    _emit: () => handlers.forEach((h) => h())
                };
                waitEventListeners.push(task);
                return task;
            }
        },
        GE_PerfectDash_C: {
            GetDefaultObject: () => perfectDashCdo
        },
        PBZHUDLayout: {
            GetHUDLayout: () => hudLayout
        },
        Widget: {
            Find: (name, tree) => (tree && tree._widgets ? tree._widgets[name] : null)
        },
        CanvasPanel: Object.assign(MockCanvasPanel, { StaticClass: () => MockCanvasPanel }),
        Image: Object.assign(MockImage, { StaticClass: () => MockImage }),
        SlateBrush: MockSlateBrush,
        ESlateBrushDrawType: {
            NoDrawType: 0,
            Image: 1,
            Border: 2,
            Box: 3,
            RoundedBox: 4
        },
        ESlateVisibility: {
            Visible: 0,
            Collapsed: 1,
            Hidden: 2,
            HitTestInvisible: 3,
            SelfHitTestInvisible: 4
        },
        EHorizontalAlignment: { HAlign_Fill: 0 },
        EVerticalAlignment: { VAlign_Fill: 0 },
        Vector2D: MockVector2D,
        Anchors: MockAnchors,
        Margin: MockMargin,
        LinearColor: MockLinearColor,
        GameplayTag: MockGameplayTag,
        Key: MockKey,
        NewObject: (cls) => new cls()
    };

    const UE = new Proxy(rawUE, {
        get(target, prop) {
            if (typeof prop === "symbol" || prop === "then") return target[prop];
            if (!Object.prototype.hasOwnProperty.call(target, prop)) {
                throw new Error("can not find type:" + String(prop));
            }
            return target[prop];
        }
    });

    globalThis.__PBZReflexTestHooks = {
        globalCombatConfigs: [combatConfig],
        perfectDashCdo
    };

    const puerts = {
        $ref: (v) => ({ value: v }),
        $unref: (r) => r.value,
        argv: {
            getByName: (name) => name === "GameInstance" ? { GetWorld: () => worldObj } : undefined
        }
    };

    const originalConsoleLog = console.log;
    console.log = (m) => logs.push(m);

    globalThis.__PBZReflexTestUE = UE;
    globalThis.__PBZReflexTestPuerts = puerts;

    return {
        MockVector2D,
        MockAnchors,
        MockMargin,
        MockLinearColor,
        MockSlateBrush,
        MockGameplayTag,
        MockKey,
        MockCanvasPanel,
        MockImage,
        MockOverlay,
        UE,
        files,
        logs,
        worldSlomos,
        downKeys,
        playerTags,
        looseTags,
        appliedGEs,
        triggeredExternal,
        actorsInWorld,
        playerAbilities,
        waitEventListeners,
        playerChar,
        pc,
        worldObj,
        combatConfig,
        perfectDashCdo,
        getHudOverlay: () => hudOverlay,
        setHudLayout: (hl) => { hudLayout = hl; },
        getGlobalDilation: () => globalDilation,
        setGlobalDilation: (v) => { globalDilation = v; },
        setGamePaused: (p) => { gamePaused = !!p; },
        setStickySubKey: (v) => { keepSubKeySticky = !!v; },
        setForcePerfectCvar: (v) => { forcePerfectDeflectCvar = v | 0; },
        setNearestDodgeFrame: (handle, frame = null) => { nearestDodgeFrame = { handle, frame }; },
        setGameTime: (v) => { currentTimeSec = v; },
        setWorld: (w) => {
            puerts.argv.getByName = (name) => name === "GameInstance" ? { GetWorld: () => w } : undefined;
        },
        restoreConsole: () => { console.log = originalConsoleLog; }
    };
}

function runSuite() {
    const env = createMockEnv();
    let passed = 0;
    const results = [];

    function test(name, fn) {
        try {
            fn();
            passed += 1;
            results.push("PASS: " + name);
        } catch (err) {
            results.push("FAIL: " + name + " -> " + (err && err.stack || err));
            throw err;
        }
    }

    try {
        const configMod = require(path.join(MOD_ROOT, "lib", "config.js"));
        const menuMod = require(path.join(MOD_ROOT, "lib", "menu.js"));
        const slomoMod = require(path.join(MOD_ROOT, "lib", "slomo.js"));
        const scannerMod = require(path.join(MOD_ROOT, "lib", "scanner.js"));
        const exitMod = require(path.join(MOD_ROOT, "lib", "qte_exit.js"));
        const edgeMod = require(path.join(MOD_ROOT, "lib", "edge_fx.js"));
        const defenseMod = require(path.join(MOD_ROOT, "lib", "defense.js"));
        const switchMod = require(path.join(MOD_ROOT, "lib", "switch_invuln.js"));
        const mainMod = require(path.join(MOD_ROOT, "main.js"));

        // 1. Config defaults & INI roundtrip
        test("1. Config schema defaults & INI roundtrip match v1.8.3 battle-tested timing", () => {
            const defs = configMod.createDefaults();
            assert.strictEqual(defs.RedRate, "0.2");
            assert.strictEqual(defs.BlueRate, "0.2");
            assert.strictEqual(defs.DarkRate, "0.25");
            assert.strictEqual(defs.MinSlowMs, 100);
            assert.strictEqual(defs.StandardLeadMs, 150);
            assert.strictEqual(defs.DarkLeadMs, 30);
            assert.strictEqual(defs.GasProbe, false);
            assert.strictEqual(defs.SwitchCounterInvuln, true);
            const ini = configMod.serializeIni(defs);
            const parsed = configMod.parseIniText(ini);
            const norm = configMod.normalizeConfig(parsed);
            assert.deepStrictEqual(norm, defs);
        });

        // 2. Config invalid/clamped recovery
        test("2. Config clamps out-of-range numbers and sanitizes bad options", () => {
            const norm = configMod.normalizeConfig({
                RedProb: 999,
                DarkLeadMs: -25,
                MinSlowMs: 99999,
                ParryWindow: "InvalidOpt",
                InstantRelease: "false",
                GasProbe: "on"
            });
            assert.strictEqual(norm.RedProb, 100);
            assert.strictEqual(norm.DarkLeadMs, 0);
            assert.strictEqual(norm.MinSlowMs, 2000);
            assert.strictEqual(norm.ParryWindow, "2");
            assert.strictEqual(norm.InstantRelease, false);
            assert.strictEqual(norm.GasProbe, true);
        });

        // 3. PBZModsMenu descriptor compliance check
        test("3. PBZModsMenu descriptor validates strictly against API 5 rules", () => {
            const desc = menuMod.buildMenuDescriptor(() => {});
            assert.match(desc.id, /^[A-Za-z0-9_]{1,64}$/);
            assert.notStrictEqual(desc.id, "PBZModsMenu");
            assert.strictEqual(desc.store, "saved");
            assert.match(desc.file, /^[A-Za-z0-9_][A-Za-z0-9_ -]{0,79}\.(txt|ini)$/i);
            assert.ok(desc.settings.length <= 100);

            const cfgMgr = configMod.createConfigManager(null);
            cfgMgr.loadFromDisk(true);
            assert.ok(Object.prototype.hasOwnProperty.call(env.files, "C:/Saved/PBZModsMenu/Settings/PBZReflexQTE.txt"));

            for (const s of desc.settings) {
                if (s.type === "heading") {
                    assert.ok(s.label && s.id);
                    continue;
                }
                assert.match(s.key, /^[A-Za-z0-9_]{1,64}$/);
                if (s.type === "choice") {
                    assert.ok(s.options.length >= 1 && s.options.length <= 64);
                    const vals = s.options.map((o) => String(o.value));
                    assert.ok(vals.every((v) => !/[;#\r\n]/.test(v)));
                    assert.ok(vals.includes(String(s.default)));
                } else if (s.type === "number") {
                    assert.ok(s.step > 0 && s.min <= s.max);
                    assert.ok(s.default >= s.min && s.default <= s.max);
                    if (s.suffix) assert.ok(s.suffix.length <= 8 && !/[<>]/.test(s.suffix));
                } else if (s.type === "toggle") {
                    assert.strictEqual(typeof s.default, "boolean");
                }
            }
        });

        // 4. Native SlomoWorldSubsystem control + ApplySlomo(token, 1.0) release
        test("4. SlomoWorldSubsystem ApplySlomo & ApplySlomo(1.0) release", () => {
            const ctrl = slomoMod.createSlomoController(null);
            ctrl.start(env.worldObj, 0.2, 800, "red", 1000);
            assert.strictEqual(ctrl.isActive(), true);
            assert.strictEqual(env.worldSlomos.get("PBZReflexQTE.Slow"), 0.2);
            assert.strictEqual(env.getGlobalDilation(), 0.2);

            assert.strictEqual(ctrl.maintain(env.worldObj, 1400), true);
            assert.strictEqual(ctrl.maintain(env.worldObj, 1850), false);
            assert.strictEqual(ctrl.isActive(), false);
            assert.strictEqual(env.worldSlomos.has("PBZReflexQTE.Slow"), false);
            assert.strictEqual(env.getGlobalDilation(), 1.0);
        });

        // 5. Preserve slower game-owned time dilation
        test("5. Slomo respects slower game-owned time dilation", () => {
            env.setGlobalDilation(0.15);
            const ctrl = slomoMod.createSlomoController(null);
            ctrl.start(env.worldObj, 0.5, 800, "dark", 2000);
            assert.strictEqual(ctrl.getRate(), 0.15);
            ctrl.release(env.worldObj, "test");
            env.setGlobalDilation(1.0);
        });

        // 6. Scanner differentiates red/blue/dark & honors DarkLeadMs=30
        test("6. Scanner differentiates StandardLeadMs=150 vs DarkLeadMs=30 & particle glow", () => {
            const scanner = scannerMod.createEnemyScanner(null);
            const cfg = configMod.createDefaults();
            env.actorsInWorld.length = 0;

            const darkTimeline = {
                CurrentTime: 0.90,
                Actions: [
                    {
                        GetClass: () => ({ GetName: () => "WeaponParticle_BlueRedEye" }),
                        GetName: () => "PowerAttackParticle",
                        StartTime: 0.65,
                        Duration: 0.50
                    },
                    {
                        GetClass: () => ({ GetName: () => "LGAAction_DurationBulletWithDeflect" }),
                        GetName: () => "BulletAction",
                        StartTime: 1.00,
                        Duration: 0.15,
                        DeflectBulletType: 4
                    }
                ]
            };

            const boss = {
                GetName: () => "Boss_PengMeng",
                GetClass: () => ({ GetName: () => "BP_PengMeng_Enemy_C" }),
                ActorLocation: { X: 300, Y: 0, Z: 0 },
                TeamId: 2,
                GetAbilitySystemComponent: () => ({
                    GetName: () => "BossASC",
                    GetClass: () => ({ GetName: () => "ASC" }),
                    GetActivatableAbilities: () => [{
                        ActiveCount: 1,
                        PrimaryInstance: {
                            GetName: () => "GA_PengMeng_Special_09_C_0",
                            GetClass: () => ({ GetName: () => "GA_PengMeng_Special_09_C" }),
                            Timeline: darkTimeline
                        }
                    }]
                })
            };
            env.actorsInWorld.push(env.playerChar, boss);

            assert.strictEqual(scanner.scanForTrigger(env.worldObj, env.playerChar, cfg, 5000), null);

            darkTimeline.CurrentTime = 0.98;
            const hit = scanner.scanForTrigger(env.worldObj, env.playerChar, cfg, 5100);
            assert.ok(hit && hit.color === "dark");
            assert.strictEqual(hit.rate, 0.25);
        });

        // 7. Scanner clamps trigger time to warning glow appearance
        test("7. Scanner clamps trigger time to warning glow appearance", () => {
            const scanner = scannerMod.createEnemyScanner(null);
            const cfg = Object.assign(configMod.createDefaults(), { DarkLeadMs: 200 });
            env.actorsInWorld.length = 0;

            const tl = {
                CurrentTime: 0.85,
                Actions: [
                    {
                        GetClass: () => ({ GetName: () => "WeaponParticle_BlueRedEye" }),
                        GetName: () => "PowerAttackParticle",
                        StartTime: 0.92,
                        Duration: 0.2
                    },
                    {
                        GetClass: () => ({ GetName: () => "LGAAction_DurationBulletWithDeflect" }),
                        GetName: () => "Bullet",
                        StartTime: 1.00,
                        Duration: 0.1,
                        DeflectBulletType: 4
                    }
                ]
            };
            env.actorsInWorld.push({
                GetName: () => "Enemy_Clamp",
                GetClass: () => ({ GetName: () => "BP_Enemy_C" }),
                ActorLocation: { X: 200, Y: 0, Z: 0 },
                TeamId: 2,
                GetAbilitySystemComponent: () => ({
                    GetName: () => "ASC",
                    GetClass: () => ({ GetName: () => "ASC" }),
                    GetActivatableAbilities: () => [{
                        ActiveCount: 1,
                        PrimaryInstance: { GetName: () => "GA_Atk", GetClass: () => ({ GetName: () => "GA_Atk" }), Timeline: tl }
                    }]
                })
            });
            assert.strictEqual(scanner.scanForTrigger(env.worldObj, env.playerChar, cfg, 6000), null);
            tl.CurrentTime = 0.93;
            const res = scanner.scanForTrigger(env.worldObj, env.playerChar, cfg, 6050);
            assert.ok(res && res.color === "dark");
        });

        // 8. Ally filtering
        test("8. Scanner filters out friendly allies while preserving real bosses", () => {
            const scanner = scannerMod.createEnemyScanner(null);
            const cfg = configMod.createDefaults();
            env.actorsInWorld.length = 0;

            const allyTimeline = {
                CurrentTime: 0.90,
                Actions: [{
                    GetClass: () => ({ GetName: () => "LGAAction_DurationBulletWithDeflect" }),
                    GetName: () => "Bullet",
                    StartTime: 1.00,
                    Duration: 0.1,
                    DeflectBulletType: 3
                }]
            };
            env.actorsInWorld.push({
                GetName: () => "Companion_Mu",
                GetClass: () => ({ GetName: () => "BP_AllyCompanion_C" }),
                ActorLocation: { X: 100, Y: 0, Z: 0 },
                TeamId: 1,
                GetAbilitySystemComponent: () => ({
                    GetName: () => "AllyASC",
                    GetClass: () => ({ GetName: () => "ASC" }),
                    GetActivatableAbilities: () => [{
                        ActiveCount: 1,
                        PrimaryInstance: { GetName: () => "GA_CompanionAtk", GetClass: () => ({ GetName: () => "GA_CompanionAtk" }), Timeline: allyTimeline }
                    }]
                })
            });
            assert.strictEqual(scanner.scanForTrigger(env.worldObj, env.playerChar, cfg, 7000), null);
        });

        // 9. Early exit Channel 1: edge-triggered keys ignore pre-held keys
        test("9. EarlyExit ignores pre-held keys and triggers on fresh matching input", () => {
            const qteExit = exitMod.createEarlyExitMonitor(null);
            const cfg = configMod.createDefaults();
            env.downKeys.clear();
            env.downKeys.add("LeftShift"); // Held before slow-mo began
            qteExit.captureBaseline(env.pc, env.playerChar, "Smart", "dark");

            assert.strictEqual(qteExit.checkReleaseTrigger(env.pc, env.playerChar, cfg, "dark"), null);
            env.downKeys.add("RightMouseButton");
            assert.strictEqual(qteExit.checkReleaseTrigger(env.pc, env.playerChar, cfg, "dark"), "input:RightMouseButton");
            env.downKeys.clear();
        });

        // 10. Early exit Channel 2: GAS _SWT activation exits slow-mo cleanly
        test("10. EarlyExit Smart mode releases on player *_SWT* GAS activation", () => {
            const qteExit = exitMod.createEarlyExitMonitor(null);
            const cfg = configMod.createDefaults();
            env.playerAbilities.length = 0;
            qteExit.captureBaseline(env.pc, env.playerChar, "Smart", "dark");

            env.playerAbilities.push({
                ActiveCount: 1,
                PrimaryInstance: {
                    GetName: () => "GA_Hun_HeiMoShang_SWT_C_0",
                    GetClass: () => ({ GetName: () => "GA_Hun_HeiMoShang_SWT_C" })
                }
            });
            const trig = qteExit.checkReleaseTrigger(env.pc, env.playerChar, cfg, "dark");
            assert.ok(trig && trig.startsWith("ability:"));
            env.playerAbilities.length = 0;
        });

        // 11. KeysOnly ignores GAS activation
        test("11. EarlyExit KeysOnly ignores GAS ability channel", () => {
            const qteExit = exitMod.createEarlyExitMonitor(null);
            const cfg = Object.assign(configMod.createDefaults(), { ReleasePolicy: "KeysOnly" });
            env.playerAbilities.length = 0;
            qteExit.captureBaseline(env.pc, env.playerChar, "KeysOnly", "blue");
            env.playerAbilities.push({
                ActiveCount: 1,
                PrimaryInstance: {
                    GetName: () => "GA_Hun_Deflect_C_0",
                    GetClass: () => ({ GetName: () => "GA_Hun_Deflect_C" })
                }
            });
            assert.strictEqual(qteExit.checkReleaseTrigger(env.pc, env.playerChar, cfg, "blue"), null);
            env.playerAbilities.length = 0;
        });

        // 12. PBZHUDLayout Overlay_0 3-Layer Image Edge FX lifecycle
        test("12. EdgeFX attaches CanvasPanel to PBZHUDLayout/Overlay_0 with 12 Image strips and collapses cleanly", () => {
            const overlay = env.getHudOverlay();
            overlay.children.length = 0;
            const fx = edgeMod.createEdgeFxController(null);

            assert.strictEqual(fx.start(env.worldObj, "dark", true, 1000), true);
            assert.strictEqual(fx.isVisible(), true);
            assert.strictEqual(fx.getLayerCount(), 3);
            assert.strictEqual(overlay.children.length, 1);

            const canvas = overlay.children[0].child;
            assert.strictEqual(canvas.Visibility, env.UE.ESlateVisibility.HitTestInvisible);
            assert.strictEqual(canvas.children.length, 12);

            fx.cancel(true, 1020);
            assert.strictEqual(fx.isVisible(), false);
            assert.strictEqual(canvas.Visibility, env.UE.ESlateVisibility.Collapsed);

            fx.destroyOverlay();
            assert.strictEqual(overlay.children.length, 0);
        });

        // 13. Defense windows scaling, 3-level struct write-back, and restore
        test("13. Defense scales parry frames, GE_PerfectDash 3-level struct, spam cooldown & restores", () => {
            const def = defenseMod.createDefenseManager(null);
            const cfg = configMod.createDefaults();
            cfg.ParryWindow = "2";
            cfg.EvadeWindow = "3";
            cfg.SpamGuardCd = "Off";

            def.tick(env.playerChar, cfg, false, 10000, env.worldObj);
            assert.strictEqual(env.combatConfig["Deflect Perfect Window Frames"], 20);
            assert.strictEqual(env.combatConfig["Deflect Perfect Window Frames On Break"], 12);
            assert.strictEqual(env.combatConfig["Deflect Quickclick Punish Cooldown"], 0);
            assert.ok(Math.abs(env.perfectDashCdo.DurationMagnitude.ScalableFloatMagnitude.Value - 0.75) < 0.001);

            def.restoreAll(env.playerChar);
            assert.strictEqual(env.combatConfig["Deflect Perfect Window Frames"], 10);
            assert.strictEqual(env.combatConfig["Deflect Quickclick Punish Cooldown"], 0.4);
            assert.ok(Math.abs(env.perfectDashCdo.DurationMagnitude.ScalableFloatMagnitude.Value - 0.25) < 0.001);
        });

        // 14. AssistScope SlowMoOnly with 1200ms grace
        test("14. AssistScope SlowMoOnly stays active during 1.2s grace then restores stock", () => {
            const def = defenseMod.createDefenseManager(null);
            const cfg = Object.assign(configMod.createDefaults(), { AssistScope: "SlowMoOnly", ParryWindow: "2" });
            def.tick(env.playerChar, cfg, true, 20000, env.worldObj);
            assert.strictEqual(env.combatConfig["Deflect Perfect Window Frames"], 20);
            def.tick(env.playerChar, cfg, false, 20800, env.worldObj);
            assert.strictEqual(env.combatConfig["Deflect Perfect Window Frames"], 20);
            def.tick(env.playerChar, cfg, false, 21300, env.worldObj);
            assert.strictEqual(env.combatConfig["Deflect Perfect Window Frames"], 10);
            def.restoreAll(env.playerChar);
        });

        // 15. PerfectDodge bridge never interrupts active *_SWT* or *GuardPoint*
        test("15. PerfectEvadeAssist never interrupts *_SWT* or *GuardPoint* and prefers AbilityInputComponent", () => {
            const def = defenseMod.createDefenseManager(null);
            const bridged = [];
            const origInputComp = env.playerChar.AbilityInputComponent;
            const origLoad = env.UE.Object.Load;
            const iaDodgeAsset = {
                GetName: () => "IA_Dodge",
                GetClass: () => ({ GetName: () => "InputAction" })
            };
            env.playerChar.AbilityInputComponent = {
                GetName: () => "AbilityInputComp_0",
                GetClass: () => ({ GetName: () => "AbilityInputComponent" }),
                TryActivateExternalActionAbilityInterruptLowerByTag: (tag, ia, prio) => {
                    bridged.push({ tag: tag && tag.TagName, ia, prio });
                    return true;
                }
            };
            env.UE.Object.Load = (p) => p === "/PBZDeflectSystem/Input/IA_Dodge.IA_Dodge" ? iaDodgeAsset : undefined;

            try {
                env.triggeredExternal.length = 0;
                env.setGameTime(30.0);
                env.setNearestDodgeFrame(7, { HitGameTime: 30.05, IsHit: false });
                env.playerTags.add("CharacterState.Stand.Invulnerable.Dodge.Perfect");

                env.playerAbilities.length = 0;
                env.playerAbilities.push({
                    ActiveCount: 1,
                    PrimaryInstance: { GetName: () => "GA_Hun_BaiYing_SWT_Power_C_0", GetClass: () => ({ GetName: () => "GA_Hun_BaiYing_SWT_Power_C" }) }
                });
                assert.strictEqual(def.checkPerfectEvadeBridge(env.playerChar, 30000, true, env.worldObj), false);
                assert.strictEqual(bridged.length, 0);

                env.playerAbilities.length = 0;
                assert.strictEqual(def.checkPerfectEvadeBridge(env.playerChar, 30200, true, env.worldObj), true);
                assert.strictEqual(bridged.length, 1);
                assert.strictEqual(bridged[0].tag, "Ability.Action.Hun.PerfectDodge");
                assert.strictEqual(bridged[0].ia, iaDodgeAsset);
                assert.strictEqual(bridged[0].prio, -5);
            } finally {
                env.setNearestDodgeFrame(-1, null);
                env.playerTags.clear();
                env.playerAbilities.length = 0;
                if (origInputComp === undefined) delete env.playerChar.AbilityInputComponent;
                else env.playerChar.AbilityInputComponent = origInputComp;
                env.UE.Object.Load = origLoad;
            }
        });

        // 16. SwitchCounterInvuln: gap bridging (+0.01s overlap) + SpecialPerform + invariants
        test("16. SwitchCounterInvuln seals <60ms gap with +0.01s overlap & extends SpecialPerform invuln", () => {
            const sw = switchMod.createSwitchInvulnManager(null);

            const startupInvuln = { GetClass: () => ({ GetName: () => "GAA_DodgeInvulnerable_C" }), StartTime: 0.000, Duration: 0.396 };
            const startupTag = { GetClass: () => ({ GetName: () => "LGAAction_GameplayTags" }), StartTime: 0.000, Duration: 0.396 };
            const performInvuln = { GetClass: () => ({ GetName: () => "GAA_DodgeInvulnerable_C" }), StartTime: 0.414, Duration: 1.500 };
            const performTag = { GetClass: () => ({ GetName: () => "LGAAction_GameplayTags" }), StartTime: 0.414, Duration: 1.500 };
            const specialPerform = { GetClass: () => ({ GetName: () => "GAA_InSpecialPerform_C" }), StartTime: 0.414, Duration: 1.200 };

            const swtTimeline = {
                GetName: () => "TL_HeiMoShang_SWT",
                SequenceLength: 3.150,
                Actions: [startupInvuln, startupTag, performInvuln, performTag, specialPerform]
            };

            env.playerAbilities.length = 0;
            env.playerAbilities.push({
                ActiveCount: 0,
                PrimaryInstance: {
                    GetName: () => "GA_Hun_HeiMoShang_SWT_C_0",
                    GetClass: () => ({ GetName: () => "GA_Hun_HeiMoShang_SWT_C" }),
                    Timeline: swtTimeline
                }
            });

            sw.tick(env.playerChar, true, 40000);

            // Invariant 1: 18ms gap bridged with +0.01s overlap (0.414 + 0.010 = 0.424s), NOT stretched to montage end
            assert.ok(Math.abs(startupInvuln.Duration - 0.424) < 0.001);
            // Invariant 2: Startup tag untouched
            assert.ok(Math.abs(startupTag.Duration - 0.396) < 0.001);
            // Invariant 3: GAA_InSpecialPerform_C untouched
            assert.ok(Math.abs(specialPerform.Duration - 1.200) < 0.001);
            // Invariant 4: Perform-phase invuln + paired tag extended to montage end 3.150
            assert.ok(Math.abs((performInvuln.StartTime + performInvuln.Duration) - 3.150) < 0.001);
            assert.ok(Math.abs((performTag.StartTime + performTag.Duration) - 3.150) < 0.001);

            sw.tick(env.playerChar, false, 40600);
            assert.ok(Math.abs(startupInvuln.Duration - 0.396) < 0.001);
            assert.ok(Math.abs(performInvuln.Duration - 1.500) < 0.001);
            assert.ok(Math.abs(performTag.Duration - 1.500) < 0.001);
            env.playerAbilities.length = 0;
        });

        // 17. SwitchCounterInvuln ignores >=60ms intentional gaps
        test("17. SwitchCounterInvuln does NOT bridge gaps >= 60ms", () => {
            const sw = switchMod.createSwitchInvulnManager(null);
            const first = { GetClass: () => ({ GetName: () => "GAA_DodgeInvulnerable_C" }), StartTime: 0.0, Duration: 0.30 };
            const second = { GetClass: () => ({ GetName: () => "GAA_DodgeInvulnerable_C" }), StartTime: 0.45, Duration: 0.40 };
            sw.processTimeline({
                key: "GA_Other_SWT_C::tl",
                tl: { GetName: () => "tl", SequenceLength: 1.5, Actions: [first, second] },
                ability: {}
            });
            assert.ok(Math.abs(first.Duration - 0.30) < 0.001);
            sw.restoreAll();
        });

        // 18. Same-map clock rollback & stop() integration lifecycle
        test("18. Runtime orchestrator resets cleanly on clock rollback and stop()", () => {
            const rt = mainMod.createRuntime();
            const mods = rt.getModules();
            rt.start();
            assert.strictEqual(rt.isRunning(), true);

            env.actorsInWorld.length = 0;
            const tl = {
                CurrentTime: 0.90,
                Actions: [{
                    GetClass: () => ({ GetName: () => "LGAAction_DurationBulletWithDeflect" }),
                    GetName: () => "Bullet",
                    StartTime: 1.00,
                    Duration: 0.1,
                    DeflectBulletType: 3
                }]
            };
            env.actorsInWorld.push({
                GetName: () => "Enemy_Rollback",
                GetClass: () => ({ GetName: () => "BP_Enemy_C" }),
                ActorLocation: { X: 250, Y: 0, Z: 0 },
                TeamId: 2,
                GetAbilitySystemComponent: () => ({
                    GetName: () => "ASC",
                    GetClass: () => ({ GetName: () => "ASC" }),
                    GetActivatableAbilities: () => [{
                        ActiveCount: 1,
                        PrimaryInstance: { GetName: () => "GA_E", GetClass: () => ({ GetName: () => "GA_E" }), Timeline: tl }
                    }]
                })
            });

            env.setGameTime(20.0);
            rt.step();
            rt.step();
            assert.strictEqual(mods.slomo.isActive(), true);

            tl.CurrentTime = 0.0;
            env.setGameTime(2.0);
            rt.step();
            assert.strictEqual(mods.slomo.isActive(), false);
            assert.strictEqual(env.getGlobalDilation(), 1.0);

            rt.stop();
            assert.strictEqual(rt.isRunning(), false);
            assert.strictEqual(env.combatConfig["Deflect Perfect Window Frames"], 10);
        });

        // 19. Logger rotation/flush works safely
        test("19. Logger formats entries and flushes to Saved path", () => {
            const logMod = require(path.join(MOD_ROOT, "lib", "logger.js"));
            const lg = logMod.createLogger();
            lg.info("Smoke log entry");
            lg.flushNow();
            const keys = Object.keys(env.files).filter((k) => k.includes("PBZReflexQTE-"));
            assert.ok(keys.length >= 1);
            assert.ok(env.files[keys[keys.length - 1]].includes("[PBZReflexQTE] [INFO] Smoke log entry"));
        });

        // 20. Strict Puerts Proxy + ActivatableAbilities.Items / NonReplicatedInstances
        test("20. Strict Puerts UE Proxy never throws & parses GAS ActivatableAbilities.Items", () => {
            const scanner = scannerMod.createEnemyScanner(null);
            const sw = switchMod.createSwitchInvulnManager(null);
            const cfg = configMod.createDefaults();
            env.actorsInWorld.length = 0;

            const darkTl = {
                CurrentTime: 0.98,
                Actions: [{
                    GetClass: () => ({ GetName: () => "LGAAction_DurationBulletWithDeflect" }),
                    GetName: () => "BulletAction",
                    StartTime: 1.00,
                    Duration: 0.15,
                    DeflectBulletType: 4
                }]
            };
            env.actorsInWorld.push({
                GetName: () => "Boss_RealGAS",
                GetClass: () => ({ GetName: () => "BP_Boss_C" }),
                ActorLocation: { X: 200, Y: 0, Z: 0 },
                TeamId: 2,
                AbilitySystemComponent: {
                    GetName: () => "BossASC",
                    GetClass: () => ({ GetName: () => "AbilitySystemComponent" }),
                    ActivatableAbilities: {
                        Items: [{
                            ActiveCount: 1,
                            NonReplicatedInstances: [{
                                GetName: () => "GA_Boss_Black_C_0",
                                GetClass: () => ({ GetName: () => "GA_Boss_Black_C" }),
                                Timeline: darkTl
                            }]
                        }]
                    }
                }
            });

            const res = scanner.scanForTrigger(env.worldObj, env.playerChar, cfg, 95000);
            assert.ok(res && res.color === "dark");

            const invStart = { GetClass: () => ({ GetName: () => "GAA_DodgeInvulnerable_C" }), StartTime: 0.0, Duration: 0.396 };
            const invPerf = { GetClass: () => ({ GetName: () => "GAA_DodgeInvulnerable_C" }), StartTime: 0.414, Duration: 1.2 };
            const spPerf = { GetClass: () => ({ GetName: () => "GAA_InSpecialPerform_C" }), StartTime: 0.414, Duration: 1.0 };
            const realGasPlayer = {
                GetName: () => "Player_RealGAS",
                GetClass: () => ({ GetName: () => "PBZ_Hun_Character_C" }),
                AbilitySystemComponent: {
                    GetName: () => "PlayerASC",
                    GetClass: () => ({ GetName: () => "AbilitySystemComponent" }),
                    ActivatableAbilities: {
                        Items: [{
                            ActiveCount: 0,
                            NonReplicatedInstances: [{
                                GetName: () => "GA_Hun_BaiYing_SWT_C_0",
                                GetClass: () => ({ GetName: () => "GA_Hun_BaiYing_SWT_C" }),
                                Timeline: {
                                    GetName: () => "TL_BaiYing_SWT",
                                    SequenceLength: 2.5,
                                    Actions: [invStart, invPerf, spPerf]
                                }
                            }]
                        }]
                    }
                }
            };
            sw.tick(realGasPlayer, true, 96000);
            assert.ok(Math.abs(invStart.Duration - 0.424) < 0.001);
            assert.ok(Math.abs((invPerf.StartTime + invPerf.Duration) - 2.5) < 0.001);
            sw.restoreAll();
            env.actorsInWorld.length = 0;
        });

        // 21. FLGAActionEvent structs, world-clock elapsed tracking, UObject NiagaraSystem & ApplySlomo(1.0)
        test("21. Unwraps FLGAActionEvent structs, tracks elapsed time, resolves UObject Niagara & releases via ApplySlomo(1.0)", () => {
            const scanner = scannerMod.createEnemyScanner(null);
            const sw = switchMod.createSwitchInvulnManager(null);
            const slomo = slomoMod.createSlomoController(null);
            const cfg = configMod.createDefaults();
            env.actorsInWorld.length = 0;

            const redAlertAct = {
                GetName: () => "GAA_RedAlert_0",
                GetClass: () => ({ GetName: () => "GAAction_WeaponParticle_BlueRedEye_C" }),
                NiagaraEffect: {
                    GetName: () => "NS_AttackAlert_Red_01",
                    GetClass: () => ({ GetName: () => "NiagaraSystem" })
                }
            };
            const redStructTl = {
                GetName: () => "TL_EnemyRedStruct",
                Actions: [{
                    __isStruct: true,
                    StartTime: 0.40,
                    Duration: 0.30,
                    Action: redAlertAct
                }]
            };
            env.actorsInWorld.push({
                GetName: () => "Boss_Struct_0",
                GetClass: () => ({ GetName: () => "BP_Monster_Boss_C" }),
                ActorLocation: { X: 250, Y: 0, Z: 0 },
                AbilitySystemComponent: {
                    GetName: () => "BossStructASC",
                    GetClass: () => ({ GetName: () => "AbilitySystemComponent" }),
                    ActivatableAbilities: {
                        Items: [{
                            ActiveCount: 1,
                            NonReplicatedInstances: [{
                                GetName: () => "GA_Boss_RedStruct_C_0",
                                GetClass: () => ({ GetName: () => "GA_Boss_RedStruct_C" }),
                                Timeline: redStructTl
                            }]
                        }]
                    }
                }
            });

            env.setGameTime(20.00);
            assert.strictEqual(scanner.scanForTrigger(env.worldObj, env.playerChar, cfg, 100000), null);

            env.setGameTime(20.42);
            const t1Res = scanner.scanForTrigger(env.worldObj, env.playerChar, cfg, 100420);
            assert.ok(t1Res && t1Res.color === "red");

            const evStart = { __isStruct: true, StartTime: 0.0, Duration: 0.396, Action: { GetClass: () => ({ GetName: () => "GAA_DodgeInvulnerable_C" }) } };
            const evPerf = { __isStruct: true, StartTime: 0.414, Duration: 1.2, Action: { GetClass: () => ({ GetName: () => "GAA_DodgeInvulnerable_C" }) } };
            const evSpecial = { __isStruct: true, StartTime: 0.414, Duration: 1.0, Action: { GetClass: () => ({ GetName: () => "GAA_InSpecialPerform_C" }) } };
            const structPlayer = {
                GetName: () => "Player_StructGAS",
                GetClass: () => ({ GetName: () => "PBZ_Hun_Character_C" }),
                AbilitySystemComponent: {
                    GetName: () => "PlayerStructASC",
                    GetClass: () => ({ GetName: () => "AbilitySystemComponent" }),
                    ActivatableAbilities: {
                        Items: [{
                            ActiveCount: 0,
                            NonReplicatedInstances: [{
                                GetName: () => "GA_Hun_Struct_SWT_C_0",
                                GetClass: () => ({ GetName: () => "GA_Hun_Struct_SWT_C" }),
                                Timeline: { GetName: () => "TL_Struct_SWT", SequenceLength: 2.5, Actions: [evStart, evPerf, evSpecial] }
                            }]
                        }]
                    }
                }
            };
            sw.tick(structPlayer, true, 101000);
            assert.ok(Math.abs(evStart.Duration - 0.424) < 0.001);
            assert.ok(Math.abs((evPerf.StartTime + evPerf.Duration) - 2.5) < 0.001);
            sw.restoreAll();
            assert.ok(Math.abs(evStart.Duration - 0.396) < 0.001);

            slomo.start(env.worldObj, 0.2, 500, "red", 102000);
            assert.strictEqual(env.worldSlomos.get("PBZReflexQTE.Slow"), 0.2);
            slomo.release(env.worldObj, "test-apply-1.0");
            assert.strictEqual(env.worldSlomos.has("PBZReflexQTE.Slow"), false);
            assert.strictEqual(env.getGlobalDilation(), 1.0);
            env.actorsInWorld.length = 0;
        });

        // 22. GetPlayTimelineTask(), task.CurrentTime, timeline.RoleLayers, NiagaraEffect & JumpTimeline
        test("22. Scans GetPlayTimelineTask + RoleLayers + NiagaraEffect and supports JumpTimeline", () => {
            const scanner = scannerMod.createEnemyScanner(null);
            const cfg = configMod.createDefaults();
            env.actorsInWorld.length = 0;

            const blueGlow = {
                __isStruct: true,
                StartTime: 0.72,
                Duration: 0.30,
                Action: {
                    GetName: () => "GAA_BlueEye_0",
                    GetClass: () => ({ GetName: () => "GAAction_WeaponParticle_BlueRedEye_C" }),
                    NiagaraEffect: { GetName: () => "NS_AttackAlert_Blue_01", GetClass: () => ({ GetName: () => "NiagaraSystem" }) }
                }
            };
            const blueBullet = {
                __isStruct: true,
                StartTime: 0.80,
                Duration: 0.15,
                Action: { GetName: () => "GAA_BlueBullet_0", GetClass: () => ({ GetName: () => "LGAAction_DurationBulletWithDeflect" }), DeflectBulletType: 2 }
            };
            const task1 = {
                GetName: () => "Task_Combo_1",
                GetClass: () => ({ GetName: () => "AbilityTask_PlayTimeline" }),
                CurrentTime: 0.60,
                Timeline: { GetName: () => "TL_Combo_1", Actions: [], RoleLayers: [{ Actions: [blueGlow, blueBullet] }] }
            };
            const task2 = {
                GetName: () => "Task_Combo_2_Jump",
                GetClass: () => ({ GetName: () => "AbilityTask_PlayTimeline" }),
                CurrentTime: 0.50,
                Timeline: {
                    GetName: () => "TL_Combo_2",
                    Actions: [],
                    RoleLayers: [{
                        Actions: [{
                            __isStruct: true,
                            StartTime: 0.50,
                            Duration: 0.15,
                            Action: { GetName: () => "GAA_RedBullet_Jump", GetClass: () => ({ GetName: () => "LGAAction_DurationBulletWithDeflect" }), DeflectBulletType: 3 }
                        }]
                    }]
                }
            };

            let currentTask = task1;
            env.actorsInWorld.push({
                GetName: () => "Boss_Task_0",
                GetClass: () => ({ GetName: () => "BP_Monster_Boss_C" }),
                ActorLocation: { X: 250, Y: 0, Z: 0 },
                AbilitySystemComponent: {
                    GetName: () => "BossTaskASC",
                    GetClass: () => ({ GetName: () => "AbilitySystemComponent" }),
                    ActivatableAbilities: {
                        Items: [{
                            ActiveCount: 1,
                            NonReplicatedInstances: [{
                                GetName: () => "GA_Boss_Combo_C_0",
                                GetClass: () => ({ GetName: () => "GA_Boss_Combo_C" }),
                                GetPlayTimelineTask: () => currentTask
                            }]
                        }]
                    }
                }
            });

            assert.strictEqual(scanner.scanForTrigger(env.worldObj, env.playerChar, cfg, 110000), null);
            task1.CurrentTime = 0.72;
            const res1 = scanner.scanForTrigger(env.worldObj, env.playerChar, cfg, 110120);
            assert.ok(res1 && res1.color === "blue");

            scanner.notifySlowMoEnded(110200);
            currentTask = task2;
            const res2 = scanner.scanForTrigger(env.worldObj, env.playerChar, cfg, 110600);
            assert.ok(res2 && res2.color === "red");
            env.actorsInWorld.length = 0;
        });

        // 23. Real PBZ asset resolution & AlwaysPerfect keeps stock combat frames at 1x
        test("23. Defense resolves real PBZ paths, keeps GlobalConfig stock on AlwaysPerfect, & scales _SWT DeflectFrame", () => {
            const origHooks = globalThis.__PBZReflexTestHooks;
            const origFind = env.UE.Object.Find;
            const origObjLoad = env.UE.Object.Load;
            const origClsLoad = env.UE.Class.Load;
            const origGetAll = env.UE.GameplayStatics.GetAllObjectsOfClass;
            const origGeCls = env.UE.GE_PerfectDash_C;
            const origInputComp = env.playerChar.AbilityInputComponent;
            const origIaDodge = env.playerChar.IA_Dodge;

            const combatNormal = {
                GetName: () => "GlobalConfig_Combat_Normal",
                GetClass: () => ({ GetName: () => "GlobalConfig_Combat_C" }),
                "Deflect Perfect Window Frames": 8,
                "Deflect Perfect Window Frames On Break": 4,
                "Deflect Quickclick Punish Cooldown": 0.4
            };
            const dashCdo = {
                GetName: () => "Default__GE_PerfectDash_C",
                GetClass: () => ({ GetName: () => "GE_PerfectDash_C" }),
                DurationMagnitude: { ScalableFloatMagnitude: { Value: 0.25 } }
            };
            const iaDodgeAsset = { GetName: () => "IA_Dodge", GetClass: () => ({ GetName: () => "InputAction" }) };
            const bridgedCalls = [];
            env.playerChar.AbilityInputComponent = {
                GetName: () => "AbilityInputComp_Real",
                GetClass: () => ({ GetName: () => "AbilityInputComponent" }),
                TryActivateExternalActionAbilityInterruptLowerByTag: (tag, ia, prio) => {
                    bridgedCalls.push({ tag: tag && tag.TagName, ia, prio });
                    return true;
                }
            };
            const deflectEv = {
                __isStruct: true,
                StartTime: 0.08,
                Duration: 0.15,
                Action: { GetName: () => "GAA_DeflectFrame_0", GetClass: () => ({ GetName: () => "GAA_DeflectFrame_C" }) }
            };

            try {
                globalThis.__PBZReflexTestHooks = null;
                delete env.UE.GameplayStatics.GetAllObjectsOfClass;
                delete env.UE.GE_PerfectDash_C;

                env.UE.Object.Find = (p) => p === "/PBZCombatAsset/Config/GlobalConfig_Combat_Normal.GlobalConfig_Combat_Normal" ? combatNormal : undefined;
                env.UE.Class.Load = (p) => p === "/PBZDeflectSystem/GameplayEffects/GE_PerfectDash.GE_PerfectDash_C" ? { GetDefaultObject: () => dashCdo } : undefined;
                env.UE.Object.Load = (p) => p === "/PBZDeflectSystem/Input/IA_Dodge.IA_Dodge" ? iaDodgeAsset : undefined;

                delete env.playerChar.IA_Dodge;
                env.playerAbilities.length = 0;
                env.playerAbilities.push({
                    ActiveCount: 0,
                    PrimaryInstance: {
                        GetName: () => "GA_Hun_GuardPoint_C_0",
                        GetClass: () => ({ GetName: () => "GA_Hun_GuardPoint_C" }),
                        Timeline: { GetName: () => "TL_Guard", Length: 2.0, Actions: [], RoleLayers: [{ Actions: [deflectEv] }] }
                    }
                });
                env.playerTags.clear();
                env.looseTags.clear();
                env.setGameTime(120.0);
                env.setNearestDodgeFrame(12, { HitGameTime: 120.1, IsHit: false });
                env.playerTags.add("CharacterState.Stand.Invulnerable.Dodge.Perfect");

                env.waitEventListeners.length = 0;
                const def = defenseMod.createDefenseManager(null);
                const cfg = Object.assign(configMod.createDefaults(), {
                    ParryWindow: "Always",
                    EvadeWindow: "2",
                    SpamGuardCd: "Off",
                    PerfectEvadeAssist: true
                });

                def.tick(env.playerChar, cfg, false, 120000, env.worldObj);

                assert.strictEqual(combatNormal["Deflect Perfect Window Frames"], 8); // stock when AlwaysPerfect
                assert.strictEqual(combatNormal["Deflect Quickclick Punish Cooldown"], 0);
                assert.ok(Math.abs(dashCdo.DurationMagnitude.ScalableFloatMagnitude.Value - 0.5) < 0.001);
                assert.strictEqual(env.looseTags.has("CharacterState.EditorDebug.Deflect.AlwaysPerfect"), true);
                assert.ok(Math.abs(deflectEv.Duration - 1.2) < 0.001); // Capped at SWT_DEFLECT_MAX_S (1.2s)
                assert.strictEqual(bridgedCalls.length, 0); // Event-driven: zero polls until event fires

                env.waitEventListeners[env.waitEventListeners.length - 1]._emit();
                def.tick(env.playerChar, cfg, false, 120016, env.worldObj);
                assert.strictEqual(bridgedCalls.length, 1);

                def.restoreAll(env.playerChar);
                assert.strictEqual(combatNormal["Deflect Quickclick Punish Cooldown"], 0.4);
                assert.ok(Math.abs(dashCdo.DurationMagnitude.ScalableFloatMagnitude.Value - 0.25) < 0.001);
                assert.ok(Math.abs(deflectEv.Duration - 0.15) < 0.001);
                assert.strictEqual(env.looseTags.has("CharacterState.EditorDebug.Deflect.AlwaysPerfect"), false);
            } finally {
                env.setNearestDodgeFrame(-1, null);
                globalThis.__PBZReflexTestHooks = origHooks;
                env.UE.GameplayStatics.GetAllObjectsOfClass = origGetAll;
                env.UE.GE_PerfectDash_C = origGeCls;
                env.UE.Class.Load = origClsLoad;
                env.UE.Object.Find = origFind;
                env.UE.Object.Load = origObjLoad;
                if (origInputComp === undefined) delete env.playerChar.AbilityInputComponent;
                else env.playerChar.AbilityInputComponent = origInputComp;
                env.playerChar.IA_Dodge = origIaDodge;
                env.playerAbilities.length = 0;
                env.playerTags.clear();
                env.looseTags.clear();
            }
        });

        // 24. Strict UE5 UMG struct & ESlateVisibility contract on EdgeFx (red, blue, dark)
        test("24. EdgeFX uses Anchors/Vector2D/SlateBrush/LinearColor, HitTestInvisible(3), and Collapsed(1)", () => {
            const overlay = env.getHudOverlay();
            overlay.children.length = 0;
            const fx = edgeMod.createEdgeFxController(null);

            for (const colorKey of ["red", "blue", "dark"]) {
                assert.strictEqual(fx.start(env.worldObj, colorKey, true, 1000), true);
                fx.tick(1060);
                const canvas = overlay.children[0].child;
                assert.strictEqual(canvas.Visibility, env.UE.ESlateVisibility.HitTestInvisible);
                assert.strictEqual(canvas.children.length, 12);
                assert.ok(canvas.RenderOpacity > 0.7 && canvas.RenderOpacity <= 1.0);
                for (let i = 0; i < canvas.children.length; i++) {
                    const s = canvas.children[i];
                    assert.ok(s.anchors instanceof env.MockAnchors);
                    assert.ok(s.alignment instanceof env.MockVector2D);
                    assert.ok(s.size instanceof env.MockVector2D);
                    assert.ok(s.child.Brush instanceof env.MockSlateBrush);
                    assert.strictEqual(s.child.Brush.DrawAs, env.UE.ESlateBrushDrawType.Box);
                    assert.ok(s.child.ColorAndOpacity instanceof env.MockLinearColor);
                    const pal = edgeMod.COLOR_PALETTE[colorKey];
                    assert.ok(Math.abs(s.child.ColorAndOpacity.R - pal.rgb[0]) < 0.001);
                    assert.ok(Math.abs(s.child.ColorAndOpacity.G - pal.rgb[1]) < 0.001);
                    assert.ok(Math.abs(s.child.ColorAndOpacity.B - pal.rgb[2]) < 0.001);
                }
            }

            assert.strictEqual(overlay.children.length, 1);
            fx.cancel(true);
            assert.strictEqual(overlay.children[0].child.Visibility, env.UE.ESlateVisibility.Collapsed);
            fx.destroyOverlay();
        });

        // 25. Scanner passes genuine UE.GameplayTag into HasMatchingGameplayTag
        test("25. Scanner passes UE.GameplayTag struct when checking ally tags", () => {
            const scanner = scannerMod.createEnemyScanner(null);
            const tagChecked = [];
            const strictAlly = {
                GetName: () => "UnknownActor_0",
                GetClass: () => ({ GetName: () => "BP_UnknownRole_C" }),
                HasMatchingGameplayTag: (tag) => {
                    if (!(tag instanceof env.MockGameplayTag)) throw new TypeError("Requires UE.GameplayTag");
                    tagChecked.push(tag.TagName);
                    return tag.TagName === "Character.Camp.Ally";
                }
            };
            assert.strictEqual(scanner.isFriendlyNpc(strictAlly, env.playerChar), true);
            assert.ok(tagChecked.includes("Character.Camp.Ally"));
        });

        // 26. SwitchCounterInvuln handles RoleLayers + invariants
        test("26. SwitchCounterInvuln repairs GAA_DodgeInvulnerable_C nested inside tl.RoleLayers", () => {
            const sw = switchMod.createSwitchInvulnManager(null);
            const startupInvuln = { GetClass: () => ({ GetName: () => "GAA_DodgeInvulnerable_C" }), StartTime: 0.0, Duration: 0.400 };
            const performInvuln = { GetClass: () => ({ GetName: () => "GAA_DodgeInvulnerable_C" }), StartTime: 0.420, Duration: 1.100 };
            const specialPerform = { GetClass: () => ({ GetName: () => "GAA_InSpecialPerform_C" }), StartTime: 0.420, Duration: 1.100 };

            const tlRoleLayersOnly = {
                GetName: () => "TL_BaiYing_SWT",
                SequenceLength: 2.850,
                Actions: [],
                RoleLayers: [{
                    Actions: [
                        { __isStruct: true, Action: startupInvuln },
                        { __isStruct: true, Action: performInvuln },
                        { __isStruct: true, Action: specialPerform }
                    ]
                }]
            };

            env.playerAbilities.length = 0;
            env.playerAbilities.push({
                ActiveCount: 0,
                PrimaryInstance: {
                    GetName: () => "GA_Hun_BaiYing_SWT_C_0",
                    GetClass: () => ({ GetName: () => "GA_Hun_BaiYing_SWT_C" }),
                    Timeline: tlRoleLayersOnly
                }
            });

            sw.tick(env.playerChar, true, 130000);
            assert.ok(Math.abs(startupInvuln.Duration - 0.430) < 0.001);
            assert.ok(Math.abs(specialPerform.Duration - 1.100) < 0.001);
            assert.ok(Math.abs((performInvuln.StartTime + performInvuln.Duration) - 2.850) < 0.001);
            sw.restoreAll();
            env.playerAbilities.length = 0;
        });

        // 27. End-to-end runtime integration: trigger activates EdgeFx, early-exit resolves + collapses
        test("27. Main runtime shows EdgeFx on slow-mo and runs resolve fade-out on early exit", () => {
            const overlay = env.getHudOverlay();
            overlay.children.length = 0;
            const rt = mainMod.createRuntime();
            const mods = rt.getModules();
            rt.start();

            env.actorsInWorld.length = 0;
            const tl = {
                CurrentTime: 0.98,
                Actions: [{
                    GetClass: () => ({ GetName: () => "LGAAction_DurationBulletWithDeflect" }),
                    GetName: () => "Bullet",
                    StartTime: 1.00,
                    Duration: 0.1,
                    DeflectBulletType: 4
                }]
            };
            env.actorsInWorld.push({
                GetName: () => "Boss_EdgeCheck",
                GetClass: () => ({ GetName: () => "BP_Enemy_C" }),
                ActorLocation: { X: 250, Y: 0, Z: 0 },
                TeamId: 2,
                GetAbilitySystemComponent: () => ({
                    GetName: () => "ASC",
                    GetClass: () => ({ GetName: () => "ASC" }),
                    GetActivatableAbilities: () => [{
                        ActiveCount: 1,
                        PrimaryInstance: { GetName: () => "GA_Dark", GetClass: () => ({ GetName: () => "GA_Dark" }), Timeline: tl }
                    }]
                })
            });

            env.setGameTime(30.0);
            rt.step();
            env.downKeys.clear();
            rt.step();

            assert.strictEqual(mods.slomo.isActive(), true);
            assert.strictEqual(mods.edgeFx.isVisible(), true);
            assert.strictEqual(mods.edgeFx.getCurrentColor(), "dark");
            assert.strictEqual(mods.edgeFx.getMode(), "active");
            const canvas = overlay.children[0].child;
            assert.strictEqual(canvas.Visibility, env.UE.ESlateVisibility.HitTestInvisible);

            env.downKeys.add("RightMouseButton");
            rt.step();
            assert.strictEqual(mods.slomo.isActive(), false);
            assert.strictEqual(mods.edgeFx.getMode(), "resolve");

            mods.edgeFx.tick(Date.now() + 250);
            assert.strictEqual(mods.edgeFx.isVisible(), false);
            assert.strictEqual(canvas.Visibility, env.UE.ESlateVisibility.Collapsed);

            env.downKeys.clear();
            env.actorsInWorld.length = 0;
            rt.stop();
        });

        // 28. GATING: EdgeFx Obsidian Dark palette + Resolve 180ms + Cancel 100ms + Hot-Reload stale cleanup
        test("28. [Gating] EdgeFx obsidian dark RGB, Resolve/Cancel animations, and stale global canvas cleanup", () => {
            const overlay = env.getHudOverlay();
            overlay.children.length = 0;

            const fakeStale = { RemoveFromParentCalled: false, RemoveFromParent() { this.RemoveFromParentCalled = true; } };
            globalThis.__PBZReflexQTEEdgeCanvas = fakeStale;

            const fx = edgeMod.createEdgeFxController(null);
            assert.strictEqual(fx.start(env.worldObj, "dark", true, 5000), true);
            assert.strictEqual(fakeStale.RemoveFromParentCalled, true);

            const canvas = overlay.children[0].child;
            const darkColor = canvas.children[0].child.ColorAndOpacity;
            assert.ok(darkColor.R <= 0.02 && darkColor.G <= 0.02 && darkColor.B <= 0.03);
            assert.ok(Math.abs(darkColor.A - 0.92) < 0.001);

            fx.tick(5060);
            assert.ok(canvas.RenderOpacity >= 0.68 && canvas.RenderOpacity <= 1.0);

            // Resolve fades out over 180ms
            fx.resolve(env.worldObj, "dark", true, 5100);
            assert.strictEqual(fx.getMode(), "resolve");
            fx.tick(5190);
            assert.ok(Math.abs(canvas.RenderOpacity - 0.5) < 0.05);
            fx.tick(5280);
            assert.strictEqual(fx.isVisible(), false);
            assert.strictEqual(canvas.Visibility, env.UE.ESlateVisibility.Collapsed);

            // Timeout cancel fades out over 100ms
            fx.start(env.worldObj, "red", true, 6000);
            fx.cancel(false, 6050);
            assert.strictEqual(fx.getMode(), "fade");
            fx.tick(6100);
            assert.ok(Math.abs(canvas.RenderOpacity - 0.5) < 0.05);
            fx.tick(6150);
            assert.strictEqual(fx.isVisible(), false);
            fx.destroyOverlay();
        });

        // 29. GATING: Value-copy TArray Set() write-back for both switch_invuln & defense
        test("29. [Gating] Value-copy TArray requires list.Set(i, copy) for switch_invuln & defense", () => {
            const sw = switchMod.createSwitchInvulnManager(null);
            const def = defenseMod.createDefenseManager(null);

            const copyTArray = new MockValueTArray([
                {
                    StartTime: 0.0,
                    Duration: 0.396,
                    Action: { GetClass: () => ({ GetName: () => "GAA_DodgeInvulnerable_C" }) }
                },
                {
                    StartTime: 0.414,
                    Duration: 1.000,
                    Action: { GetClass: () => ({ GetName: () => "GAA_DodgeInvulnerable_C" }) }
                },
                {
                    StartTime: 0.414,
                    Duration: 1.000,
                    Action: { GetClass: () => ({ GetName: () => "LGAAction_GameplayTags" }) }
                },
                {
                    StartTime: 0.414,
                    Duration: 0.500,
                    Action: { GetClass: () => ({ GetName: () => "GAA_InSpecialPerform_C" }) }
                },
                {
                    StartTime: 0.0,
                    Duration: 5.000,
                    Action: { GetClass: () => ({ GetName: () => "LGAAction_PlayMontage" }) }
                },
                {
                    StartTime: 0.10,
                    Duration: 0.20,
                    Action: { GetClass: () => ({ GetName: () => "GAA_DeflectFrame_C" }) }
                }
            ]);

            const tl = {
                GetName: () => "Main_Switch",
                Length: 5.0,
                Actions: [],
                RoleLayers: [{ Actions: copyTArray }]
            };
            const ab = {
                GetName: () => "GA_Weapon_SwitchWeapon_C_0",
                GetClass: () => ({ GetName: () => "GA_Weapon_SwitchWeapon_C", GetPathName: () => "/Game/GA_Weapon_SwitchWeapon_C" }),
                GetTimelineByName: (nm) => nm === "Main_Switch" ? tl : null
            };

            env.playerAbilities.length = 0;
            env.playerAbilities.push({ ActiveCount: 0, PrimaryInstance: ab });

            sw.tick(env.playerChar, true, 140000);
            def.tick(env.playerChar, configMod.createDefaults(), false, 140000, env.worldObj);

            // Micro-gap sealed with +0.01s overlap via Set()
            assert.ok(Math.abs(copyTArray._raw(0).Duration - 0.424) < 0.001);
            // SpecialPerform invuln & tag capped at 4.0s (4.0 - 0.414 = 3.586s) even when montage=5.0s!
            assert.ok(Math.abs((copyTArray._raw(1).StartTime + copyTArray._raw(1).Duration) - 4.0) < 0.001);
            assert.ok(Math.abs((copyTArray._raw(2).StartTime + copyTArray._raw(2).Duration) - 4.0) < 0.001);
            // GAA_DeflectFrame_C scaled 0.20 * 2 = 0.40 via Set()
            assert.ok(Math.abs(copyTArray._raw(5).Duration - 0.40) < 0.001);

            sw.restoreAll();
            def.restoreAll(env.playerChar);
            assert.ok(Math.abs(copyTArray._raw(0).Duration - 0.396) < 0.001);
            assert.ok(Math.abs(copyTArray._raw(1).Duration - 1.000) < 0.001);
            assert.ok(Math.abs(copyTArray._raw(5).Duration - 0.200) < 0.001);
            env.playerAbilities.length = 0;
        });

        // 30. GATING: Color-specific Red vs Blue vs Dark key & GAS isolation + GasProbe + _SWT hook
        test("30. [Gating] Color-specific key & GAS matching, AnyInput extras, GasProbe & _SWT callback", () => {
            const probeLogs = [];
            const qteExit = exitMod.createEarlyExitMonitor({ event: (t, m) => probeLogs.push(t + ":" + m) });
            const cfg = Object.assign(configMod.createDefaults(), { GasProbe: true });

            // Red ignores parry key (RightMouseButton) and parry GAS, triggers on dodge key (SpaceBar)
            env.downKeys.clear();
            env.playerAbilities.length = 0;
            qteExit.captureBaseline(env.pc, env.playerChar, "Smart", "red");
            env.downKeys.add("RightMouseButton");
            assert.strictEqual(qteExit.checkReleaseTrigger(env.pc, env.playerChar, cfg, "red"), null);
            env.playerAbilities.push({ ActiveCount: 1, PrimaryInstance: { GetName: () => "GA_Parry_C_0", GetClass: () => ({ GetName: () => "GA_Parry_C" }) } });
            assert.strictEqual(qteExit.checkReleaseTrigger(env.pc, env.playerChar, cfg, "red"), null);
            env.downKeys.add("SpaceBar");
            assert.strictEqual(qteExit.checkReleaseTrigger(env.pc, env.playerChar, cfg, "red"), "input:SpaceBar");
            assert.ok(probeLogs.some((l) => l.startsWith("GAS_PROBE:Ability=GA_Parry_C")));

            // Blue ignores dodge key (SpaceBar) and dodge GAS, triggers on parry GAS + invokes _SWT callback
            env.downKeys.clear();
            env.playerAbilities.length = 0;
            qteExit.captureBaseline(env.pc, env.playerChar, "Smart", "blue");
            env.downKeys.add("SpaceBar");
            assert.strictEqual(qteExit.checkReleaseTrigger(env.pc, env.playerChar, cfg, "blue"), null);
            env.playerAbilities.push({ ActiveCount: 1, PrimaryInstance: { GetName: () => "GA_DodgeRoll_C_0", GetClass: () => ({ GetName: () => "GA_DodgeRoll_C" }) } });
            assert.strictEqual(qteExit.checkReleaseTrigger(env.pc, env.playerChar, cfg, "blue"), null);

            let swtSeen = "";
            env.playerAbilities.push({ ActiveCount: 1, PrimaryInstance: { GetName: () => "GA_White_SWT_C_0", GetClass: () => ({ GetName: () => "GA_White_SWT_C" }) } });
            const blueTrig = qteExit.checkReleaseTrigger(env.pc, env.playerChar, cfg, "blue", (nm) => { swtSeen = nm; });
            assert.strictEqual(swtSeen, "GA_White_SWT_C");
            assert.ok(blueTrig && blueTrig.includes("GA_White_SWT_C"));

            // AnyInput accepts Q
            env.downKeys.clear();
            env.playerAbilities.length = 0;
            qteExit.captureBaseline(env.pc, env.playerChar, "AnyInput", "blue");
            env.downKeys.add("Q");
            assert.strictEqual(qteExit.checkReleaseTrigger(env.pc, env.playerChar, Object.assign({}, cfg, { ReleasePolicy: "AnyInput" }), "blue"), "input:Q");
            env.downKeys.clear();
            env.playerAbilities.length = 0;
        });

        // 31. GATING: WaitGameplayEventToActor + DeflectComponent frame handle dedup & reset
        test("31. [Gating] WaitGameplayEventToActor + DeflectComponent deduplicates handles & resets on -1", () => {
            const def = defenseMod.createDefenseManager(null);
            env.waitEventListeners.length = 0;
            env.triggeredExternal.length = 0;
            env.playerTags.clear();
            env.setGameTime(50.0);

            const cfg = Object.assign(configMod.createDefaults(), { EvadeWindow: "2", PerfectEvadeAssist: true });
            def.tick(env.playerChar, cfg, false, 150000, env.worldObj);
            assert.strictEqual(env.waitEventListeners.length, 1);
            assert.strictEqual(env.waitEventListeners[0].tag, "GameplayEvent.Ability.Action.Deflect.Frame.Dodge.Defender");
            assert.strictEqual(env.waitEventListeners[0].activated, true);

            // Simulate event arrival + valid frame handle #3 while PerfectDash active
            env.waitEventListeners[0]._emit();
            env.playerTags.add("CharacterState.Stand.Invulnerable.Dodge.Perfect");
            env.setNearestDodgeFrame(3, { HitGameTime: 50.05, IsHit: false });

            def.tick(env.playerChar, cfg, false, 150160, env.worldObj);
            assert.strictEqual(env.triggeredExternal.length, 1);

            // Same handle #3 does NOT re-trigger even past debounce
            def.tick(env.playerChar, cfg, false, 150400, env.worldObj);
            assert.strictEqual(env.triggeredExternal.length, 1);

            // Handle -1 resets frameTried so next handle #3 can trigger
            env.setNearestDodgeFrame(-1, null);
            def.tick(env.playerChar, cfg, false, 150600, env.worldObj);
            env.setNearestDodgeFrame(3, { HitGameTime: 50.25, IsHit: false });
            def.tick(env.playerChar, cfg, false, 150800, env.worldObj);
            assert.strictEqual(env.triggeredExternal.length, 2);

            def.restoreAll(env.playerChar);
            env.setNearestDodgeFrame(-1, null);
            env.playerTags.clear();
        });

        // 32. GATING: GE_PerfectDeflect + pbz.ForcePerfectDeflect CVar + SGameAIFunctionLibrary cap
        test("32. [Gating] Defense uses GE_PerfectDeflect, honors ForcePerfectDeflect CVar & caps Dodge at 1.0s", () => {
            const origClsLoad = env.UE.Class.Load;
            const origHooks = globalThis.__PBZReflexTestHooks;
            const geCls = { _path: "/Game/PBZContent/UI/Help/GE_PerfectDeflect.GE_PerfectDeflect_C" };

            try {
                env.UE.Class.Load = (p) => p === geCls._path ? geCls : undefined;
                env.playerTags.clear();
                env.appliedGEs.clear();
                env.setForcePerfectCvar(1);
                env.perfectDashCdo.DurationMagnitude.ScalableFloatMagnitude.Value = 0.25;

                const def = defenseMod.createDefenseManager(null);
                const cfg = Object.assign(configMod.createDefaults(), { ParryWindow: "Always", EvadeWindow: "Always" });

                def.tick(env.playerChar, cfg, false, 160000, env.worldObj);
                assert.strictEqual(env.appliedGEs.has(geCls._path), true);
                // Always evade capped cleanly at 1.0s
                assert.ok(Math.abs(env.perfectDashCdo.DurationMagnitude.ScalableFloatMagnitude.Value - 1.0) < 0.001);

                // While CVar is 1, restore/downgrade must NOT strip game's active CVar deflect GE
                def.tick(env.playerChar, Object.assign({}, cfg, { ParryWindow: "2" }), false, 160500, env.worldObj);
                assert.strictEqual(env.appliedGEs.has(geCls._path), true);

                // When CVar is 0, downgrading cleanly removes GE_PerfectDeflect
                env.setForcePerfectCvar(0);
                def.tick(env.playerChar, cfg, false, 161000, env.worldObj);
                def.tick(env.playerChar, Object.assign({}, cfg, { ParryWindow: "2" }), false, 161500, env.worldObj);
                assert.strictEqual(env.appliedGEs.has(geCls._path), false);
                def.restoreAll(env.playerChar);
            } finally {
                env.setForcePerfectCvar(0);
                env.UE.Class.Load = origClsLoad;
                globalThis.__PBZReflexTestHooks = origHooks;
                env.playerTags.clear();
                env.appliedGEs.clear();
            }
        });

        // 33. GATING: SlomoWorldSubsystem RuntimeSlomoData guard, SLOW_MARK & clearLeftoverSlow
        test("33. [Gating] Slomo guards sticky SlomoData, marks fallback dilation & clears leftover slow", () => {
            const slomo = slomoMod.createSlomoController(null);

            // Sticky RuntimeSlomoData cleanup via maintainGuard
            env.setStickySubKey(true);
            slomo.start(env.worldObj, 0.2, 500, "blue", 170000);
            slomo.release(env.worldObj, "sticky-test");
            assert.strictEqual(env.worldSlomos.has("PBZReflexQTE.Slow"), true);
            env.setStickySubKey(false);
            slomo.maintainGuard(env.worldObj, Date.now() + 50);
            assert.strictEqual(env.worldSlomos.has("PBZReflexQTE.Slow"), false);

            // clearLeftoverSlow clears marked GlobalTimeDilation from a prior crashed session
            env.setGlobalDilation(0.2 + slomo.SLOW_MARK);
            assert.strictEqual(slomo.clearLeftoverSlow(env.worldObj), true);
            assert.strictEqual(env.getGlobalDilation(), 1.0);
        });

        // 34. GATING: CoveredByStandard dedup, narrow trigger window, and combo chain during active slow-mo
        test("34. [Gating] Scanner suppresses duplicate std+bullet, rejects stale window & chains active slow-mo", () => {
            const scanner = scannerMod.createEnemyScanner(null);
            const cfg = configMod.createDefaults();
            env.actorsInWorld.length = 0;

            const comboTl = {
                CurrentTime: 0.75,
                Actions: [
                    {
                        GetClass: () => ({ GetName: () => "WeaponParticle_BlueRedEye" }),
                        NiagaraEffect: { GetName: () => "NS_AttackAlert_Blue_01" },
                        StartTime: 0.50,
                        Duration: 0.20
                    },
                    {
                        GetClass: () => ({ GetName: () => "LGAAction_DurationBulletWithDeflect" }),
                        StartTime: 0.70,
                        Duration: 0.15,
                        DeflectBulletType: 2 // Covered by std blue alert at 0.50, AND stale (>0.15s past 0.55 trigger)
                    },
                    {
                        GetClass: () => ({ GetName: () => "LGAAction_DurationBulletWithDeflect" }),
                        StartTime: 1.00,
                        Duration: 0.15,
                        DeflectBulletType: 4 // Dark attack at 1.00 -> triggerAt 0.97
                    }
                ]
            };

            env.actorsInWorld.push({
                GetName: () => "Boss_Combo",
                GetClass: () => ({ GetName: () => "BP_Boss_C" }),
                ActorLocation: { X: 250, Y: 0, Z: 0 },
                TeamId: 2,
                GetAbilitySystemComponent: () => ({
                    GetName: () => "ASC",
                    GetClass: () => ({ GetName: () => "ASC" }),
                    GetActivatableAbilities: () => [{
                        ActiveCount: 1,
                        PrimaryInstance: { GetName: () => "GA_Combo", GetClass: () => ({ GetName: () => "GA_Combo" }), Timeline: comboTl }
                    }]
                })
            });

            // At 0.75s, bullet type 2 (start 0.70, trigger 0.55) is already > 0.15s late and skipped cleanly!
            assert.strictEqual(scanner.scanForTrigger(env.worldObj, env.playerChar, cfg, 180000, false), null);

            // Advance to 0.98s while simulating active slow-mo cooldown block bypassed by allowDuringActive=true
            scanner.notifySlowMoEnded(180050);
            comboTl.CurrentTime = 0.98;
            assert.strictEqual(scanner.scanForTrigger(env.worldObj, env.playerChar, cfg, 180100, false), null);
            const chained = scanner.scanForTrigger(env.worldObj, env.playerChar, cfg, 180100, true);
            assert.ok(chained && chained.color === "dark");
            env.actorsInWorld.length = 0;
        });

        // 35. GATING: Comprehensive hostility checks (GetTeamAttitudeTowards, IsFriendly, Tags, BP_NPC_)
        test("35. [Gating] Hostility evaluator honors GetTeamAttitudeTowards, IsFriendly, Tags & BP_NPC_", () => {
            const scanner = scannerMod.createEnemyScanner(null);
            assert.strictEqual(scanner.isFriendlyNpc({ GetClass: () => ({ GetName: () => "X" }), GetTeamAttitudeTowards: () => 1 }, env.playerChar), true);
            assert.strictEqual(scanner.isFriendlyNpc({ GetClass: () => ({ GetName: () => "X" }), GetTeamAttitudeTowards: () => 2 }, env.playerChar), false);
            assert.strictEqual(scanner.isFriendlyNpc({ GetClass: () => ({ GetName: () => "X" }), IsFriendly: () => true }, env.playerChar), true);
            assert.strictEqual(scanner.isFriendlyNpc({ GetClass: () => ({ GetName: () => "X" }), Tags: ["PartnerHelper"] }, env.playerChar), true);
            assert.strictEqual(scanner.isFriendlyNpc({ GetClass: () => ({ GetName: () => "BP_NPC_Villager_C" }) }, env.playerChar), true);
        });

        // 36. GATING: Pause & Player Respawn lifecycle recovery
        test("36. [Gating] Pause cancels slow-mo/EdgeFx immediately & player respawn rebuilds listeners", () => {
            const overlay = env.getHudOverlay();
            overlay.children.length = 0;
            const rt = mainMod.createRuntime();
            const mods = rt.getModules();
            rt.start();

            env.actorsInWorld.length = 0;
            const tl = {
                CurrentTime: 0.98,
                Actions: [{ GetClass: () => ({ GetName: () => "LGAAction_DurationBulletWithDeflect" }), StartTime: 1.00, Duration: 0.1, DeflectBulletType: 4 }]
            };
            env.actorsInWorld.push({
                GetName: () => "Enemy_Pause",
                GetClass: () => ({ GetName: () => "BP_Enemy_C" }),
                ActorLocation: { X: 250, Y: 0, Z: 0 },
                TeamId: 2,
                GetAbilitySystemComponent: () => ({
                    GetName: () => "ASC",
                    GetClass: () => ({ GetName: () => "ASC" }),
                    GetActivatableAbilities: () => [{
                        ActiveCount: 1,
                        PrimaryInstance: { GetName: () => "GA_P", GetClass: () => ({ GetName: () => "GA_P" }), Timeline: tl }
                    }]
                })
            });

            env.setGameTime(40.0);
            rt.step();
            rt.step();
            assert.strictEqual(mods.slomo.isActive(), true);
            assert.strictEqual(mods.edgeFx.isVisible(), true);

            // Pause cancels slow-mo + collapses EdgeFx immediately
            env.setGamePaused(true);
            rt.step();
            assert.strictEqual(mods.slomo.isActive(), false);
            assert.strictEqual(mods.edgeFx.isVisible(), false);
            env.setGamePaused(false);

            // Simulate player pawn rebuild (new Name/Path)
            const origNameFn = env.playerChar.GetName;
            env.playerChar.GetName = () => "PBZCharacter_Player_Respawned";
            rt.step();
            assert.strictEqual(env.combatConfig["Deflect Perfect Window Frames"], 20);
            env.playerChar.GetName = origNameFn;

            env.actorsInWorld.length = 0;
            rt.stop();
        });

        // 37. GATING: Menu check(values) & 0.15x/0.9x options
        test("37. [Gating] Menu supports 0.15x/0.9x rates and check() warns when all slow rates are Off", () => {
            const desc = menuMod.buildMenuDescriptor(() => {});
            const redSetting = desc.settings.find((s) => s.key === "RedRate");
            const optVals = redSetting.options.map((o) => o.value);
            assert.ok(optVals.includes("0.15") && optVals.includes("0.9"));

            const activeWarn = desc.check({ RedRate: "0.2", BlueRate: "Off", DarkRate: "Off", AssistScope: "SlowMoOnly" });
            assert.deepStrictEqual(activeWarn, {});

            const allOffWarn = desc.check({ RedRate: "Off", BlueRate: "Off", DarkRate: "Off", AssistScope: "SlowMoOnly" });
            assert.ok(allOffWarn.MinSlowMs && allOffWarn.EdgeGlow && allOffWarn.AssistScope);
        });

        // 38. GATING: Save-load / world-change / respawn / GC'd restoreAll NEVER touches freed TArrays
        test("38. [Gating] Save-load, world-changed, respawn & GC restoreAll never touch freed TArrays", () => {
            const rt = mainMod.createRuntime();
            const mods = rt.getModules();
            rt.start();

            const freedInvulnArr = new MockValueTArray([
                { StartTime: 0.0, Duration: 0.396, Action: { GetClass: () => ({ GetName: () => "GAA_DodgeInvulnerable_C" }) } },
                { StartTime: 0.414, Duration: 0.500, Action: { GetClass: () => ({ GetName: () => "GAA_DodgeInvulnerable_C" }) } },
                { StartTime: 0.10, Duration: 0.20, Action: { GetClass: () => ({ GetName: () => "GAA_DeflectFrame_C" }) } }
            ]);
            const oldTl = {
                GetName: () => "Main_OldWorld",
                Length: 2.0,
                Actions: freedInvulnArr,
                __invalid: false
            };

            env.playerAbilities.length = 0;
            env.playerAbilities.push({
                ActiveCount: 0,
                PrimaryInstance: {
                    GetName: () => "GA_Hun_Old_SWT_C_0",
                    GetClass: () => ({ GetName: () => "GA_Hun_Old_SWT_C" }),
                    Timeline: oldTl
                }
            });

            env.setGameTime(50.0);
            rt.step(); // world-changed init
            rt.step(); // runs defense & switch_invuln against oldTl
            assert.ok(Math.abs(freedInvulnArr._raw(0).Duration - 0.424) < 0.001);
            assert.ok(Math.abs(freedInvulnArr._raw(2).Duration - 0.400) < 0.001);

            // Simulate UE5 save-load / world teardown freeing oldTl and its C++ TArray
            oldTl.__invalid = true;
            freedInvulnArr._freed = true;
            env.playerAbilities.length = 0;

            // 1) clock-rollback (same-map save reload)
            env.setGameTime(1.0);
            rt.step();

            // 2) respawn (player rebuilt on same world)
            const origGetPlayerChar = env.UE.GameplayStatics.GetPlayerCharacter;
            const rebuiltPlayer = Object.assign({}, env.playerChar, {
                GetName: () => "PBZCharacter_Player_Reloaded"
            });
            env.UE.GameplayStatics.GetPlayerCharacter = () => rebuiltPlayer;
            rt.step();
            env.UE.GameplayStatics.GetPlayerCharacter = origGetPlayerChar;

            // 3) explicit world-changed transition
            const world2 = {
                GetName: () => "Arena_2",
                GetClass: () => ({ GetName: () => "World" }),
                GetTimeSeconds: () => 5.0,
                GetSubsystem: () => env.UE.GameplayStatics.GetWorldSubsystem()
            };
            env.setWorld(world2);
            rt.step();

            // 4) direct restoreAll after GC invalidation
            freedInvulnArr._freed = false;
            oldTl.__invalid = false;
            mods.switchInvuln.processTimeline({ key: "GC::tl", tlPath: "GC::tl", tl: oldTl, ability: {} }, true);
            mods.defense.tick(env.playerChar, configMod.createDefaults(), false, Date.now() + 1000, world2);
            oldTl.__invalid = true;
            freedInvulnArr._freed = true;
            mods.switchInvuln.restoreAll();
            mods.defense.restoreAll(env.playerChar);

            env.setWorld(env.worldObj);
            rt.stop();
        });

        // 39. GATING: switch_invuln reads back fresh TArray.Get(i) duration after Set()
        test("39. [Gating] switch_invuln logs persisted TArray read-back (0.396s -> 0.424s, never stale)", () => {
            const logsOut = [];
            const sw = switchMod.createSwitchInvulnManager({
                event: (tag, msg) => logsOut.push("[" + tag + "] " + msg)
            });
            const tArr = new MockValueTArray([
                { StartTime: 0.0, Duration: 0.396, Action: { GetClass: () => ({ GetName: () => "GAA_DodgeInvulnerable_C" }) } },
                { StartTime: 0.414, Duration: 0.500, Action: { GetClass: () => ({ GetName: () => "GAA_DodgeInvulnerable_C" }) } }
            ]);
            const tl = { GetName: () => "Main_ReadBack", Length: 2.0, Actions: tArr };
            sw.processTimeline({ key: "GA_RB_SWT_C::Main", tlPath: "GA_RB_SWT_C::Main", tl, ability: {} }, true);

            const gapLog = logsOut.find((l) => l.includes("GapBridge"));
            assert.ok(gapLog, "Expected GapBridge log entry");
            assert.ok(gapLog.includes("0.396s -> 0.424s"), "Expected fresh read-back in log, got: " + gapLog);
            sw.restoreAll();
        });

        // 40. GATING: Friendly BP_Monster_*_NpcHelper* blue-flash is ignored while real hostile BP_Monster_* triggers
        test("40. [Gating] Friendly BP_Monster_HuaShan_NpcHelper_* blue attack is ignored while hostile enemy triggers", () => {
            const scanner = scannerMod.createEnemyScanner(null);
            const cfg = configMod.createDefaults();
            env.actorsInWorld.length = 0;

            const blueTl = {
                CurrentTime: 0.72,
                Actions: [
                    {
                        GetClass: () => ({ GetName: () => "GAAction_WeaponParticle_BlueRedEye_C" }),
                        NiagaraEffect: { GetName: () => "NS_AttackAlert_Blue_01" },
                        StartTime: 0.70,
                        Duration: 0.30
                    },
                    {
                        GetClass: () => ({ GetName: () => "LGAAction_DurationBulletWithDeflect" }),
                        StartTime: 0.80,
                        Duration: 0.15,
                        DeflectBulletType: 2
                    }
                ]
            };

            const npcHelper = {
                GetName: () => "BP_Monster_HuaShan_NpcHelper_White_XiGu_03_C_2147475065",
                GetClass: () => ({ GetName: () => "BP_Monster_HuaShan_NpcHelper_White_XiGu_03_C" }),
                ActorLocation: { X: 180, Y: 0, Z: 0 },
                AbilitySystemComponent: {
                    GetName: () => "HelperASC",
                    GetClass: () => ({ GetName: () => "AbilitySystemComponent" }),
                    ActivatableAbilities: {
                        Items: [{
                            ActiveCount: 1,
                            NonReplicatedInstances: [{
                                GetName: () => "GA_Helper_Blue_C_0",
                                GetClass: () => ({ GetName: () => "GA_Helper_Blue_C" }),
                                GetPlayTimelineTask: () => ({ CurrentTime: 0.72, Timeline: blueTl })
                            }]
                        }]
                    }
                }
            };

            assert.strictEqual(scanner.isFriendlyNpc(npcHelper, env.playerChar), true);
            env.actorsInWorld.push(env.playerChar, npcHelper);
            assert.strictEqual(scanner.scanForTrigger(env.worldObj, env.playerChar, cfg, 190000, false), null);

            // Real hostile monster with the same blue attack still triggers cleanly
            const realHostile = {
                GetName: () => "BP_Monster_HuaShan_Disciple_C_1",
                GetClass: () => ({ GetName: () => "BP_Monster_HuaShan_Disciple_C" }),
                ActorLocation: { X: 200, Y: 0, Z: 0 },
                AbilitySystemComponent: {
                    GetName: () => "EnemyASC",
                    GetClass: () => ({ GetName: () => "AbilitySystemComponent" }),
                    ActivatableAbilities: {
                        Items: [{
                            ActiveCount: 1,
                            NonReplicatedInstances: [{
                                GetName: () => "GA_Enemy_Blue_C_0",
                                GetClass: () => ({ GetName: () => "GA_Enemy_Blue_C" }),
                                GetPlayTimelineTask: () => ({ CurrentTime: 0.72, Timeline: blueTl })
                            }]
                        }]
                    }
                }
            };
            assert.strictEqual(scanner.isFriendlyNpc(realHostile, env.playerChar), false);
            env.actorsInWorld.push(realHostile);
            // Past 1000ms enemy rescan interval
            const hit = scanner.scanForTrigger(env.worldObj, env.playerChar, cfg, 191100, false);
            assert.ok(hit && hit.color === "blue");
            env.actorsInWorld.length = 0;
        });

        // 41. GATING: Defense & Scanner hot-path throttling (zero idle polls, cached combatConfigs & timelines)
        test("41. [Gating] Defense has zero idle DeflectComponent/combatConfig polls & Scanner caches timeline specs", () => {
            const origGetAllObjects = env.UE.GameplayStatics.GetAllObjectsOfClass;
            const origGetComp = env.playerChar.GetComponentByClass;
            let getAllObjectsCalls = 0;
            let deflectFramePollCalls = 0;
            let timelineInspectCount = 0;

            env.UE.GameplayStatics.GetAllObjectsOfClass = (cls, ref) => {
                getAllObjectsCalls += 1;
                return origGetAllObjects(cls, ref);
            };
            const spyingDeflectComp = {
                GetName: () => "SpyDeflectComp",
                GetClass: () => ({ GetName: () => "DeflectComponent" }),
                GetNearestValidReceivedFrame: () => {
                    deflectFramePollCalls += 1;
                    return -1;
                }
            };
            env.playerChar.GetComponentByClass = (cls) => {
                if (cls === "DeflectComponent") return spyingDeflectComp;
                return origGetComp(cls);
            };

            try {
                env.waitEventListeners.length = 0;
                const def = defenseMod.createDefenseManager(null);
                const cfg = Object.assign(configMod.createDefaults(), {
                    ParryWindow: "Always",
                    EvadeWindow: "2",
                    PerfectEvadeAssist: true
                });

                // Simulate 30 idle 16ms frames without dodge event: ZERO DeflectComponent polls, <=1 GetAllObjectsOfClass
                for (let i = 0; i < 30; i++) {
                    def.tick(env.playerChar, cfg, false, 200000 + i * 16, env.worldObj);
                }
                assert.strictEqual(deflectFramePollCalls, 0);
                assert.ok(getAllObjectsCalls <= 1);
                def.restoreAll(env.playerChar);

                // Scanner caches compiled timeline specs for named timelines
                const scanner = scannerMod.createEnemyScanner(null);
                const cachedTl = {
                    GetName: () => "TL_Cached_Perf",
                    Actions: [
                        {
                            GetClass: () => { timelineInspectCount += 1; return { GetName: () => "LGAAction_DurationBulletWithDeflect" }; },
                            StartTime: 0.90,
                            Duration: 0.10,
                            DeflectBulletType: 3
                        }
                    ]
                };
                const task = {
                    GetName: () => "Task_Perf",
                    GetClass: () => ({ GetName: () => "AbilityTask" }),
                    CurrentTime: 0.50,
                    Timeline: cachedTl
                };
                env.actorsInWorld.length = 0;
                env.actorsInWorld.push({
                    GetName: () => "Boss_Perf",
                    GetClass: () => ({ GetName: () => "BP_Monster_Perf_C" }),
                    ActorLocation: { X: 200, Y: 0, Z: 0 },
                    AbilitySystemComponent: {
                        GetName: () => "PerfASC",
                        GetClass: () => ({ GetName: () => "AbilitySystemComponent" }),
                        ActivatableAbilities: {
                            Items: [{
                                ActiveCount: 1,
                                NonReplicatedInstances: [{
                                    GetName: () => "GA_Perf_C_0",
                                    GetClass: () => ({ GetName: () => "GA_Perf_C" }),
                                    GetPlayTimelineTask: () => task
                                }]
                            }]
                        }
                    }
                });

                scanner.scanForTrigger(env.worldObj, env.playerChar, cfg, 210000, false);
                const afterFirstTick = timelineInspectCount;
                assert.ok(afterFirstTick >= 1);
                for (let i = 1; i < 10; i++) {
                    scanner.scanForTrigger(env.worldObj, env.playerChar, cfg, 210000 + i * 16, false);
                }
                assert.strictEqual(timelineInspectCount, afterFirstTick);
                env.actorsInWorld.length = 0;
            } finally {
                env.UE.GameplayStatics.GetAllObjectsOfClass = origGetAllObjects;
                env.playerChar.GetComponentByClass = origGetComp;
            }
        });

        // 42. GATING: Zero periodic disk reads when PBZModsMenu registered & zero GetClass() on idle abilities
        test("42. [Gating] Zero periodic disk polling when menu registered & zero GetClass on idle enemy abilities", () => {
            const origLoadStr = env.UE.EasyCsv.LoadStringFromLocalFile;
            const origMenu = globalThis.PBZModsMenu;
            const origDateNow = Date.now;
            let loadCalls = 0;
            let fakeNow = origDateNow();
            Date.now = () => fakeNow;
            env.UE.EasyCsv.LoadStringFromLocalFile = (p, ref) => {
                loadCalls += 1;
                return origLoadStr(p, ref);
            };
            globalThis.PBZModsMenu = {
                register: () => ({ ok: true }),
                unregister: () => {}
            };

            try {
                const rt = mainMod.createRuntime();
                rt.start(); // loads disk once on boot & registers menu
                const loadsAfterStart = loadCalls;
                assert.strictEqual(rt.getModules().menu.isRegistered(), true);

                env.setGameTime(60.0);
                rt.step(); // world baseline
                for (let i = 1; i <= 5; i++) {
                    fakeNow += 20000; // exceed 15s polling interval every step
                    rt.step();
                }
                assert.strictEqual(loadCalls, loadsAfterStart);
                rt.stop();

                // Verify O(1) zero-GetClass skip for active non-timeline enemy abilities
                const scanner = scannerMod.createEnemyScanner(null);
                let passiveGetClassCalls = 0;
                env.actorsInWorld.length = 0;
                env.actorsInWorld.push({
                    GetName: () => "Boss_IdleAb",
                    GetClass: () => ({ GetName: () => "BP_Monster_Idle_C" }),
                    ActorLocation: { X: 200, Y: 0, Z: 0 },
                    AbilitySystemComponent: {
                        GetName: () => "IdleASC",
                        GetClass: () => ({ GetName: () => "AbilitySystemComponent" }),
                        ActivatableAbilities: {
                            Items: [{
                                ActiveCount: 1,
                                NonReplicatedInstances: [{
                                    GetName: () => "GA_PassiveBuff_C_0",
                                    GetClass: () => { passiveGetClassCalls += 1; return { GetName: () => "GA_PassiveBuff_C" }; },
                                    GetPlayTimelineTask: () => null
                                }]
                            }]
                        }
                    }
                });

                for (let i = 0; i < 10; i++) {
                    scanner.scanForTrigger(env.worldObj, env.playerChar, configMod.createDefaults(), 220000 + i * 16, false);
                }
                assert.strictEqual(passiveGetClassCalls, 0);
                env.actorsInWorld.length = 0;
            } finally {
                Date.now = origDateNow;
                env.UE.EasyCsv.LoadStringFromLocalFile = origLoadStr;
                globalThis.PBZModsMenu = origMenu;
            }
        });

        // 43. GATING: Scanner prefers zero-copy GetRef() on ActivatableAbilities.Items & exposes getHostileCount()
        test("43. [Gating] Scanner prefers zero-copy GetRef() on ActivatableAbilities.Items & tracks getHostileCount()", () => {
            const scanner = scannerMod.createEnemyScanner(null);
            const cfg = configMod.createDefaults();
            let deepCopyGetCalls = 0;
            let zeroCopyGetRefCalls = 0;

            const specs = [{
                ActiveCount: 1,
                NonReplicatedInstances: [{
                    GetName: () => "GA_Boss_ZeroCopy_C_0",
                    GetClass: () => ({ GetName: () => "GA_Boss_ZeroCopy_C" }),
                    GetPlayTimelineTask: () => ({
                        CurrentTime: 0.98,
                        Timeline: {
                            GetName: () => "TL_ZeroCopy",
                            Actions: [{
                                GetClass: () => ({ GetName: () => "LGAAction_DurationBulletWithDeflect" }),
                                StartTime: 1.00,
                                Duration: 0.15,
                                DeflectBulletType: 4
                            }]
                        }
                    })
                }]
            }];

            env.actorsInWorld.length = 0;
            env.actorsInWorld.push({
                GetName: () => "Boss_ZeroCopy",
                GetClass: () => ({ GetName: () => "BP_Monster_Boss_ZeroCopy_C" }),
                ActorLocation: { X: 200, Y: 0, Z: 0 },
                AbilitySystemComponent: {
                    GetName: () => "ZeroCopyASC",
                    GetClass: () => ({ GetName: () => "AbilitySystemComponent" }),
                    ActivatableAbilities: {
                        Items: {
                            Num: () => specs.length,
                            Get: (i) => { deepCopyGetCalls += 1; return specs[i]; },
                            GetRef: (i) => { zeroCopyGetRefCalls += 1; return specs[i]; }
                        }
                    }
                }
            });

            const hit = scanner.scanForTrigger(env.worldObj, env.playerChar, cfg, 230000, false);
            assert.ok(hit && hit.color === "dark");
            assert.strictEqual(scanner.getHostileCount(), 1);
            assert.strictEqual(deepCopyGetCalls, 0);
            assert.strictEqual(zeroCopyGetRefCalls, 1);
            env.actorsInWorld.length = 0;
        });

        // 44. GATING: Steady-state idle ticks avoid per-tick GetPathName/GetName allocations on unchanged world & player
        test("44. [Gating] Steady-state idle ticks avoid per-tick GetPathName/GetName on unchanged world & player", () => {
            const origWorldGetName = env.worldObj.GetName;
            const origPlayerGetName = env.playerChar.GetName;
            const origGetPathName = env.UE.KismetSystemLibrary.GetPathName;
            const origGetPlayerChar = env.UE.GameplayStatics.GetPlayerCharacter;
            const origDateNow = Date.now;

            let worldNameCalls = 0;
            let playerNameCalls = 0;
            let pathNameCalls = 0;
            let fakeNow = 500000;

            Date.now = () => fakeNow;
            env.worldObj.GetName = () => {
                worldNameCalls += 1;
                return origWorldGetName();
            };
            env.playerChar.GetName = () => {
                playerNameCalls += 1;
                return origPlayerGetName();
            };
            env.UE.KismetSystemLibrary.GetPathName = (obj) => {
                pathNameCalls += 1;
                if (obj === env.worldObj) return "/Game/Maps/B02/PBZ_Xigu_WP.PBZ_Xigu_WP";
                if (obj === env.playerChar) return "/Game/Maps/B02/PBZ_Xigu_WP.PBZ_Xigu_WP:PersistentLevel.BP_Renewal_Hun_C_0";
                return origGetPathName ? origGetPathName(obj) : (typeof obj.GetName === "function" ? obj.GetName() : "");
            };

            try {
                env.setGameTime(80.0);
                const rt = mainMod.createRuntime();
                rt.start();
                rt.step(); // world-changed init
                fakeNow += 16;
                rt.step(); // establish initial lastPlayer & defense baseline

                worldNameCalls = 0;
                playerNameCalls = 0;
                pathNameCalls = 0;

                // 10 consecutive ticks (~160ms total, < 1000ms identity recheck) on unchanged world & player
                for (let i = 0; i < 10; i++) {
                    fakeNow += 16;
                    rt.step();
                }

                assert.strictEqual(pathNameCalls, 0);
                assert.strictEqual(worldNameCalls, 0);
                assert.strictEqual(playerNameCalls, 0);

                // Swapping to a new player object still triggers rebuild detection immediately on next tick
                env.logs.length = 0;
                const rebuiltPlayer = Object.assign({}, env.playerChar, {
                    GetName: () => "PBZCharacter_Player_Respawned"
                });
                env.UE.GameplayStatics.GetPlayerCharacter = () => rebuiltPlayer;
                fakeNow += 16;
                rt.step();
                rt.getModules().logger.flushNow();

                assert.ok(env.logs.some((line) => line.includes("[PLAYER] Player actor rebuilt")));
                rt.stop();
            } finally {
                Date.now = origDateNow;
                env.worldObj.GetName = origWorldGetName;
                env.playerChar.GetName = origPlayerGetName;
                env.UE.GameplayStatics.GetPlayerCharacter = origGetPlayerChar;
                if (origGetPathName === undefined) {
                    delete env.UE.KismetSystemLibrary.GetPathName;
                } else {
                    env.UE.KismetSystemLibrary.GetPathName = origGetPathName;
                }
            }
        });

        for (const line of results) console.log(line);
        env.restoreConsole();
        console.log(results.join("\n"));
        console.log("ALL_TESTS_PASSED (" + passed + "/" + passed + ")");
    } catch (err) {
        env.restoreConsole();
        console.error(results.join("\n"));
        console.error(err);
        process.exit(1);
    }
}

runSuite();
