"use strict";

/**
 * Comprehensive Mock-UE Test Suite for PBZReflexQTE.
 * Verifies every module, PBZModsMenu descriptor compliance, invariants,
 * world/reload recovery, native SlomoWorldSubsystem control, switch-counter
 * invulnerability repair, and clean teardown on stop().
 */

const assert = require("assert");
const path = require("path");

const MOD_ROOT = path.resolve(__dirname, "..", "ProjectPBZ", "Content", "JavaScript", "PBZModsMenu", "Mods", "PBZReflexQTE");

// Prevent main.js from auto-booting on require
globalThis.__PBZReflexTestAutoBoot = false;

// Mock UE5 + Puerts harness
function createMockEnv() {
    const files = Object.create(null);
    const logs = [];
    const worldSlomos = new Map();
    let globalDilation = 1.0;

    function createNameObj(name, clsName) {
        return {
            Name: name,
            Class: { GetName: () => clsName },
            GetName: () => name,
            GetClass: () => ({ GetName: () => clsName })
        };
    }

    const SlomoSubsystem = {
        GetName: () => "SlomoWorldSubsystem_0",
        GetClass: () => ({ GetName: () => "SlomoWorldSubsystem" }),
        ApplySlomo: (token, rate) => {
            worldSlomos.set(token, rate);
            let minRate = 1.0;
            for (const v of worldSlomos.values()) {
                if (v < minRate) minRate = v;
            }
            globalDilation = minRate;
        },
        RemoveSlomo: (token) => {
            worldSlomos.delete(token);
            let minRate = 1.0;
            for (const v of worldSlomos.values()) {
                if (v < minRate) minRate = v;
            }
            globalDilation = minRate;
        }
    };

    const downKeys = new Set();
    const playerTags = new Set();
    const looseTags = new Set();
    const triggeredExternal = [];
    const actorsInWorld = [];
    let currentTimeSec = 10.0;

    const playerAbilities = [];
    const playerAsc = {
        GetName: () => "PlayerASC",
        GetClass: () => ({ GetName: () => "AbilitySystemComponent" }),
        GetActivatableAbilities: () => playerAbilities,
        HasMatchingGameplayTag: (tag) => playerTags.has(tag && tag.TagName) || looseTags.has(tag && tag.TagName),
        AddLooseGameplayTag: (tag) => looseTags.add(tag.TagName),
        RemoveLooseGameplayTag: (tag) => looseTags.delete(tag.TagName),
        TryActivateExternalActionAbilityInterruptLowerByTag: (tag, ia, prio) => {
            triggeredExternal.push({ tag: tag && tag.TagName, ia, prio });
            return true;
        }
    };

    const playerChar = {
        ...createNameObj("PBZCharacter_Player", "PBZ_Hun_Character_C"),
        bIsPlayerControlled: true,
        TeamId: 1,
        ActorLocation: { X: 0, Y: 0, Z: 0 },
        IA_Dodge: { Name: "IA_Dodge" },
        GetAbilitySystemComponent: () => playerAsc,
        GetDistanceTo: (other) => {
            const loc = other.ActorLocation || { X: 0, Y: 0, Z: 0 };
            return Math.sqrt(loc.X * loc.X + loc.Y * loc.Y + loc.Z * loc.Z);
        }
    };

    const pc = {
        ...createNameObj("PBZPlayerController_0", "PBZPlayerController"),
        IsInputKeyDown: (k) => downKeys.has(k && k.KeyName),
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

    const spawnedWidgets = [];

    class MockUserWidget {
        constructor() {
            this.Visibility = 3;
            this.InViewport = false;
            this.WidgetTree = { RootWidget: null };
        }
        GetName() { return "EdgeWidget"; }
        GetClass() { return { GetName: () => "UserWidget" }; }
        SetVisibility(v) { this.Visibility = v; }
        AddToViewport() { this.InViewport = true; spawnedWidgets.push(this); }
        RemoveFromParent() { this.InViewport = false; }
    }

    class MockCanvasPanel {
        constructor() { this.children = []; }
        GetName() { return "Canvas"; }
        GetClass() { return { GetName: () => "CanvasPanel" }; }
        AddChildToCanvas(child) {
            const slot = {
                child,
                anchors: null,
                offsets: null,
                zOrder: 0,
                SetAnchors(a) { this.anchors = a; },
                SetOffsets(o) { this.offsets = o; },
                SetZOrder(z) { this.zOrder = z; }
            };
            this.children.push(slot);
            return slot;
        }
    }

    class MockBorder {
        constructor() { this.BrushColor = null; }
        GetName() { return "BorderStrip"; }
        GetClass() { return { GetName: () => "Border" }; }
        SetBrushColor(c) { this.BrushColor = c; }
    }

    const rawUE = {
        KismetSystemLibrary: {
            IsValid: (o) => !!o && o.__invalid !== true,
            GetProjectContentDirectory: () => "C:/PBZ/ProjectPBZ/Content/",
            GetProjectSavedDirectory: () => "C:/Saved/",
            ConvertToAbsolutePath: (p) => p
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
            GetTimeSeconds: () => currentTimeSec,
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
        Character: {
            StaticClass: () => "Character"
        },
        Object: {
            StaticClass: () => "Object"
        },
        GE_PerfectDash_C: {
            GetDefaultObject: () => perfectDashCdo
        },
        UserWidget: MockUserWidget,
        CanvasPanel: MockCanvasPanel,
        Border: MockBorder,
        NewObject: (cls) => new cls()
    };

    // Strict Puerts Proxy: accessing any unknown UE.<Prop> throws exactly like Puerts UE5!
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
        UE,
        files,
        logs,
        worldSlomos,
        downKeys,
        playerTags,
        looseTags,
        triggeredExternal,
        actorsInWorld,
        playerAbilities,
        playerChar,
        pc,
        worldObj,
        combatConfig,
        perfectDashCdo,
        spawnedWidgets,
        getGlobalDilation: () => globalDilation,
        setGlobalDilation: (v) => { globalDilation = v; },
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
        test("1. Config schema defaults & INI roundtrip", () => {
            const defs = configMod.createDefaults();
            assert.strictEqual(defs.RedRate, "0.5");
            assert.strictEqual(defs.DarkLeadMs, 30);
            assert.strictEqual(defs.StandardLeadMs, 150);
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
                InstantRelease: "false"
            });
            assert.strictEqual(norm.RedProb, 100);
            assert.strictEqual(norm.DarkLeadMs, 0);
            assert.strictEqual(norm.MinSlowMs, 2000);
            assert.strictEqual(norm.ParryWindow, "2");
            assert.strictEqual(norm.InstantRelease, false);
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
            assert.ok(Object.prototype.hasOwnProperty.call(env.files, "C:/Saved/PBZModsMenu/Settings/PBZReflexQTE.ini"));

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
                    if (s.suffix) {
                        assert.ok(s.suffix.length <= 8 && !/[<>]/.test(s.suffix));
                    }
                } else if (s.type === "toggle") {
                    assert.strictEqual(typeof s.default, "boolean");
                }
            }
        });

        // 4. Native SlomoWorldSubsystem control + token release
        test("4. SlomoWorldSubsystem ApplySlomo & clean RemoveSlomo release", () => {
            const ctrl = slomoMod.createSlomoController(null);
            ctrl.start(env.worldObj, 0.5, 800, "red", 1000);
            assert.strictEqual(ctrl.isActive(), true);
            assert.strictEqual(env.worldSlomos.get("PBZReflexQTE.Slow"), 0.5);
            assert.strictEqual(env.getGlobalDilation(), 0.5);

            // Maintains during duration
            assert.strictEqual(ctrl.maintain(env.worldObj, 1400), true);
            // Auto releases past timeout
            assert.strictEqual(ctrl.maintain(env.worldObj, 1850), false);
            assert.strictEqual(ctrl.isActive(), false);
            assert.strictEqual(env.worldSlomos.has("PBZReflexQTE.Slow"), false);
            assert.strictEqual(env.getGlobalDilation(), 1.0);
        });

        // 5. Preserve slower game-owned time dilation
        test("5. Slomo respects slower game-owned time dilation", () => {
            env.setGlobalDilation(0.25);
            const ctrl = slomoMod.createSlomoController(null);
            ctrl.start(env.worldObj, 0.6, 800, "dark", 2000);
            assert.strictEqual(ctrl.getRate(), 0.25);
            ctrl.release(env.worldObj, "test");
        });

        // 6. Scanner detects red/blue/dark attacks and honors glow + DarkLeadMs=30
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

            // At elapsed 0.90s with DarkLeadMs=30 (triggerAt=0.97s), MUST NOT trigger too early!
            let hit = scanner.scanForTrigger(env.worldObj, env.playerChar, cfg, 5000);
            assert.strictEqual(hit, null);

            // At elapsed 0.98s (>= 0.97s), dark slow-mo triggers cleanly
            darkTimeline.CurrentTime = 0.98;
            hit = scanner.scanForTrigger(env.worldObj, env.playerChar, cfg, 5100);
            assert.ok(hit && hit.color === "dark");
            assert.strictEqual(hit.rate, 0.5);
        });

        // 7. Scanner respects late warning particle (never slow before glow starts)
        test("7. Scanner clamps trigger time to warning glow appearance", () => {
            const scanner = scannerMod.createEnemyScanner(null);
            const cfg = configMod.createDefaults();
            cfg.DarkLeadMs = 200; // would want 0.80s, but glow starts at 0.92s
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
            const enemy = {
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
            };
            env.actorsInWorld.push(enemy);
            assert.strictEqual(scanner.scanForTrigger(env.worldObj, env.playerChar, cfg, 6000), null);
            tl.CurrentTime = 0.93;
            const res = scanner.scanForTrigger(env.worldObj, env.playerChar, cfg, 6050);
            assert.ok(res && res.color === "dark");
        });

        // 8. Ally / Friendly NPC filtering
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
            const companion = {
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
            };
            env.actorsInWorld.push(companion);
            assert.strictEqual(scanner.scanForTrigger(env.worldObj, env.playerChar, cfg, 7000), null);
        });

        // 9. Early exit Channel 1: edge-triggered keys ignore pre-held keys
        test("9. EarlyExit ignores pre-held keys and triggers on fresh input edge", () => {
            const qteExit = exitMod.createEarlyExitMonitor(null);
            const cfg = configMod.createDefaults();
            env.downKeys.clear();
            env.downKeys.add("LeftShift"); // Held before slow-mo began
            qteExit.captureBaseline(env.pc, env.playerChar, "Smart");

            assert.strictEqual(qteExit.checkReleaseTrigger(env.pc, env.playerChar, cfg), null);
            env.downKeys.add("RightMouseButton");
            const trig = qteExit.checkReleaseTrigger(env.pc, env.playerChar, cfg);
            assert.strictEqual(trig, "input:RightMouseButton");
            env.downKeys.clear();
        });

        // 10. Early exit Channel 2: GAS _SWT activation exits slow-mo cleanly
        test("10. EarlyExit Smart mode releases on player *_SWT* GAS activation", () => {
            const qteExit = exitMod.createEarlyExitMonitor(null);
            const cfg = configMod.createDefaults();
            env.playerAbilities.length = 0;
            qteExit.captureBaseline(env.pc, env.playerChar, "Smart");

            env.playerAbilities.push({
                ActiveCount: 1,
                PrimaryInstance: {
                    GetName: () => "GA_Hun_HeiMoShang_SWT_C_0",
                    GetClass: () => ({ GetName: () => "GA_Hun_HeiMoShang_SWT_C" })
                }
            });
            const trig = qteExit.checkReleaseTrigger(env.pc, env.playerChar, cfg);
            assert.ok(trig && trig.startsWith("ability:"));
            env.playerAbilities.length = 0;
        });

        // 11. KeysOnly ignores GAS activation
        test("11. EarlyExit KeysOnly ignores GAS ability channel", () => {
            const qteExit = exitMod.createEarlyExitMonitor(null);
            const cfg = Object.assign(configMod.createDefaults(), { ReleasePolicy: "KeysOnly" });
            env.playerAbilities.length = 0;
            qteExit.captureBaseline(env.pc, env.playerChar, "KeysOnly");
            env.playerAbilities.push({
                ActiveCount: 1,
                PrimaryInstance: {
                    GetName: () => "GA_Hun_Deflect_C_0",
                    GetClass: () => ({ GetName: () => "GA_Hun_Deflect_C" })
                }
            });
            assert.strictEqual(qteExit.checkReleaseTrigger(env.pc, env.playerChar, cfg), null);
            env.playerAbilities.length = 0;
        });

        // 12. 3-Layer Edge FX widget lifecycle
        test("12. EdgeFX renders 3 layers x 4 edges without text widgets and cleans up", () => {
            const fx = edgeMod.createEdgeFxController(null);
            assert.strictEqual(fx.show(env.pc, "dark", true, 1.0), true);
            assert.strictEqual(fx.isVisible(), true);
            assert.strictEqual(fx.getLayerCount(), 3);
            assert.strictEqual(env.spawnedWidgets.length, 1);
            assert.strictEqual(env.spawnedWidgets[0].WidgetTree.RootWidget.children.length, 12);
            fx.hide();
            assert.strictEqual(fx.isVisible(), false);
            fx.destroyOverlay();
            assert.strictEqual(env.spawnedWidgets[0].InViewport, false);
        });

        // 13. Defense windows scaling, 3-level struct write-back, and Always tag
        test("13. Defense scales parry frames, GE_PerfectDash 3-level struct, spam cooldown & restores", () => {
            const def = defenseMod.createDefenseManager(null);
            const cfg = configMod.createDefaults();
            cfg.ParryWindow = "2";
            cfg.EvadeWindow = "3";
            cfg.SpamGuardCd = "Off";

            def.tick(env.playerChar, cfg, false, 10000);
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
            def.tick(env.playerChar, cfg, true, 20000);
            assert.strictEqual(env.combatConfig["Deflect Perfect Window Frames"], 20);
            // Still inside 1200ms grace
            def.tick(env.playerChar, cfg, false, 20800);
            assert.strictEqual(env.combatConfig["Deflect Perfect Window Frames"], 20);
            // Past 1200ms grace -> restored to stock 10
            def.tick(env.playerChar, cfg, false, 21300);
            assert.strictEqual(env.combatConfig["Deflect Perfect Window Frames"], 10);
            def.restoreAll(env.playerChar);
        });

        // 15. PerfectDodge bridge never interrupts active *_SWT* or *GuardPoint*
        test("15. PerfectEvadeAssist never interrupts *_SWT* or *GuardPoint*", () => {
            const def = defenseMod.createDefenseManager(null);
            env.triggeredExternal.length = 0;
            env.playerTags.add("GameplayEvent.Ability.Action.Deflect.Frame.Dodge.Defender");
            env.playerTags.add("Buff.PerfectDash");

            // While _SWT is active -> MUST block bridge
            env.playerAbilities.length = 0;
            env.playerAbilities.push({
                ActiveCount: 1,
                PrimaryInstance: { GetName: () => "GA_Hun_BaiYing_SWT_Power_C_0", GetClass: () => ({ GetName: () => "GA_Hun_BaiYing_SWT_Power_C" }) }
            });
            assert.strictEqual(def.checkPerfectEvadeBridge(env.playerChar, 30000, true), false);
            assert.strictEqual(env.triggeredExternal.length, 0);

            // Once _SWT ends -> safe to bridge
            env.playerAbilities.length = 0;
            assert.strictEqual(def.checkPerfectEvadeBridge(env.playerChar, 30200, true), true);
            assert.strictEqual(env.triggeredExternal.length, 1);
            assert.strictEqual(env.triggeredExternal[0].tag, "Ability.Action.Hun.PerfectDodge");
            env.playerTags.clear();
        });

        // 16. SwitchCounterInvuln: gap bridging + SpecialPerform coverage + STRICT invariants
        test("16. SwitchCounterInvuln repairs <60ms gap & perform invuln without touching startup GP or InSpecialPerform", () => {
            const sw = switchMod.createSwitchInvulnManager(null);

            const startupInvuln = {
                GetClass: () => ({ GetName: () => "GAA_DodgeInvulnerable_C" }),
                StartTime: 0.000,
                Duration: 0.396
            };
            const startupTag = {
                GetClass: () => ({ GetName: () => "LGAAction_GameplayTags" }),
                StartTime: 0.000,
                Duration: 0.396
            };
            const performInvuln = {
                GetClass: () => ({ GetName: () => "GAA_DodgeInvulnerable_C" }),
                StartTime: 0.414,
                Duration: 1.500
            };
            const performTag = {
                GetClass: () => ({ GetName: () => "LGAAction_GameplayTags" }),
                StartTime: 0.414,
                Duration: 1.500
            };
            const specialPerform = {
                GetClass: () => ({ GetName: () => "GAA_InSpecialPerform_C" }),
                StartTime: 0.414,
                Duration: 1.200
            };

            const swtTimeline = {
                GetName: () => "TL_HeiMoShang_SWT",
                SequenceLength: 3.150,
                Actions: [startupInvuln, startupTag, performInvuln, performTag, specialPerform]
            };

            const ability = {
                GetName: () => "GA_Hun_HeiMoShang_SWT_C_0",
                GetClass: () => ({ GetName: () => "GA_Hun_HeiMoShang_SWT_C" }),
                Timeline: swtTimeline
            };

            env.playerAbilities.length = 0;
            env.playerAbilities.push({ ActiveCount: 0, PrimaryInstance: ability });

            sw.tick(env.playerChar, true, 40000);

            // Invariant 1: Startup gap bridged from 0.396s -> 0.414s (18ms fill), NOT stretched to 3.15s
            assert.ok(Math.abs(startupInvuln.Duration - 0.414) < 0.001);
            // Invariant 2: Startup tag untouched
            assert.ok(Math.abs(startupTag.Duration - 0.396) < 0.001);
            // Invariant 3: GAA_InSpecialPerform_C untouched
            assert.ok(Math.abs(specialPerform.Duration - 1.200) < 0.001);
            // Invariant 4: Perform-phase invuln + paired tag extended to montage end (3.150 - 0.414 = 2.736s)
            assert.ok(Math.abs((performInvuln.StartTime + performInvuln.Duration) - 3.150) < 0.001);
            assert.ok(Math.abs((performTag.StartTime + performTag.Duration) - 3.150) < 0.001);

            // Disable restores all exact baseline durations
            sw.tick(env.playerChar, false, 40600);
            assert.ok(Math.abs(startupInvuln.Duration - 0.396) < 0.001);
            assert.ok(Math.abs(performInvuln.Duration - 1.500) < 0.001);
            assert.ok(Math.abs(performTag.Duration - 1.500) < 0.001);
            env.playerAbilities.length = 0;
        });

        // 17. SwitchCounterInvuln ignores >=60ms intentional gaps between separate windows
        test("17. SwitchCounterInvuln does NOT bridge gaps >= 60ms", () => {
            const sw = switchMod.createSwitchInvulnManager(null);
            const first = {
                GetClass: () => ({ GetName: () => "GAA_DodgeInvulnerable_C" }),
                StartTime: 0.0,
                Duration: 0.30
            };
            const second = {
                GetClass: () => ({ GetName: () => "GAA_DodgeInvulnerable_C" }),
                StartTime: 0.45, // 150ms gap
                Duration: 0.40
            };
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

            // Trigger slow-mo via orchestrator step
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
            rt.step(); // Initializes world baseline
            rt.step(); // Scans active attack
            assert.strictEqual(mods.slomo.isActive(), true);

            // Simulate same-map save reload (game time jumps backwards, enemy state resets)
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

        // 20. Strict Puerts Proxy + real UE5 ActivatableAbilities.Items / NonReplicatedInstances
        test("20. Strict Puerts UE Proxy never throws on missing types & parses GAS ActivatableAbilities.Items", () => {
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

            // Also verify NonReplicatedInstances on player ActivatableAbilities.Items for switch_invuln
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
            assert.ok(Math.abs(invStart.Duration - 0.414) < 0.001);
            assert.ok(Math.abs((invPerf.StartTime + invPerf.Duration) - 2.5) < 0.001);
            sw.restoreAll();
            env.actorsInWorld.length = 0;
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
