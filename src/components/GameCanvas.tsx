import React, { useEffect, useRef, useState } from 'react';
import {
  Coins,
  Key,
  Zap,
  Pause,
  Play,
  RotateCcw,
  Maximize2,
  Minimize2,
  Smartphone,
  RotateCw,
  Palette,
} from 'lucide-react';
import { GameEngine } from '../engine/GameEngine';
import { HERO_CLASSES } from '../data/defaultLevels';
import { DIFFICULTY_CONFIGS, GameSettings, HandheldSkin, HeroClassType, LevelData, LevelStats, SKIN_CONFIGS, isSkinUnlocked } from '../types';
import { soundManager } from '../audio/SoundManager';
import { NintendoController } from './NintendoController';
import { DeviceType, getDeviceType, isMobileOrTabletDevice } from '../utils/device';

interface GameCanvasProps {
  level: LevelData;
  heroType: HeroClassType;
  settings: GameSettings;
  levelStats?: Record<string, LevelStats>;
  onLevelComplete: (time: number, score: number, coins: number) => void;
  onExitToMenu: () => void;
  onRestart: () => void;
  onSelectHero?: () => void;
  onUpdateSettings?: (newSettings: Partial<GameSettings>) => void;
  onOpenSkinsModal?: () => void;
}

export const GameCanvas: React.FC<GameCanvasProps> = ({
  level,
  heroType,
  settings,
  levelStats = {},
  onLevelComplete,
  onExitToMenu,
  onRestart,
  onSelectHero,
  onUpdateSettings,
  onOpenSkinsModal,
}) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const engineRef = useRef<GameEngine | null>(null);

  // Difficulty Config
  const diffConfig = DIFFICULTY_CONFIGS[settings.difficulty] || DIFFICULTY_CONFIGS.normal;
  const activeSkinConf = SKIN_CONFIGS[settings.handheldSkin || 'vibrant'] || SKIN_CONFIGS.vibrant;
  const initialMaxHp = Math.max(
    2,
    (HERO_CLASSES[heroType]?.maxHealth || 5) + diffConfig.healthBonus + (activeSkinConf.capability.healthBonus || 0)
  );

  // In-Game UI state
  const [health, setHealth] = useState(initialMaxHp);
  const [maxHealth, setMaxHealth] = useState(initialMaxHp);
  const [score, setScore] = useState(0);
  const [coins, setCoins] = useState(0);
  const [keys, setKeys] = useState(0);
  const [isPaused, setIsPaused] = useState(false);
  const [isGameOver, setIsGameOver] = useState(false);
  const [bossHp, setBossHp] = useState<{ current: number; max: number; name: string } | null>(null);
  const [combo, setCombo] = useState(0);
  const [specialCooldown, setSpecialCooldown] = useState(0);
  const [timerDisplay, setTimerDisplay] = useState('00:00.0');
  const [isFullscreen, setIsFullscreen] = useState(false);

  // Device & Orientation State
  const [windowWidth, setWindowWidth] = useState(typeof window !== 'undefined' ? window.innerWidth : 1024);
  const [windowHeight, setWindowHeight] = useState(typeof window !== 'undefined' ? window.innerHeight : 768);
  const [deviceType, setDeviceType] = useState<DeviceType>(() => getDeviceType());

  // Strict separation: On-screen touch controls ONLY on mobile & tablet, NEVER on laptops/desktops
  const showMobileControls = deviceType !== 'desktop';

  const [forcedOrientation, setForcedOrientation] = useState<'auto' | 'landscape' | 'portrait'>(
    settings.forceOrientation || 'auto'
  );

  const heroConfig = HERO_CLASSES[heroType] || HERO_CLASSES.knight;

  // Keep forcedOrientation synced with settings
  useEffect(() => {
    if (settings.forceOrientation) {
      setForcedOrientation(settings.forceOrientation);
    }
  }, [settings.forceOrientation]);

  // Synchronize device detection and window dimensions
  useEffect(() => {
    const detectDevice = () => {
      if (typeof window === 'undefined') return;
      setDeviceType(getDeviceType());
      setWindowWidth(window.innerWidth);
      setWindowHeight(window.innerHeight);
      setIsFullscreen(!!document.fullscreenElement);
    };

    detectDevice();
    window.addEventListener('resize', detectDevice);
    window.addEventListener('orientationchange', detectDevice);
    document.addEventListener('fullscreenchange', detectDevice);

    return () => {
      window.removeEventListener('resize', detectDevice);
      window.removeEventListener('orientationchange', detectDevice);
      document.removeEventListener('fullscreenchange', detectDevice);
    };
  }, []);

  const physicalIsLandscape = windowWidth > windowHeight;
  const effectiveIsLandscape =
    forcedOrientation === 'auto'
      ? physicalIsLandscape
      : forcedOrientation === 'landscape';

  // Virtual Landscape: ONLY on mobile/tablet when held vertically in portrait and landscape is chosen
  const needsVirtualLandscape = isMobileOrTabletDevice() && effectiveIsLandscape && !physicalIsLandscape;

  // Portrait handheld console mode applies only on mobile/tablet when not in landscape
  const isPortraitHandheld = showMobileControls && !effectiveIsLandscape && !needsVirtualLandscape;

  // Toggle Screen Orientation manually
  const handleToggleOrientation = async () => {
    soundManager.playCoin();
    const nextMode: 'landscape' | 'portrait' = effectiveIsLandscape ? 'portrait' : 'landscape';
    setForcedOrientation(nextMode);
    onUpdateSettings?.({ forceOrientation: nextMode });

    try {
      if (nextMode === 'landscape') {
        if (!document.fullscreenElement && containerRef.current?.requestFullscreen) {
          try {
            await containerRef.current.requestFullscreen();
          } catch (e) {}
        }
        if (screen.orientation && (screen.orientation as any).lock) {
          try {
            await (screen.orientation as any).lock('landscape');
          } catch (e) {}
        }
      } else {
        if (screen.orientation && (screen.orientation as any).lock) {
          try {
            await (screen.orientation as any).lock('portrait');
          } catch (e) {}
        }
      }
    } catch (e) {}
  };

  const toggleFullscreen = async () => {
    try {
      if (!document.fullscreenElement) {
        if (containerRef.current?.requestFullscreen) {
          await containerRef.current.requestFullscreen();
        } else if ((document.documentElement as any).requestFullscreen) {
          await (document.documentElement as any).requestFullscreen();
        }
      } else {
        if (document.exitFullscreen) {
          await document.exitFullscreen();
        }
      }
    } catch (e) {
      console.warn('Fullscreen error:', e);
    }
  };

  // Cycle Console Skin among unlocked skins
  const handleCycleSkin = () => {
    soundManager.playCoin();
    const skins: HandheldSkin[] = ['vibrant', 'dmg_gameboy', 'nes_classic', 'snes', 'switch_neon'];
    const unlocked = skins.filter((s) => isSkinUnlocked(s, levelStats));
    if (unlocked.length <= 1) return;
    const currentIdx = unlocked.indexOf(settings.handheldSkin || 'vibrant');
    const nextSkin = unlocked[(currentIdx + 1) % unlocked.length];
    onUpdateSettings?.({ handheldSkin: nextSkin });
  };

  const handleTogglePause = () => {
    if (engineRef.current) {
      engineRef.current.isPaused = !isPaused;
      setIsPaused(!isPaused);
    }
  };

  const handleRestartStage = () => {
    soundManager.playCoin();
    setIsPaused(false);
    setIsGameOver(false);
    setScore(0);
    setCoins(0);
    setKeys(0);
    setSpecialCooldown(0);
    setCombo(0);
    setTimerDisplay('00:00.0');
    setBossHp(null);
    setHealth(initialMaxHp);
    setMaxHealth(initialMaxHp);

    if (engineRef.current) {
      engineRef.current.restartStage();
    } else {
      onRestart?.();
    }
  };

  const handleRespawn = () => {
    if (engineRef.current) {
      engineRef.current.resetToCheckpoint();
      setIsGameOver(false);
      setIsPaused(false);
    }
  };

  // Initialize Game Engine
  useEffect(() => {
    if (!canvasRef.current) return;

    const canvas = canvasRef.current;
    canvas.width = 480;
    canvas.height = 270;

    const engine = new GameEngine(
      canvas,
      level,
      heroType,
      settings.difficulty || 'normal',
      settings.handheldSkin || 'vibrant',
      {
        onLevelComplete: (time, finalScore, finalCoins) => {
          onLevelComplete(time, finalScore, finalCoins);
        },
        onGameOver: () => {
          setIsGameOver(true);
        },
        onScoreUpdate: (newScore, newCoins, newKeys) => {
          setScore(newScore);
          setCoins(newCoins);
          setKeys(newKeys);
        },
        onPlayerHurt: (currentHp, mHp) => {
          setHealth(currentHp);
          setMaxHealth(mHp);
        },
        onBossHealthUpdate: (current, max, name) => {
          setBossHp({ current, max, name });
        },
        onComboUpdate: (newCombo) => {
          setCombo(newCombo);
        },
      }
    );

    engineRef.current = engine;
    engine.start();

    // Keyboard handlers (PC Controls)
    const handleKeyDown = (e: KeyboardEvent) => {
      const code = e.code || '';
      const k = (e.key || '').toLowerCase();

      // Prevent scrolling on game control keys
      if (
        ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space', 'KeyZ', 'KeyX', 'KeyC', 'KeyV', 'KeyY', 'KeyA', 'KeyD', 'KeyW', 'KeyS'].includes(code) ||
        ['arrowup', 'arrowdown', 'arrowleft', 'arrowright', ' ', 'spacebar', 'z', 'x', 'c', 'v', 'y', 'a', 'd', 'w', 's'].includes(k)
      ) {
        e.preventDefault();
      }

      // Quick restart hotkey (R)
      if ((code === 'KeyR' || k === 'r') && !e.repeat) {
        handleRestartStage();
        return;
      }

      // Pause Hotkey (Escape or P)
      if ((code === 'Escape' || code === 'KeyP' || k === 'escape' || k === 'p') && !e.repeat) {
        handleTogglePause();
        return;
      }

      const activeEngine = engineRef.current || engine;
      if (!activeEngine) return;

      // Horizontal movement: A / D / Left / Right
      if (code === 'ArrowLeft' || code === 'KeyA' || k === 'arrowleft' || k === 'a') {
        activeEngine.keys.left = true;
      }
      if (code === 'ArrowRight' || code === 'KeyD' || k === 'arrowright' || k === 'd') {
        activeEngine.keys.right = true;
      }

      // Jump: Space / W / Up / Z
      if (
        code === 'ArrowUp' ||
        code === 'KeyW' ||
        code === 'Space' ||
        code === 'KeyZ' ||
        k === 'arrowup' ||
        k === 'w' ||
        k === ' ' ||
        k === 'spacebar' ||
        k === 'z'
      ) {
        activeEngine.keys.up = true;
        activeEngine.keys.jumpPressed = true;
      }

      // Down / Crouch: S / Down
      if (code === 'ArrowDown' || code === 'KeyS' || k === 'arrowdown' || k === 's') {
        activeEngine.keys.down = true;
      }

      // Attack / Slash: X / J
      if (code === 'KeyX' || code === 'KeyJ' || k === 'x' || k === 'j') {
        activeEngine.keys.attack = true;
      }

      // Special Ability / Dash: C / K / V / Y / Shift
      if (
        code === 'KeyC' ||
        code === 'KeyK' ||
        code === 'KeyV' ||
        code === 'KeyY' ||
        code === 'ShiftLeft' ||
        code === 'ShiftRight' ||
        k === 'c' ||
        k === 'k' ||
        k === 'v' ||
        k === 'y' ||
        k === 'shift'
      ) {
        activeEngine.keys.special = true;
      }
    };

    const handleKeyUp = (e: KeyboardEvent) => {
      const code = e.code || '';
      const k = (e.key || '').toLowerCase();
      const activeEngine = engineRef.current || engine;
      if (!activeEngine) return;

      if (code === 'ArrowLeft' || code === 'KeyA' || k === 'arrowleft' || k === 'a') {
        activeEngine.keys.left = false;
      }
      if (code === 'ArrowRight' || code === 'KeyD' || k === 'arrowright' || k === 'd') {
        activeEngine.keys.right = false;
      }
      if (
        code === 'ArrowUp' ||
        code === 'KeyW' ||
        code === 'Space' ||
        code === 'KeyZ' ||
        k === 'arrowup' ||
        k === 'w' ||
        k === ' ' ||
        k === 'spacebar' ||
        k === 'z'
      ) {
        activeEngine.keys.up = false;
      }
      if (code === 'ArrowDown' || code === 'KeyS' || k === 'arrowdown' || k === 's') {
        activeEngine.keys.down = false;
      }
      if (code === 'KeyX' || code === 'KeyJ' || k === 'x' || k === 'j') {
        activeEngine.keys.attack = false;
      }
      if (
        code === 'KeyC' ||
        code === 'KeyK' ||
        code === 'KeyV' ||
        code === 'KeyY' ||
        code === 'ShiftLeft' ||
        code === 'ShiftRight' ||
        k === 'c' ||
        k === 'k' ||
        k === 'v' ||
        k === 'y' ||
        k === 'shift'
      ) {
        activeEngine.keys.special = false;
      }
    };

    const handleWindowBlur = () => {
      const activeEngine = engineRef.current || engine;
      if (activeEngine) {
        activeEngine.keys = {
          left: false,
          right: false,
          up: false,
          down: false,
          attack: false,
          special: false,
          jumpPressed: false,
        };
      }
    };

    window.addEventListener('keydown', handleKeyDown, { capture: true });
    window.addEventListener('keyup', handleKeyUp, { capture: true });
    window.addEventListener('blur', handleWindowBlur);

    // Initial focus on canvas
    try {
      canvas.focus();
    } catch (e) {}

    // Timer sync loop for HUD
    const hudInterval = setInterval(() => {
      if (engineRef.current && !engineRef.current.isPaused) {
        const t = engineRef.current.levelTime;
        const mins = Math.floor(t / 60);
        const secs = Math.floor(t % 60);
        const ms = Math.floor((t * 10) % 10);
        setTimerDisplay(`${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}.${ms}`);
        setSpecialCooldown(Math.max(0, engineRef.current.player.specialCooldownTimer));
      }
    }, 100);

    return () => {
      window.removeEventListener('keydown', handleKeyDown, { capture: true } as any);
      window.removeEventListener('keyup', handleKeyUp, { capture: true } as any);
      window.removeEventListener('blur', handleWindowBlur);
      clearInterval(hudInterval);
      engine.stop();
    };
  }, [level, heroType, settings.difficulty, settings.handheldSkin]);

  // Color palette filter styles
  const getFilterStyle = () => {
    switch (settings.colorPalette) {
      case 'gameboy':
        return 'filter: sepia(1) hue-rotate(65deg) saturate(3) contrast(1.1);';
      case 'nes':
        return 'filter: contrast(1.2) saturate(1.3);';
      case 'cyberpunk':
        return 'filter: hue-rotate(290deg) saturate(1.8) contrast(1.15);';
      case 'monochrome':
        return 'filter: grayscale(1) contrast(1.3);';
      default:
        return '';
    }
  };

  // Virtual Landscape CSS transform when phone is held vertically in portrait
  const virtualLandscapeStyle: React.CSSProperties = needsVirtualLandscape
    ? {
        position: 'fixed',
        top: '50%',
        left: '50%',
        width: `${windowHeight}px`,
        height: `${windowWidth}px`,
        transform: 'translate(-50%, -50%) rotate(90deg)',
        transformOrigin: 'center center',
        zIndex: 40,
        maxWidth: 'none',
        maxHeight: 'none',
      }
    : {};

  return (
    <div
      ref={containerRef}
      style={virtualLandscapeStyle}
      className={`relative w-full h-full flex ${
        isPortraitHandheld ? 'flex-col' : 'flex-col items-center justify-center p-1 sm:p-3'
      } bg-[#0f0c29] overflow-hidden select-none font-sans`}
    >
      {/* Background Cyber Glow & Grid */}
      <div className="absolute inset-0 vibrant-grid opacity-20 pointer-events-none" />
      <div className="absolute top-10 right-10 w-48 h-48 bg-[#FF416C] rounded-full blur-[90px] opacity-15 pointer-events-none" />
      <div className="absolute bottom-10 left-10 w-60 h-60 bg-[#00B4DB] rounded-full blur-[100px] opacity-15 pointer-events-none" />

      {/* Mobile Portrait Top Bar */}
      {isPortraitHandheld && (
        <div className="w-full bg-[#141226]/80 backdrop-blur-md border-b border-white/15 px-3 py-1.5 flex items-center justify-between z-20 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <span className="font-pixel text-[9px] text-[#FFD700] tracking-wider font-bold whitespace-nowrap">
              PIXEL QUEST
            </span>
            <span className="text-white/30" aria-hidden="true">·</span>
            <span className="text-[11px] font-mono text-white/80 truncate tabular-nums">
              Stage {level.levelNumber || 1}
            </span>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <span
              className="px-2 py-0.5 rounded text-[8px] font-pixel font-bold uppercase border border-black shadow-sm whitespace-nowrap"
              style={{ backgroundColor: diffConfig.color, color: '#000000' }}
            >
              {diffConfig.badge}
            </span>

            <button
              onClick={handleToggleOrientation}
              className="min-w-[36px] min-h-[36px] flex items-center justify-center bg-white/10 hover:bg-white/20 border border-white/25 text-[#00FFD1] rounded-lg active:scale-95 transition-all"
              title="Switch to Landscape Mode"
              aria-label="Switch to Landscape Mode"
            >
              <Smartphone size={14} className="rotate-90" />
            </button>

            <button
              onClick={handleCycleSkin}
              className="min-w-[36px] min-h-[36px] flex items-center justify-center bg-white/10 hover:bg-white/20 border border-white/25 text-[#FFD700] rounded-lg active:scale-95 transition-all"
              title={`Skin: ${activeSkinConf.name}`}
              aria-label="Cycle Handheld Skin"
            >
              <Palette size={14} />
            </button>
          </div>
        </div>
      )}

      {/* ----------------------------------------------------
          CANVAS VIEWPORT
          On PC: pristine 16:9 box with keyboard controls
          On Mobile/Tablet: widescreen with translucent on-screen controls
          ---------------------------------------------------- */}
      <div
        className={`relative w-full ${
          isPortraitHandheld && settings.mobileControlMode === 'handheld'
            ? 'flex-none aspect-video border-b-2 border-white/20 bg-[#24243e] shadow-lg'
            : 'max-w-5xl aspect-video flex items-center justify-center rounded-2xl overflow-hidden shadow-[0_12px_36px_rgba(0,0,0,0.8)] border-2 sm:border-4 border-[#302b63] bg-[#24243e] max-h-[96vh]'
        }`}
      >
        <canvas
          ref={canvasRef}
          tabIndex={0}
          onClick={() => canvasRef.current?.focus()}
          className="w-full h-full pixelated block object-contain outline-none focus:outline-none"
          style={{
            imageRendering: 'pixelated',
            cssText: getFilterStyle(),
          }}
        />

        {/* CRT Scanline Overlay */}
        {settings.crtFilter && <div className="absolute inset-0 crt-overlay crt-flicker pointer-events-none z-10" />}

        {/* TOP HUD BAR */}
        <div className="absolute top-2 sm:top-3 left-2 sm:left-3 right-2 sm:right-3 flex items-center justify-between gap-2 pointer-events-none z-20">
          {/* LEFT: Hero, Stage, Crystals & Skin Perk */}
          <div className="flex items-center gap-1.5 sm:gap-2 pointer-events-auto min-w-0">
            <div className="bg-[#1a1a2e]/90 backdrop-blur-md rounded-xl sm:rounded-2xl py-1 px-2 sm:px-3 border-2 border-white flex flex-col justify-center shadow-[3px_3px_0_0_#000] shrink-0">
              <span className="text-[7px] sm:text-[8px] uppercase font-black text-[#8E9299] tracking-widest leading-none">
                Stage <span className="tabular-nums">{level.levelNumber || 1}</span>
              </span>
              <span className="text-[11px] sm:text-xs font-black text-white italic tracking-tighter uppercase leading-tight whitespace-nowrap">
                {heroConfig.name}
              </span>
            </div>

            <div className="bg-[#1a1a2e]/90 backdrop-blur-md rounded-xl sm:rounded-2xl py-1 px-2 sm:px-3 border-2 border-white flex flex-col justify-center shadow-[3px_3px_0_0_#000] shrink-0">
              <span className="text-[7px] sm:text-[8px] uppercase font-black text-[#8E9299] tracking-widest leading-none">
                Crystals
              </span>
              <span className="text-[11px] sm:text-xs font-black text-[#00FFD1] leading-tight flex items-center gap-1 font-mono tabular-nums">
                <Coins size={12} className="text-[#00FFD1] shrink-0" /> {coins.toString().padStart(2, '0')}
              </span>
            </div>

            {/* Hardware Skin Perk Badge (Desktop & wide tablets) */}
            <button
              type="button"
              onClick={() => (onOpenSkinsModal ? onOpenSkinsModal() : handleCycleSkin())}
              className="hidden sm:flex bg-[#1a1a2e]/90 backdrop-blur-md rounded-2xl py-1 px-2.5 border-2 border-white flex-col justify-center shadow-[3px_3px_0_0_#000] cursor-pointer hover:border-[#00FFD1] transition-all text-left shrink-0"
              title={`Hardware Perk: ${activeSkinConf.name} - ${activeSkinConf.capability.description}`}
            >
              <span className="text-[7.5px] uppercase font-black text-[#8E9299] tracking-widest leading-none">Perk</span>
              <span
                className="text-[9.5px] font-pixel font-bold uppercase leading-tight truncate max-w-[120px]"
                style={{ color: activeSkinConf.themeColor }}
              >
                {activeSkinConf.capability.badge}
              </span>
            </button>

            {keys > 0 && (
              <div className="bg-[#1a1a2e]/90 backdrop-blur-md rounded-xl sm:rounded-2xl py-1 px-2 border-2 border-[#FFD700] flex items-center gap-1 shadow-[3px_3px_0_0_#000] shrink-0">
                <Key size={12} className="text-[#FFD700]" />
                <span className="text-xs font-black text-[#FFD700] font-mono tabular-nums">{keys}</span>
              </div>
            )}
          </div>

          {/* CENTER: Health Meter + Combo Multiplier */}
          <div className="flex items-center gap-1.5 sm:gap-2 pointer-events-auto">
            <div className="bg-[#1a1a2e]/90 backdrop-blur-md rounded-xl sm:rounded-2xl py-1 px-2 sm:px-3 border-2 border-white flex flex-col items-center justify-center shadow-[3px_3px_0_0_#000]">
              <div className="flex items-center gap-1">
                {Array.from({ length: maxHealth }).map((_, idx) => (
                  <div
                    key={idx}
                    className={`w-3 h-3 sm:w-4 sm:h-4 rounded-full border border-black sm:border-2 shadow-[1px_1px_0_0_#000] transition-all ${
                      idx < health ? 'bg-[#FF416C] shadow-[0_0_6px_#FF416C]' : 'bg-white/10'
                    }`}
                  />
                ))}
              </div>
              <span className="text-[6.5px] sm:text-[8px] font-black text-[#8E9299] uppercase tracking-widest mt-0.5 leading-none tabular-nums whitespace-nowrap">
                HP {health}/{maxHealth} · {diffConfig.badge}
              </span>
            </div>

            {combo >= 2 && (
              <div className="bg-[#FFD700] border-2 border-black rounded-xl sm:rounded-2xl px-2 sm:px-2.5 py-1 shadow-[3px_3px_0_0_#000] flex flex-col items-center justify-center">
                <span className="font-pixel text-[8px] sm:text-[10px] font-black text-black leading-none tabular-nums whitespace-nowrap">
                  {combo}x
                </span>
                <span className="text-[6px] sm:text-[7px] font-black uppercase text-black tracking-wider leading-tight">
                  COMBO
                </span>
              </div>
            )}
          </div>

          {/* RIGHT: Special Boost, Orientation (Mobile/Tablet Only), Restart, Fullscreen & Pause */}
          <div className="flex items-center gap-1 sm:gap-1.5 pointer-events-auto shrink-0">
            <div
              className={`px-2 sm:px-3 py-1 sm:py-1.5 rounded-xl sm:rounded-2xl border-2 font-pixel text-[8px] sm:text-[9px] flex items-center gap-1 shadow-[3px_3px_0_0_#000] transition-all tabular-nums whitespace-nowrap ${
                specialCooldown <= 0
                  ? 'bg-[#00B4DB] border-white text-black font-black shadow-[0_0_10px_rgba(0,180,219,0.45)]'
                  : 'bg-[#1a1a2e] border-white/60 text-[#8E9299]'
              }`}
            >
              <Zap size={11} className={specialCooldown <= 0 ? 'fill-black text-black shrink-0' : 'shrink-0'} />
              <span>{specialCooldown <= 0 ? 'BOOST' : `${specialCooldown.toFixed(1)}s`}</span>
            </div>

            {showMobileControls && (
              <button
                onClick={handleToggleOrientation}
                className="min-w-[34px] min-h-[34px] sm:min-w-[36px] sm:min-h-[36px] flex items-center justify-center bg-[#1a1a2e] hover:bg-[#24243e] border-2 border-white text-[#FFD700] rounded-xl active:translate-x-0.5 active:translate-y-0.5 transition-all shadow-[3px_3px_0_0_#000]"
                title={`Orientation: ${effectiveIsLandscape ? 'Landscape' : 'Portrait'}`}
                aria-label="Toggle Screen Orientation"
              >
                <Smartphone size={13} className={effectiveIsLandscape ? 'rotate-90 text-[#FFD700]' : 'text-[#00FFD1]'} />
              </button>
            )}

            <button
              onClick={handleRestartStage}
              className="min-w-[34px] min-h-[34px] sm:min-w-[36px] sm:min-h-[36px] flex items-center justify-center bg-[#1a1a2e] hover:bg-[#24243e] border-2 border-white text-[#00FFD1] hover:text-white rounded-xl active:translate-x-0.5 active:translate-y-0.5 transition-all shadow-[3px_3px_0_0_#000]"
              title="Restart Level (R)"
              aria-label="Restart Level"
            >
              <RotateCcw size={13} />
            </button>

            <button
              onClick={toggleFullscreen}
              className="hidden sm:flex min-w-[36px] min-h-[36px] items-center justify-center bg-[#1a1a2e] hover:bg-[#24243e] border-2 border-white text-[#FFD700] rounded-xl active:translate-x-0.5 active:translate-y-0.5 transition-all shadow-[3px_3px_0_0_#000]"
              title={isFullscreen ? 'Exit Fullscreen' : 'Fullscreen'}
              aria-label="Toggle Fullscreen"
            >
              {isFullscreen ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
            </button>

            <button
              onClick={handleTogglePause}
              className="min-w-[34px] min-h-[34px] sm:min-w-[36px] sm:min-h-[36px] flex items-center justify-center bg-[#1a1a2e] hover:bg-[#24243e] border-2 border-white text-white rounded-xl active:translate-x-0.5 active:translate-y-0.5 transition-all shadow-[3px_3px_0_0_#000]"
              title="Pause Game (ESC)"
              aria-label="Pause Game"
            >
              {isPaused ? <Play size={13} className="text-[#FFD700]" /> : <Pause size={13} className="text-white" />}
            </button>
          </div>
        </div>

        {/* BOSS HEALTH BAR */}
        {bossHp && bossHp.current > 0 && (
          <div className="absolute top-13 sm:top-16 left-1/2 -translate-x-1/2 w-64 sm:w-[400px] bg-[#1a1a2e]/95 border-2 sm:border-3 border-white rounded-2xl p-2 z-20 text-center pointer-events-none shadow-[5px_5px_0_0_#000]">
            <div className="flex items-center justify-between text-[9px] sm:text-[10px] uppercase font-black tracking-widest text-[#FF416C] mb-1">
              <span className="italic truncate">{bossHp.name}</span>
              <span className="font-mono text-[#FFD700] tabular-nums whitespace-nowrap ml-2">
                {bossHp.current} / {bossHp.max} HP
              </span>
            </div>
            <div className="w-full h-3 sm:h-3.5 bg-black rounded-xl border-2 border-black overflow-hidden p-0.5">
              <div
                className="h-full bg-gradient-to-r from-[#FF416C] via-[#FF0080] to-[#FFD700] rounded-lg transition-all duration-200"
                style={{ width: `${Math.max(0, (bossHp.current / bossHp.max) * 100)}%` }}
              />
            </div>
          </div>
        )}

        {/* PAUSE MODAL OVERLAY */}
        {isPaused && (
          <div className="absolute inset-0 bg-black/85 backdrop-blur-md flex flex-col items-center justify-center z-30 font-sans">
            <div className="bg-[#1a1a2e] border-4 border-white p-6 sm:p-7 rounded-3xl text-center max-w-sm w-full mx-4 shadow-[8px_8px_0_0_#000] space-y-3 sm:space-y-4">
              <div className="space-y-1">
                <div className="text-[10px] font-pixel uppercase tracking-widest" style={{ color: diffConfig.color }}>
                  Difficulty · {diffConfig.name}
                </div>
                <h2 className="text-2xl sm:text-3xl font-black text-white italic tracking-tighter">GAME PAUSED</h2>
              </div>
              <p className="text-xs text-[#8E9299] font-mono leading-relaxed tabular-nums">
                Stage: <span className="text-[#00FFD1] font-bold">{level.name}</span> · Timer: {timerDisplay}
              </p>

              <div className="flex flex-col gap-2 pt-2">
                <button
                  onClick={handleTogglePause}
                  className="w-full py-3 sm:py-3.5 bg-[#FFD700] hover:bg-[#ffea00] text-black font-black text-xs rounded-xl shadow-[4px_4px_0_0_#B8860B] active:translate-x-0.5 active:translate-y-0.5 transition-all flex items-center justify-center gap-2 border-3 border-black uppercase italic whitespace-nowrap"
                >
                  <Play size={16} className="fill-black" /> RESUME GAME
                </button>

                {showMobileControls && (
                  <button
                    onClick={handleToggleOrientation}
                    className="w-full py-2.5 bg-[#24243e] hover:bg-[#302b63] text-[#00FFD1] font-black text-xs rounded-xl border-3 border-white shadow-[3px_3px_0_0_#000] active:translate-x-0.5 active:translate-y-0.5 transition-all flex items-center justify-center gap-2 uppercase whitespace-nowrap"
                  >
                    <RotateCw size={14} /> SWITCH ORIENTATION ({effectiveIsLandscape ? 'LANDSCAPE' : 'PORTRAIT'})
                  </button>
                )}

                <button
                  onClick={() => (onOpenSkinsModal ? onOpenSkinsModal() : handleCycleSkin())}
                  className="w-full py-2.5 bg-[#24243e] hover:bg-[#302b63] text-white font-black text-xs rounded-xl border-2 border-white/60 transition-all flex items-center justify-center gap-2 uppercase"
                >
                  <Palette size={14} className="text-[#FFD700]" /> HARDWARE: {activeSkinConf.name.toUpperCase()} ({activeSkinConf.capability.badge})
                </button>

                <button
                  onClick={handleRestartStage}
                  className="w-full py-2 bg-[#24243e] hover:bg-[#302b63] text-white font-black text-xs rounded-xl border-2 border-white/60 transition-all flex items-center justify-center gap-2 uppercase"
                >
                  <RotateCcw size={14} className="text-[#00FFD1]" /> RESTART STAGE
                </button>

                <button
                  onClick={onExitToMenu}
                  className="w-full py-2 bg-[#1a1a2e] hover:bg-[#FF416C] text-[#8E9299] hover:text-white font-black text-xs rounded-xl border-2 border-white/40 transition-all uppercase"
                >
                  QUIT TO MENU
                </button>
              </div>
            </div>
          </div>
        )}

        {/* GAME OVER OVERLAY */}
        {isGameOver && (
          <div className="absolute inset-0 bg-[#0f0c29]/90 backdrop-blur-md flex flex-col items-center justify-center z-30 font-sans">
            <div className="bg-[#1a1a2e] border-4 border-[#FF416C] p-6 sm:p-7 rounded-3xl text-center max-w-sm w-full mx-4 shadow-[8px_8px_0_0_#000] space-y-3 sm:space-y-4 animate-in fade-in zoom-in duration-200">
              <div className="space-y-1">
                <span className="text-[10px] font-black uppercase text-[#FF416C] tracking-widest">CRITICAL FAILURE</span>
                <h2 className="text-2xl sm:text-3xl font-black text-[#FF416C] italic tracking-tighter">YOU DIED</h2>
              </div>
              <p className="text-xs text-[#8E9299] font-mono leading-relaxed">
                Mode: <span className="text-[#FFD700] uppercase font-bold">{diffConfig.name}</span>. Respawn at the last checkpoint or restart the zone.
              </p>

              <div className="flex flex-col gap-2 pt-2">
                <button
                  onClick={handleRespawn}
                  className="w-full py-3 sm:py-3.5 bg-[#FF416C] hover:bg-[#ff577f] text-white font-black text-xs rounded-xl shadow-[4px_4px_0_0_#000] active:translate-x-0.5 active:translate-y-0.5 transition-all flex items-center justify-center gap-2 border-3 border-black uppercase italic"
                >
                  <RotateCcw size={16} /> RESPAWN AT CHECKPOINT
                </button>
                <button
                  onClick={handleRestartStage}
                  className="w-full py-2.5 sm:py-3 bg-[#24243e] hover:bg-[#302b63] text-white font-black text-xs rounded-xl border-3 border-white shadow-[3px_3px_0_0_#000] active:translate-x-0.5 active:translate-y-0.5 transition-all flex items-center justify-center gap-2 uppercase"
                >
                  RESTART STAGE
                </button>
                <button
                  onClick={onExitToMenu}
                  className="w-full py-2 bg-[#1a1a2e] hover:bg-neutral-800 text-[#8E9299] font-black text-xs rounded-xl border-2 border-white/60 transition-all uppercase"
                >
                  EXIT TO MENU
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Translucent On-Screen Touch Controls (STRICTLY Mobile & Tablet Only) */}
        {showMobileControls && !(isPortraitHandheld && settings.mobileControlMode === 'handheld') && (
          <NintendoController
            engineRef={engineRef}
            skin={settings.handheldSkin || 'vibrant'}
            layout={settings.mobileControlMode === 'handheld' ? 'landscape_wings' : 'compact_overlay'}
            deviceType={deviceType === 'tablet' ? 'tablet' : 'mobile'}
            isVirtualLandscape={needsVirtualLandscape}
            onTogglePause={handleTogglePause}
            onRestart={handleRestartStage}
            onSelectHero={onSelectHero}
            vibrationEnabled={settings.vibrationEnabled ?? true}
          />
        )}
      </div>

      {/* Portrait Console Controls (Mobile & Tablet Only in Handheld Mode) */}
      {showMobileControls && isPortraitHandheld && settings.mobileControlMode === 'handheld' && (
        <NintendoController
          engineRef={engineRef}
          skin={settings.handheldSkin || 'vibrant'}
          layout="portrait_console"
          deviceType={deviceType === 'tablet' ? 'tablet' : 'mobile'}
          isVirtualLandscape={false}
          onTogglePause={handleTogglePause}
          onRestart={handleRestartStage}
          onSelectHero={onSelectHero}
          vibrationEnabled={settings.vibrationEnabled ?? true}
        />
      )}

      {/* Laptop & Desktop PC Keyboard Helper Bar (Strictly Desktop Only) */}
      {!showMobileControls && (
        <div className="w-full max-w-5xl px-4 py-2 mt-2 hidden md:flex items-center justify-center pointer-events-auto">
          <div className="flex flex-wrap items-center justify-center gap-4 text-xs text-[#8E9299] font-mono bg-[#1a1a2e]/85 backdrop-blur-md px-5 py-2 rounded-2xl border-2 border-white/25 shadow-[4px_4px_0_0_#000]">
            <div className="flex items-center gap-1.5 font-bold whitespace-nowrap">
              <kbd className="px-2 py-0.5 bg-[#FFD700] text-black rounded font-black border border-black">WASD / ARROWS</kbd>
              <span className="text-white text-[11px]">MOVE</span>
            </div>
            <div className="flex items-center gap-1.5 font-bold whitespace-nowrap">
              <kbd className="px-2 py-0.5 bg-[#FFD700] text-black rounded font-black border border-black">SPACE</kbd>
              <span className="text-white text-[11px]">JUMP</span>
            </div>
            <div className="flex items-center gap-1.5 font-bold whitespace-nowrap">
              <kbd className="px-2 py-0.5 bg-[#FF416C] text-white rounded font-black border border-black">X</kbd>
              <span className="text-white text-[11px]">SLASH</span>
            </div>
            <div className="flex items-center gap-1.5 font-bold whitespace-nowrap">
              <kbd className="px-2 py-0.5 bg-[#00B4DB] text-black rounded font-black border border-black">C</kbd>
              <span className="text-white text-[11px]">BOOST</span>
            </div>
            <div className="flex items-center gap-1.5 font-bold whitespace-nowrap">
              <kbd className="px-2 py-0.5 bg-[#302b63] text-white rounded font-black border border-white/40">S + SPACE</kbd>
              <span className="text-white text-[11px]">DROP</span>
            </div>
            <div className="flex items-center gap-1.5 font-bold whitespace-nowrap">
              <kbd className="px-2 py-0.5 bg-[#00FFD1] text-black rounded font-black border border-black">R</kbd>
              <span className="text-white text-[11px]">RESTART</span>
            </div>
            <div className="flex items-center gap-1.5 font-bold whitespace-nowrap">
              <kbd className="px-2 py-0.5 bg-white/15 text-white rounded font-black border border-white/30">ESC</kbd>
              <span className="text-white text-[11px]">PAUSE</span>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
