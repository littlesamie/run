import { soundManager } from '../audio/SoundManager';
import { HERO_CLASSES } from '../data/defaultLevels';
import {
  drawCheckpoint,
  drawCoin,
  drawDoor,
  drawEnemy,
  drawExitPortal,
  drawGem,
  drawHeart,
  drawHero,
  drawKey,
  drawMovingPlatform,
  drawTile,
} from '../graphics/pixelSprites';
import {
  DifficultyMode,
  DIFFICULTY_CONFIGS,
  Enemy,
  FloatingText,
  HandheldSkin,
  HeroClassType,
  InteractiveObject,
  Item,
  LevelData,
  MovingPlatform,
  Particle,
  PlayerState,
  Projectile,
  SKIN_CONFIGS,
} from '../types';
import { checkAABB, resolveTileCollisions } from './physics';

export interface GameEngineCallbacks {
  onLevelComplete: (time: number, score: number, coins: number) => void;
  onGameOver: () => void;
  onScoreUpdate: (score: number, coins: number, keys: number) => void;
  onPlayerHurt: (currentHp: number, maxHp: number) => void;
  onBossHealthUpdate?: (hp: number, maxHp: number, name: string) => void;
  onComboUpdate?: (combo: number) => void;
}

export class GameEngine {
  public canvas: HTMLCanvasElement;
  public ctx: CanvasRenderingContext2D;
  public level: LevelData;
  private sourceTiles: string[][];
  public player: PlayerState;
  public enemies: Enemy[] = [];
  public items: Item[] = [];
  public interactiveObjs: InteractiveObject[] = [];
  public movingPlatforms: MovingPlatform[] = [];
  public projectiles: Projectile[] = [];
  public particles: Particle[] = [];
  public floatingTexts: FloatingText[] = [];

  public callbacks: GameEngineCallbacks;
  public heroType: HeroClassType = 'knight';
  public difficulty: DifficultyMode = 'normal';
  public skin: HandheldSkin = 'vibrant';
  public lastCheckpoint: { x: number; y: number } = { x: 0, y: 0 };
  public levelTime: number = 0;
  public isPaused: boolean = false;
  public isGameOver: boolean = false;
  public isCompleted: boolean = false;
  private isOnIce: boolean = false;
  private hitStopTimer: number = 0;
  private bashTimer: number = 0;
  private doorHintCooldown: number = 0;

  // Screen shake & camera
  public camera = { x: 0, y: 0, targetX: 0, targetY: 0 };
  public screenShake = { intensity: 0, timer: 0 };

  // Control keys
  public keys = {
    left: false,
    right: false,
    up: false,
    down: false,
    attack: false,
    special: false,
    jumpPressed: false,
  };

  private animationFrameId: number | null = null;
  private lastTimestamp: number = 0;
  private pendingTimeouts: number[] = [];

  private addTimeout(fn: () => void, ms: number) {
    const id = window.setTimeout(() => {
      this.pendingTimeouts = this.pendingTimeouts.filter((t) => t !== id);
      fn();
    }, ms);
    this.pendingTimeouts.push(id);
    return id;
  }

  public clearAllTimeouts() {
    this.pendingTimeouts.forEach((id) => clearTimeout(id));
    this.pendingTimeouts = [];
  }

  constructor(
    canvas: HTMLCanvasElement,
    level: LevelData,
    heroType: HeroClassType,
    difficulty: DifficultyMode = 'normal',
    skin: HandheldSkin = 'vibrant',
    callbacks: GameEngineCallbacks
  ) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d', { alpha: false })!;
    this.sourceTiles = level.tiles.map((row) => [...row]);
    this.level = {
      ...level,
      tiles: level.tiles.map((row) => [...row]),
    };
    this.heroType = heroType;
    this.difficulty = difficulty;
    this.skin = skin;
    this.callbacks = callbacks;

    const heroConfig = HERO_CLASSES[heroType] || HERO_CLASSES.knight;
    const diffConfig = DIFFICULTY_CONFIGS[difficulty] || DIFFICULTY_CONFIGS.normal;
    const skinConfig = SKIN_CONFIGS[skin] || SKIN_CONFIGS.vibrant;
    const skinHpBonus = skinConfig.capability.healthBonus || 0;

    const calculatedMaxHp = Math.max(2, heroConfig.maxHealth + diffConfig.healthBonus + skinHpBonus);

    this.player = {
      x: level.spawnPoint.x * level.tileSize,
      y: level.spawnPoint.y * level.tileSize,
      vx: 0,
      vy: 0,
      width: 14,
      height: 22,
      health: calculatedMaxHp,
      maxHealth: calculatedMaxHp,
      isGrounded: false,
      isOnWall: false,
      wallDir: 0,
      isWallSliding: false,
      facing: 'right',
      animState: 'idle',
      animFrame: 0,
      animTimer: 0,
      isAttacking: false,
      attackTimer: 0,
      attackCooldown: 0,
      canDoubleJump: heroConfig.doubleJump,
      coyoteTimer: 0,
      jumpBufferTimer: 0,
      specialCooldownTimer: 0,
      isDashing: false,
      dashTimer: 0,
      invulnerableTimer: 0,
      coins: 0,
      score: 0,
      keys: 0,
      heroClass: heroType,
      mana: 100,
      maxMana: 100,
      comboCount: 0,
      comboTimer: 0,
      isBashActive: false,
    };

    this.lastCheckpoint = { ...level.spawnPoint };
    this.loadLevelEntities();
  }

  public loadLevelEntities() {
    this.level.tiles = this.sourceTiles.map((row) => [...row]);
    this.enemies = [];
    this.items = [];
    this.interactiveObjs = [];
    this.movingPlatforms = [];
    this.projectiles = [];
    this.particles = [];
    this.floatingTexts = [];

    const tileSize = this.level.tileSize;
    const visitedMoving = new Set<string>();
    const levelNum = this.level.levelNumber || 1;
    let bossLoaded: Enemy | null = null;

    for (let r = 0; r < this.level.height; r++) {
      for (let c = 0; c < this.level.width; c++) {
        const tile = this.level.tiles[r][c];
        const wx = c * tileSize;
        const wy = r * tileSize;

        if (tile === 'coin') {
          this.items.push({
            id: `coin_${r}_${c}`,
            type: 'coin',
            x: wx + 2,
            y: wy + 2,
            w: 12,
            h: 12,
            collected: false,
            animTimer: Math.random() * 2,
            value: 100,
          });
        } else if (tile === 'gem') {
          this.items.push({
            id: `gem_${r}_${c}`,
            type: 'gem',
            x: wx + 2,
            y: wy + 2,
            w: 12,
            h: 12,
            collected: false,
            animTimer: 0,
            value: 500,
          });
        } else if (tile === 'heart') {
          this.items.push({
            id: `heart_${r}_${c}`,
            type: 'heart',
            x: wx + 2,
            y: wy + 2,
            w: 12,
            h: 12,
            collected: false,
            animTimer: 0,
            value: 1,
          });
        } else if (tile === 'key') {
          this.items.push({
            id: `key_${r}_${c}`,
            type: 'key',
            x: wx + 2,
            y: wy + 2,
            w: 14,
            h: 14,
            collected: false,
            animTimer: 0,
            value: 1,
          });
        } else if (tile === 'door') {
          this.interactiveObjs.push({
            id: `door_${r}_${c}`,
            type: 'door',
            x: wx,
            y: wy,
            w: tileSize,
            h: tileSize * 2,
            state: false,
            data: { r, c },
          });
          if (r + 1 < this.level.height && this.level.tiles[r + 1][c] === 'empty') {
            this.level.tiles[r + 1][c] = 'door_body';
          }
        } else if (tile === 'moving_plat_h' || tile === 'moving_plat_v') {
          const key = `${r}_${c}`;
          if (!visitedMoving.has(key)) {
            let span = 1;
            while (
              c + span < this.level.width &&
              this.level.tiles[r][c + span] === tile
            ) {
              visitedMoving.add(`${r}_${c + span}`);
              this.level.tiles[r][c + span] = 'empty';
              span++;
            }
            this.level.tiles[r][c] = 'empty';
            const isVert = tile === 'moving_plat_v';
            this.movingPlatforms.push({
              id: `mp_${r}_${c}`,
              x: wx,
              y: wy,
              w: Math.max(tileSize * 2, span * tileSize),
              h: 8,
              dx: 0,
              dy: 0,
              type: isVert ? 'vertical' : 'horizontal',
              startX: wx,
              startY: wy,
              distance: isVert ? tileSize * 4.5 : tileSize * 4,
              speed: isVert ? 42 : 48,
              dir: isVert ? -1 : 1,
            });
          }
        } else if (tile === 'checkpoint') {
          this.interactiveObjs.push({
            id: `cp_${r}_${c}`,
            type: 'checkpoint',
            x: wx,
            y: wy,
            w: 16,
            h: 24,
            state: false,
          });
        } else if (tile === 'exit') {
          this.interactiveObjs.push({
            id: `exit_${r}_${c}`,
            type: 'exit',
            x: wx,
            y: wy - 8,
            w: 24,
            h: 32,
            state: true,
          });
        } else if (tile === 'enemy_slime') {
          this.enemies.push({
            id: `slime_${r}_${c}`,
            type: 'slime',
            x: wx,
            y: wy + 2,
            vx: -0.6,
            vy: 0,
            w: 16,
            h: 14,
            health: 2,
            maxHealth: 2,
            facing: 'left',
            state: 'patrol',
            stateTimer: 0,
            startX: wx,
            patrolRange: 48,
            animFrame: 0,
            animTimer: 0,
            isGrounded: true,
            invulnerableTimer: 0,
          });
        } else if (tile === 'enemy_skeleton') {
          this.enemies.push({
            id: `skel_${r}_${c}`,
            type: 'skeleton',
            x: wx,
            y: wy - 6,
            vx: -0.7,
            vy: 0,
            w: 16,
            h: 22,
            health: 4,
            maxHealth: 4,
            facing: 'left',
            state: 'patrol',
            stateTimer: 0,
            startX: wx,
            patrolRange: 64,
            animFrame: 0,
            animTimer: 0,
            isGrounded: true,
            invulnerableTimer: 0,
          });
        } else if (tile === 'enemy_bat') {
          this.enemies.push({
            id: `bat_${r}_${c}`,
            type: 'bat',
            x: wx,
            y: wy,
            vx: -1.0,
            vy: 0,
            w: 16,
            h: 12,
            health: 1,
            maxHealth: 1,
            facing: 'left',
            state: 'patrol',
            stateTimer: 0,
            startX: wx,
            baseY: wy,
            patrolRange: 70,
            animFrame: 0,
            animTimer: 0,
            isGrounded: false,
            invulnerableTimer: 0,
          });
        } else if (tile === 'enemy_goblin') {
          this.enemies.push({
            id: `goblin_${r}_${c}`,
            type: 'goblin',
            x: wx,
            y: wy - 4,
            vx: 0,
            vy: 0,
            w: 16,
            h: 20,
            health: 3,
            maxHealth: 3,
            facing: 'left',
            state: 'patrol',
            stateTimer: 0,
            startX: wx,
            patrolRange: 32,
            animFrame: 0,
            animTimer: 0,
            isGrounded: true,
            invulnerableTimer: 0,
            attackCooldown: 2.0,
          });
        } else if (tile === 'boss_titan') {
          const scaledHp = Math.min(60, 22 + Math.floor(levelNum / 15) * 3);
          const bossEnemy: Enemy = {
            id: `boss_titan`,
            type: 'boss_titan',
            x: wx,
            y: wy - 24,
            vx: 0.75 + Math.min(0.6, levelNum / 500),
            vy: 0,
            w: 44,
            h: 44,
            health: scaledHp,
            maxHealth: scaledHp,
            facing: 'left',
            state: 'patrol',
            stateTimer: 0,
            startX: wx,
            baseY: wy - 24,
            patrolRange: 160,
            animFrame: 0,
            animTimer: 0,
            isGrounded: true,
            invulnerableTimer: 0,
            isBoss: true,
            bossPhase: 1,
            attackCooldown: 1.6,
            attackPattern: 0,
          };
          this.enemies.push(bossEnemy);
          bossLoaded = bossEnemy;
        }
      }
    }

    if (bossLoaded && this.callbacks.onBossHealthUpdate) {
      this.callbacks.onBossHealthUpdate(bossLoaded.health, bossLoaded.maxHealth, 'The Iron Titan');
    }

    soundManager.playBGM(this.level.bgMusicTheme);
  }

  public start() {
    this.lastTimestamp = performance.now();
    const loop = (timestamp: number) => {
      const dt = Math.min((timestamp - this.lastTimestamp) / 1000, 0.1);
      this.lastTimestamp = timestamp;

      if (!this.isPaused && !this.isGameOver && !this.isCompleted) {
        this.update(dt);
      }
      this.render();

      this.animationFrameId = requestAnimationFrame(loop);
    };
    this.animationFrameId = requestAnimationFrame(loop);
  }

  public stop() {
    this.clearAllTimeouts();
    if (this.animationFrameId !== null) {
      cancelAnimationFrame(this.animationFrameId);
      this.animationFrameId = null;
    }
    soundManager.stopBGM();
  }

  public resetToCheckpoint() {
    this.clearAllTimeouts();
    this.player.x = this.lastCheckpoint.x * this.level.tileSize;
    this.player.y = this.lastCheckpoint.y * this.level.tileSize;
    this.player.vx = 0;
    this.player.vy = 0;
    this.player.health = this.player.maxHealth;
    this.player.invulnerableTimer = 1.5;
    this.player.isAttacking = false;
    this.player.isDashing = false;
    this.player.animState = 'idle';
    this.isGameOver = false;
    this.isPaused = false;
    this.screenShake = { intensity: 0, timer: 0 };
    this.projectiles = [];
    this.particles = [];
    this.floatingTexts = [];
    this.keys = {
      left: false,
      right: false,
      up: false,
      down: false,
      attack: false,
      special: false,
      jumpPressed: false,
    };

    // Snap camera immediately to checkpoint
    const viewW = this.canvas.width;
    const viewH = this.canvas.height;
    const targetX = Math.max(0, Math.min(this.level.width * this.level.tileSize - viewW, this.player.x + this.player.width / 2 - viewW / 2));
    const targetY = Math.max(0, Math.min(this.level.height * this.level.tileSize - viewH, this.player.y + this.player.height / 2 - viewH / 2));
    this.camera.x = targetX;
    this.camera.y = targetY;
    this.camera.targetX = targetX;
    this.camera.targetY = targetY;

    this.callbacks.onPlayerHurt(this.player.health, this.player.maxHealth);
    soundManager.playBGM(this.level.bgMusicTheme);
  }

  public restartStage() {
    this.clearAllTimeouts();
    this.isPaused = false;
    this.isGameOver = false;
    this.isCompleted = false;
    this.levelTime = 0;
    this.screenShake = { intensity: 0, timer: 0 };
    this.isOnIce = false;

    // Reset control keys
    this.keys = {
      left: false,
      right: false,
      up: false,
      down: false,
      attack: false,
      special: false,
      jumpPressed: false,
    };

    const heroConfig = HERO_CLASSES[this.heroType] || HERO_CLASSES.knight;
    const diffConfig = DIFFICULTY_CONFIGS[this.difficulty] || DIFFICULTY_CONFIGS.normal;
    const skinConfig = SKIN_CONFIGS[this.skin] || SKIN_CONFIGS.vibrant;
    const skinHpBonus = skinConfig.capability.healthBonus || 0;
    const calculatedMaxHp = Math.max(2, heroConfig.maxHealth + diffConfig.healthBonus + skinHpBonus);

    this.player.x = this.level.spawnPoint.x * this.level.tileSize;
    this.player.y = this.level.spawnPoint.y * this.level.tileSize;
    this.player.vx = 0;
    this.player.vy = 0;
    this.player.health = calculatedMaxHp;
    this.player.maxHealth = calculatedMaxHp;
    this.player.invulnerableTimer = 1.2;
    this.player.isAttacking = false;
    this.player.attackTimer = 0;
    this.player.attackCooldown = 0;
    this.player.specialCooldownTimer = 0;
    this.player.isDashing = false;
    this.player.dashTimer = 0;
    this.player.isGrounded = false;
    this.player.isOnWall = false;
    this.player.wallDir = 0;
    this.player.isWallSliding = false;
    this.player.facing = 'right';
    this.player.score = 0;
    this.player.coins = 0;
    this.player.keys = 0;
    this.player.mana = 100;
    this.player.maxMana = 100;
    this.player.comboCount = 0;
    this.player.comboTimer = 0;
    this.player.isBashActive = false;
    this.bashTimer = 0;
    this.hitStopTimer = 0;
    this.player.animState = 'idle';
    this.player.animFrame = 0;
    this.player.animTimer = 0;

    this.lastCheckpoint = { ...this.level.spawnPoint };

    // Clear active projectiles, particles, and floating texts
    this.projectiles = [];
    this.particles = [];
    this.floatingTexts = [];

    // Reload all original coins, gems, enemies, bosses, and doors
    this.loadLevelEntities();

    // Snap camera immediately to spawn point so view does not lag or show empty void
    const viewW = this.canvas.width;
    const viewH = this.canvas.height;
    const targetX = Math.max(0, Math.min(this.level.width * this.level.tileSize - viewW, this.player.x + this.player.width / 2 - viewW / 2));
    const targetY = Math.max(0, Math.min(this.level.height * this.level.tileSize - viewH, this.player.y + this.player.height / 2 - viewH / 2));
    this.camera.x = targetX;
    this.camera.y = targetY;
    this.camera.targetX = targetX;
    this.camera.targetY = targetY;

    this.callbacks.onPlayerHurt(this.player.health, this.player.maxHealth);
    this.callbacks.onScoreUpdate(0, 0, 0);
    this.callbacks.onComboUpdate?.(0);

    if (this.callbacks.onBossHealthUpdate && !this.enemies.some((e) => e.isBoss)) {
      this.callbacks.onBossHealthUpdate(0, 0, '');
    }

    soundManager.playBGM(this.level.bgMusicTheme);
  }

  // ----------------------------------------------------
  // UPDATE LOOP
  // ----------------------------------------------------
  public update(dt: number) {
    this.levelTime += dt;

    // Subtle arcade hit-stop freeze for impactful melee & stomp hits
    if (this.hitStopTimer > 0) {
      this.hitStopTimer -= dt;
      this.updateParticles(dt);
      if (this.screenShake.timer > 0) this.screenShake.timer -= dt;
      return;
    }

    // 0. Update Moving Platforms
    this.updateMovingPlatforms(dt);

    // 1. Update Player Controls & Movement
    this.updatePlayer(dt);

    // 2. Update Enemies AI
    this.updateEnemies(dt);

    // 3. Update Projectiles
    this.updateProjectiles(dt);

    // 4. Update Interactive Items & Objects
    this.updateItemsAndObjects(dt);

    // 5. Update Particles & Floating Text
    this.updateParticles(dt);

    // 6. Update Screen Shake & Camera
    this.updateCamera(dt);
  }

  private updateMovingPlatforms(dt: number) {
    for (const plat of this.movingPlatforms) {
      const prevX = plat.x;
      const prevY = plat.y;

      if (plat.type === 'horizontal') {
        plat.x += plat.speed * plat.dir * dt;
        if (plat.x >= plat.startX + plat.distance) {
          plat.x = plat.startX + plat.distance;
          plat.dir = -1;
        } else if (plat.x <= plat.startX) {
          plat.x = plat.startX;
          plat.dir = 1;
        }
      } else if (plat.type === 'vertical') {
        plat.y += plat.speed * plat.dir * dt;
        if (plat.y <= plat.startY - plat.distance) {
          plat.y = plat.startY - plat.distance;
          plat.dir = 1;
        } else if (plat.y >= plat.startY) {
          plat.y = plat.startY;
          plat.dir = -1;
        }
      }

      plat.dx = plat.x - prevX;
      plat.dy = plat.y - prevY;
    }
  }

  private updatePlayer(dt: number) {
    const p = this.player;
    const heroConfig = HERO_CLASSES[this.heroType];

    // Timers
    if (p.invulnerableTimer > 0) p.invulnerableTimer -= dt;
    if (p.attackCooldown > 0) p.attackCooldown -= dt;
    if (p.specialCooldownTimer > 0) p.specialCooldownTimer -= dt;
    if (p.jumpBufferTimer > 0) p.jumpBufferTimer -= dt;
    if (p.coyoteTimer > 0) p.coyoteTimer -= dt;
    if (this.doorHintCooldown > 0) this.doorHintCooldown -= dt;

    if ((p.comboTimer || 0) > 0) {
      p.comboTimer = (p.comboTimer || 0) - dt;
      if ((p.comboTimer || 0) <= 0) {
        p.comboCount = 0;
        this.callbacks.onComboUpdate?.(0);
      }
    }

    // Knight Shield Bash Active State
    if (this.bashTimer > 0) {
      this.bashTimer -= dt;
      p.isBashActive = true;
      p.vx = (p.facing === 'right' ? 1 : -1) * 5.6;
      const bashRect = {
        x: p.facing === 'right' ? p.x + 2 : p.x - 10,
        y: p.y - 2,
        w: p.width + 10,
        h: p.height + 4,
      };
      this.breakBlocksInRect(bashRect);
      this.deflectProjectilesInRect(bashRect);
      this.enemies.forEach((enemy) => {
        if (checkAABB(bashRect, enemy) && enemy.invulnerableTimer <= 0) {
          this.damageEnemy(enemy, 3);
        }
      });
      if (this.bashTimer <= 0) {
        p.isBashActive = false;
      }
    } else if (p.isDashing) {
      // Rogue Dash logic
      p.dashTimer -= dt;
      p.vy = 0;
      p.vx = (p.facing === 'right' ? 1 : -1) * heroConfig.speed * 2.6;
      this.createDustParticle(p.x + p.width / 2, p.y + p.height / 2, '#06b6d4', 4);
      // Shadow Slice through enemies during Rogue dash
      const dashRect = { x: p.x - 2, y: p.y, w: p.width + 4, h: p.height };
      this.enemies.forEach((enemy) => {
        if (checkAABB(dashRect, enemy) && enemy.invulnerableTimer <= 0) {
          this.damageEnemy(enemy, 2);
        }
      });
      if (p.dashTimer <= 0) {
        p.isDashing = false;
      }
    } else {
      // Horizontal input with ice friction support
      const accel = this.isOnIce ? (p.isGrounded ? 0.18 : 0.14) : (p.isGrounded ? 0.42 : 0.27);
      const friction = this.isOnIce ? 0.982 : (p.isGrounded ? 0.78 : 0.92);

      if (this.keys.left) {
        p.vx -= accel;
        p.facing = 'left';
      } else if (this.keys.right) {
        p.vx += accel;
        p.facing = 'right';
      } else {
        p.vx *= friction;
        if (Math.abs(p.vx) < 0.05) p.vx = 0;
      }

      // Clamp horizontal speed with skin speed bonus
      const skinConfig = SKIN_CONFIGS[this.skin] || SKIN_CONFIGS.vibrant;
      const effectiveMaxSpeed = heroConfig.speed * (1 + (skinConfig.capability.speedBonus || 0));
      p.vx = Math.max(-effectiveMaxSpeed, Math.min(effectiveMaxSpeed, p.vx));

      // Skin-specific trail particles when moving fast
      if (Math.abs(p.vx) > 1.4 && Math.random() < 0.3) {
        let trailColor = '#00FFD1';
        if (this.skin === 'dmg_gameboy') trailColor = '#991b5b';
        else if (this.skin === 'nes_classic') trailColor = '#ef4444';
        else if (this.skin === 'snes') trailColor = '#a855f7';
        else if (this.skin === 'switch_neon') trailColor = Math.random() < 0.5 ? '#00c3e3' : '#ff3b56';
        else if (this.skin === 'cyber_omega') trailColor = '#ec4899';

        this.particles.push({
          x: p.x + p.width / 2 + (Math.random() - 0.5) * 4,
          y: p.y + p.height - 2,
          vx: (Math.random() - 0.5) * 0.8,
          vy: -Math.random() * 0.8,
          size: 2,
          color: trailColor,
          life: 0.25,
          maxLife: 0.25,
        });
      }

      // Gravity
      const gravity = 0.32;
      const maxFallSpeed = p.isWallSliding ? 1.4 : 8.0;
      p.vy = Math.min(maxFallSpeed, p.vy + gravity);

      // Jump Handling (Down + Jump drops down through one-way platforms instead of jumping)
      const wantsDropThrough = this.keys.down && this.keys.jumpPressed;
      if (this.keys.jumpPressed) {
        if (!wantsDropThrough) {
          p.jumpBufferTimer = 0.13; // Jump buffering
        } else {
          p.y += 4;
          p.vy = Math.max(p.vy, 1.5);
          p.isGrounded = false;
          p.coyoteTimer = 0;
        }
        this.keys.jumpPressed = false;
      }

      // Execute Jump
      if (p.jumpBufferTimer > 0) {
        if (p.isGrounded || p.coyoteTimer > 0) {
          p.vy = -heroConfig.jumpForce;
          p.isGrounded = false;
          p.coyoteTimer = 0;
          p.jumpBufferTimer = 0;
          p.canDoubleJump = heroConfig.doubleJump;
          soundManager.playJump();
          this.createDustParticle(p.x + p.width / 2, p.y + p.height, '#94a3b8', 6);
        } else if (p.isWallSliding && heroConfig.wallJump) {
          p.vy = -heroConfig.jumpForce * 0.94;
          p.vx = -p.wallDir * heroConfig.speed * 1.3;
          p.facing = p.wallDir === 1 ? 'left' : 'right';
          p.jumpBufferTimer = 0;
          p.canDoubleJump = heroConfig.doubleJump;
          soundManager.playJump();
          this.createDustParticle(p.x + (p.wallDir === 1 ? p.width : 0), p.y + p.height / 2, '#94a3b8', 8);
        } else if (p.canDoubleJump && !p.isGrounded) {
          p.vy = -heroConfig.jumpForce * 0.9;
          p.canDoubleJump = false;
          p.jumpBufferTimer = 0;
          soundManager.playDoubleJump();
          this.createDustParticle(p.x + p.width / 2, p.y + p.height, '#2dd4bf', 8);
        }
      }

      // Variable jump height: release jump early cuts upward velocity
      if (!this.keys.up && p.vy < -2.0) {
        p.vy *= 0.55;
      }
    }

    // Special Ability Trigger
    if (this.keys.special && p.specialCooldownTimer <= 0) {
      this.triggerSpecialAbility();
      this.keys.special = false;
    }

    // Attack Trigger
    if (this.keys.attack && p.attackCooldown <= 0 && !p.isDashing) {
      this.triggerAttack();
      this.keys.attack = false;
    }

    // Attack timer
    if (p.isAttacking) {
      p.attackTimer -= dt;
      if (p.attackTimer <= 0) p.isAttacking = false;
    }

    // Moving platform riding check BEFORE tile collision if standing on one
    const prevPlayerBottom = p.y + p.height;
    let standingPlatform: MovingPlatform | null = null;
    const isDroppingDown = this.keys.down && this.keys.up;

    if (!isDroppingDown && p.vy >= 0) {
      for (const plat of this.movingPlatforms) {
        const horizOverlap = p.x + p.width > plat.x + 2 && p.x < plat.x + plat.w - 2;
        if (horizOverlap && Math.abs(prevPlayerBottom - (plat.y - (plat.dy || 0))) <= 6) {
          standingPlatform = plat;
          p.x += plat.dx || 0;
          p.y += plat.dy || 0;
          break;
        }
      }
    }

    // Move & Resolve Tile Collisions
    const col = resolveTileCollisions(
      { x: p.x, y: p.y, vx: p.vx, vy: p.vy, w: p.width, h: p.height },
      this.level.tiles,
      this.level.tileSize,
      isDroppingDown
    );

    // Hazard hit
    if (col.hitHazard && p.invulnerableTimer <= 0) {
      this.hurtPlayer(1, 'Spike Trap!');
    }

    // Spring boost
    if (col.hitSpring) {
      p.vy = -10.5;
      p.canDoubleJump = heroConfig.doubleJump;
      soundManager.playSpring();
      this.addFloatingText('BOING!', p.x, p.y - 8, '#fde047');
      this.createDustParticle(p.x + p.width / 2, p.y + p.height, '#fde047', 8);
    }

    // Update position and grounded state
    p.x = col.x;
    p.y = col.y;
    p.vx = col.vx;
    p.vy = col.vy;

    // Land on Moving Platform if falling from above
    let landedOnMoving = false;
    if (!isDroppingDown && p.vy >= 0) {
      for (const plat of this.movingPlatforms) {
        const horizOverlap = p.x + p.width > plat.x + 2 && p.x < plat.x + plat.w - 2;
        if (horizOverlap && prevPlayerBottom <= plat.y + 6 && p.y + p.height >= plat.y) {
          p.y = plat.y - p.height;
          p.vy = 0;
          landedOnMoving = true;
          break;
        }
      }
    }

    // Grounding & Coyote time
    if (col.isGrounded || landedOnMoving || standingPlatform !== null) {
      if (!p.isGrounded) {
        this.createDustParticle(p.x + p.width / 2, p.y + p.height, this.isOnIce ? '#38bdf8' : '#64748b', 4);
      }
      p.isGrounded = true;
      this.isOnIce = col.isOnIce;
      p.coyoteTimer = 0.11;
      p.canDoubleJump = heroConfig.doubleJump;
    } else {
      p.isGrounded = false;
      this.isOnIce = false;
    }

    // Wall slide detection
    p.isWallSliding = false;
    p.isOnWall = false;
    p.wallDir = 0;
    if (!p.isGrounded && p.vy > 0 && heroConfig.wallJump) {
      if (col.isOnLeftWall && this.keys.left) {
        p.isWallSliding = true;
        p.wallDir = -1;
      } else if (col.isOnRightWall && this.keys.right) {
        p.isWallSliding = true;
        p.wallDir = 1;
      }
    }

    // Animation state machine
    p.animTimer += dt;
    if (p.isDashing) {
      p.animState = 'dash';
    } else if (p.isAttacking) {
      p.animState = 'attack';
    } else if (p.isWallSliding) {
      p.animState = 'wall';
    } else if (!p.isGrounded) {
      p.animState = p.vy < 0 ? 'jump' : 'fall';
    } else if (Math.abs(p.vx) > 0.3) {
      p.animState = 'run';
      if (p.animTimer > 0.1) {
        p.animFrame++;
        p.animTimer = 0;
      }
    } else {
      p.animState = 'idle';
    }

    // Out of bounds check
    if (p.y > this.level.height * this.level.tileSize + 30) {
      const diffConfig = DIFFICULTY_CONFIGS[this.difficulty] || DIFFICULTY_CONFIGS.normal;
      if (diffConfig.damageTakenMultiplier === 0) {
        this.resetToCheckpoint();
        this.addFloatingText('SAVED!', p.x, p.y - 12, '#38bdf8');
      } else {
        this.hurtPlayer(p.maxHealth, 'Fell into the abyss!');
      }
    }
  }

  private breakBlocksInRect(rect: { x: number; y: number; w: number; h: number }) {
    const tileSize = this.level.tileSize;
    const minTx = Math.max(0, Math.floor(rect.x / tileSize));
    const maxTx = Math.min(this.level.width - 1, Math.floor((rect.x + rect.w) / tileSize));
    const minTy = Math.max(0, Math.floor(rect.y / tileSize));
    const maxTy = Math.min(this.level.height - 1, Math.floor((rect.y + rect.h) / tileSize));

    let brokeAny = false;
    for (let ty = minTy; ty <= maxTy; ty++) {
      for (let tx = minTx; tx <= maxTx; tx++) {
        if (this.level.tiles[ty][tx] === 'breakable') {
          this.level.tiles[ty][tx] = 'empty';
          brokeAny = true;
          const cx = tx * tileSize + tileSize / 2;
          const cy = ty * tileSize + tileSize / 2;
          this.createDeathExplosion(cx, cy, '#b45309');
          if (Math.random() < 0.35) {
            this.items.push({
              id: `brick_coin_${Date.now()}_${tx}_${ty}`,
              type: 'coin',
              x: tx * tileSize + 2,
              y: ty * tileSize + 2,
              w: 12,
              h: 12,
              collected: false,
              animTimer: 0,
              value: 100,
            });
          }
        }
      }
    }

    if (brokeAny) {
      soundManager.playExplosion();
      this.triggerScreenShake(3, 0.14);
    }
  }

  private deflectProjectilesInRect(rect: { x: number; y: number; w: number; h: number }) {
    for (let i = this.projectiles.length - 1; i >= 0; i--) {
      const proj = this.projectiles[i];
      if (proj.isPlayer) continue;
      const projBox = {
        x: proj.x - proj.radius,
        y: proj.y - proj.radius,
        w: proj.radius * 2,
        h: proj.radius * 2,
      };
      if (checkAABB(rect, projBox)) {
        proj.isPlayer = true;
        proj.homing = false;
        proj.splitOnHit = false;
        const nearestBoss = this.enemies.find((e) => e.isBoss);
        if (nearestBoss) {
          const tdx = nearestBoss.x + nearestBoss.w / 2 - proj.x;
          const tdy = nearestBoss.y + nearestBoss.h / 2 - proj.y;
          const tdist = Math.max(1, Math.hypot(tdx, tdy));
          const retSpeed = Math.max(5.5, Math.hypot(proj.vx, proj.vy) * 1.35);
          proj.vx = (tdx / tdist) * retSpeed;
          proj.vy = (tdy / tdist) * retSpeed;
        } else {
          proj.vx = -proj.vx * 1.4;
          proj.vy = proj.type === 'bomb' ? -2.2 : -proj.vy * 1.1;
        }
        proj.color = '#38bdf8';
        proj.damage = 3;
        proj.life = Math.max(proj.life, 1.4);
        soundManager.playCoin();
        this.player.score += 50;
        this.callbacks.onScoreUpdate(this.player.score, this.player.coins, this.player.keys);
        this.addFloatingText('DEFLECT!', proj.x, proj.y - 8, '#38bdf8');
        this.createDustParticle(proj.x, proj.y, '#38bdf8', 5);
      }
    }
  }

  private triggerAttack() {
    const p = this.player;
    p.isAttacking = true;
    p.attackTimer = 0.2;
    p.attackCooldown = this.heroType === 'rogue' ? 0.24 : 0.32;
    soundManager.playAttack();

    const reach = this.heroType === 'knight' ? 24 : 20;
    const slashRect = {
      x: p.facing === 'right' ? p.x + p.width : p.x - reach,
      y: p.y - 4,
      w: reach,
      h: p.height + 8,
    };

    // Slash particles
    for (let i = 0; i < 4; i++) {
      this.particles.push({
        x: slashRect.x + Math.random() * slashRect.w,
        y: slashRect.y + Math.random() * slashRect.h,
        vx: (p.facing === 'right' ? 2 : -2) + (Math.random() - 0.5) * 2,
        vy: (Math.random() - 0.5) * 2,
        size: 3,
        color: this.heroType === 'wizard' ? '#a855f7' : this.heroType === 'rogue' ? '#2dd4bf' : '#38bdf8',
        life: 0.15,
        maxLife: 0.15,
      });
    }

    // Wizard primary attack fires a quick short-range arcane bolt
    if (this.heroType === 'wizard') {
      const dir = p.facing === 'right' ? 1 : -1;
      this.projectiles.push({
        id: `spark_${Date.now()}_${Math.random()}`,
        x: p.x + (dir === 1 ? p.width + 2 : -6),
        y: p.y + 8,
        vx: dir * 5.0,
        vy: 0,
        radius: 4,
        color: '#a855f7',
        isPlayer: true,
        damage: 1,
        life: 0.34,
        maxLife: 0.34,
        type: 'fireball',
      });
    }

    // Break crates & deflect projectiles for Knight
    this.breakBlocksInRect(slashRect);
    if (this.heroType === 'knight') {
      this.deflectProjectilesInRect(slashRect);
    }

    // Check hit on enemies
    const meleeDmg = this.heroType === 'knight' ? 2 : 1.5;
    this.enemies.forEach((enemy) => {
      if (checkAABB(slashRect, enemy) && enemy.invulnerableTimer <= 0) {
        this.damageEnemy(enemy, meleeDmg);
      }
    });
  }

  private triggerSpecialAbility() {
    const p = this.player;
    const heroConfig = HERO_CLASSES[this.heroType];
    const skinConfig = SKIN_CONFIGS[this.skin] || SKIN_CONFIGS.vibrant;
    const cdMult = 1 - (skinConfig.capability.cooldownReduction || 0);
    p.specialCooldownTimer = heroConfig.specialCooldown * cdMult;

    if (this.heroType === 'knight') {
      // Shield Bash & Ground Slam
      p.isAttacking = true;
      p.isBashActive = true;
      this.bashTimer = 0.28;
      p.attackTimer = 0.3;
      p.invulnerableTimer = Math.max(p.invulnerableTimer, 0.3);
      p.vx = (p.facing === 'right' ? 1 : -1) * 5.6;
      soundManager.playExplosion();
      this.triggerScreenShake(4, 0.2);
      this.addFloatingText('SHIELD BASH!', p.x, p.y - 12, '#fbbf24');
    } else if (this.heroType === 'rogue') {
      // Shadow Dash
      p.isDashing = true;
      const dashMult = skinConfig.capability.dashDistanceMultiplier || 1.0;
      p.dashTimer = 0.22 * dashMult;
      p.invulnerableTimer = 0.26 * dashMult;
      soundManager.playDash();
      this.addFloatingText(dashMult > 1.1 ? 'HYPER DASH!' : 'SHADOW DASH!', p.x, p.y - 12, '#2dd4bf');
    } else if (this.heroType === 'wizard') {
      // Twin Arcane Fireballs
      soundManager.playFireball();
      const dir = p.facing === 'right' ? 1 : -1;
      [0, -1.1].forEach((vyOffset, idx) => {
        this.projectiles.push({
          id: `fb_${Date.now()}_${idx}`,
          x: p.x + (dir === 1 ? p.width + 4 : -12),
          y: p.y + 4,
          vx: dir * 5.8,
          vy: vyOffset,
          radius: idx === 0 ? 6 : 4,
          color: idx === 0 ? '#f97316' : '#38bdf8',
          isPlayer: true,
          damage: idx === 0 ? 3 : 2,
          life: 1.3,
          maxLife: 1.3,
          type: 'fireball',
        });
      });
      this.addFloatingText('PYRO BURST!', p.x, p.y - 12, '#f97316');
    }
  }

  // ----------------------------------------------------
  // ENEMY AI & COMBAT
  // ----------------------------------------------------
  private updateEnemies(dt: number) {
    const p = this.player;
    const diffConfig = DIFFICULTY_CONFIGS[this.difficulty] || DIFFICULTY_CONFIGS.normal;
    const speedMult = diffConfig.enemySpeedMultiplier;

    for (let i = this.enemies.length - 1; i >= 0; i--) {
      const e = this.enemies[i];
      if (e.invulnerableTimer > 0) e.invulnerableTimer -= dt;
      e.animTimer += dt;
      if (e.animTimer > 0.15) {
        e.animFrame++;
        e.animTimer = 0;
      }

      if (e.type === 'slime') {
        e.x += e.vx * speedMult;
        if (Math.abs(e.x - e.startX) > e.patrolRange) {
          e.vx = -e.vx;
          e.facing = e.vx > 0 ? 'right' : 'left';
        }
      } else if (e.type === 'skeleton') {
        const distToPlayer = Math.abs(p.x - e.x);
        const sameLevel = Math.abs(p.y - e.y) < 36;
        const aggroBoost = sameLevel && distToPlayer < 100 ? 1.45 : 1.0;
        if (sameLevel && distToPlayer < 100) {
          const desiredSign = p.x > e.x ? 1 : -1;
          e.vx = Math.abs(e.vx) * desiredSign;
          e.facing = desiredSign > 0 ? 'right' : 'left';
        }
        e.x += e.vx * speedMult * aggroBoost;
        if (Math.abs(e.x - e.startX) > e.patrolRange) {
          e.vx = -e.vx;
          e.facing = e.vx > 0 ? 'right' : 'left';
        }
      } else if (e.type === 'bat') {
        // Anchored sinusoidal flight (prevents vertical drift)
        e.x += e.vx * speedMult;
        const anchorY = e.baseY ?? e.y;
        const phase = parseInt(e.id.replace(/\D/g, '').slice(-2) || '0', 10);
        e.y = anchorY + Math.sin(this.levelTime * 4 + phase) * 10;
        if (Math.abs(e.x - e.startX) > e.patrolRange) {
          e.vx = -e.vx;
          e.facing = e.vx > 0 ? 'right' : 'left';
        }
      } else if (e.type === 'goblin') {
        if (e.attackCooldown !== undefined) {
          e.attackCooldown -= dt;
          if (e.attackCooldown <= 0 && Math.abs(p.x - e.x) < 260) {
            e.attackCooldown = Math.max(1.3, 2.4 / speedMult);
            const dir = p.x > e.x ? 1 : -1;
            e.facing = dir === 1 ? 'right' : 'left';
            this.projectiles.push({
              id: `bomb_${Date.now()}_${Math.random()}`,
              x: e.x + (dir === 1 ? e.w : -8),
              y: e.y + 4,
              vx: dir * 3.0 * speedMult,
              vy: -3.4,
              radius: 5,
              color: '#ef4444',
              isPlayer: false,
              damage: 1,
              life: 2.0,
              maxLife: 2.0,
              type: 'bomb',
            });
            soundManager.playFireball();
          }
        }
      } else if (e.type === 'boss_titan') {
        this.updateBossTitan(e, dt);
      }

      // Check Stomp Collision (Player jumping onto enemy head)
      const isPlayerFalling = p.vy > 0;
      const playerFeet = p.y + p.height;
      const enemyHead = e.y + 6;

      if (
        checkAABB(
          { x: p.x, y: p.y, w: p.width, h: p.height },
          { x: e.x, y: e.y, w: e.w, h: e.h }
        )
      ) {
        if (isPlayerFalling && playerFeet <= enemyHead + 8 && !p.isGrounded) {
          p.vy = -7.6;
          p.canDoubleJump = HERO_CLASSES[this.heroType].doubleJump;
          soundManager.playStomp();
          const skinConfig = SKIN_CONFIGS[this.skin] || SKIN_CONFIGS.vibrant;
          const stompDmg = 2 + (skinConfig.capability.stompDamageBonus || 0);
          this.damageEnemy(e, stompDmg);
          this.createDustParticle(e.x + e.w / 2, e.y, '#f59e0b', 8);

          if (skinConfig.id === 'nes_classic') {
            this.triggerScreenShake(4, 0.2);
            this.addFloatingText('QUAKE STOMP!', e.x, e.y - 12, '#ef4444');
            this.enemies.forEach((other) => {
              if (other !== e && Math.hypot(other.x - e.x, other.y - e.y) < 54) {
                this.damageEnemy(other, 1);
                this.createDustParticle(other.x + other.w / 2, other.y, '#ef4444', 4);
              }
            });
          } else {
            this.addFloatingText(`STOMP!`, e.x, e.y - 10, '#fde047');
          }
        } else if (p.invulnerableTimer <= 0 && !p.isDashing && !p.isBashActive) {
          this.hurtPlayer(1, 'Hit by ' + e.type);
        }
      }
    }
  }

  private updateBossTitan(boss: Enemy, dt: number) {
    const p = this.player;
    const diffConfig = DIFFICULTY_CONFIGS[this.difficulty] || DIFFICULTY_CONFIGS.normal;
    const speedMult = diffConfig.enemySpeedMultiplier;
    const bossCenterX = boss.x + boss.w / 2;
    const bossCenterY = boss.y + boss.h / 2;
    const playerCenterX = p.x + p.width / 2;
    const playerCenterY = p.y + p.height / 2;
    const dx = playerCenterX - bossCenterX;
    const dy = playerCenterY - bossCenterY;
    const dist = Math.max(1, Math.hypot(dx, dy));
    const dir = dx >= 0 ? 1 : -1;

    boss.facing = dir === 1 ? 'right' : 'left';

    // Phase 2 trigger at half HP
    if (boss.health <= boss.maxHealth / 2 && boss.bossPhase === 1) {
      boss.bossPhase = 2;
      this.triggerScreenShake(6, 0.45);
      this.addFloatingText('ENRAGED PHASE 2!', boss.x - 10, boss.y - 16, '#ef4444');
      soundManager.playExplosion();
      // Drop a recovery heart in phase 2
      this.items.push({
        id: `boss_heart_${Date.now()}`,
        type: 'heart',
        x: boss.startX,
        y: boss.y - 18,
        w: 12,
        h: 12,
        collected: false,
        animTimer: 0,
        value: 1,
      });
    }

    const isPhase2 = boss.bossPhase === 2;
    const minX = this.level.tileSize * 2;
    const maxX = (this.level.width - 2) * this.level.tileSize - boss.w;
    const anchorY = boss.baseY ?? boss.y;
    const minY = Math.max(this.level.tileSize * 3, anchorY - 48);
    const maxY = Math.min((this.level.height - 4) * this.level.tileSize - boss.h, anchorY + 42);

    // State machine: patrol/pursuit -> alert telegraph -> dash charge
    if (boss.state === 'alert') {
      boss.stateTimer -= dt;
      // Hover jitter while charging up
      boss.y = Math.max(minY, Math.min(maxY, boss.y + Math.sin(this.levelTime * 28) * 0.8));
      if (boss.stateTimer <= 0) {
        boss.state = 'charge';
        boss.stateTimer = isPhase2 ? 0.6 : 0.48;
        const chargeSpeed = (isPhase2 ? 4.4 : 3.4) * speedMult;
        boss.vx = (dx / dist) * chargeSpeed;
        boss.vy = (dy / dist) * (chargeSpeed * 0.65);
        this.addFloatingText('TITAN CHARGE!', boss.x, boss.y - 12, '#f97316');
        soundManager.playDash();
      }
    } else if (boss.state === 'charge') {
      boss.stateTimer -= dt;
      boss.x = Math.max(minX, Math.min(maxX, boss.x + boss.vx));
      boss.y = Math.max(minY, Math.min(maxY, boss.y + boss.vy));
      if (Math.random() > 0.45) {
        this.createDustParticle(bossCenterX, bossCenterY, '#ef4444', 2);
      }
      if (boss.stateTimer <= 0) {
        boss.state = 'patrol';
      }
    } else {
      // Aggressive active pursuit toward player horizontally + altitude tracking
      const chaseSpeed = (isPhase2 ? 1.85 : 1.3) * speedMult;
      if (Math.abs(dx) > 18) {
        boss.vx = dir * chaseSpeed;
        boss.x = Math.max(minX, Math.min(maxX, boss.x + boss.vx));
      }
      const desiredY = Math.max(minY, Math.min(maxY, playerCenterY - boss.h / 2));
      const yDiff = desiredY - boss.y;
      boss.y += Math.sign(yDiff) * Math.min(Math.abs(yDiff), (isPhase2 ? 1.15 : 0.75) * speedMult);
    }

    // Attack Rotation: Homing Armor Plates, Aimed Triple Shard Barrage, Cluster Armor Bomb, or Charge Lock-On
    if (boss.attackCooldown !== undefined) {
      boss.attackCooldown -= dt;
      if (boss.attackCooldown <= 0 && boss.state === 'patrol') {
        const pattern = boss.attackPattern ?? 0;
        boss.attackPattern = (pattern + 1) % 4;
        boss.attackCooldown = (isPhase2 ? 1.4 : 2.1) / Math.max(0.8, speedMult * 0.9);

        if (pattern === 0) {
          // Pattern 0: Homing Armor Plates (actively curve & chase player!)
          const armorCount = isPhase2 ? 2 : 1;
          for (let a = 0; a < armorCount; a++) {
            const spreadAngle = armorCount === 1 ? 0 : (a === 0 ? -0.35 : 0.35);
            const baseAngle = Math.atan2(dy, dx) + spreadAngle;
            const speed = (isPhase2 ? 3.5 : 3.0) * speedMult;
            this.projectiles.push({
              id: `armor_homing_${Date.now()}_${a}_${Math.random()}`,
              x: bossCenterX + (a === 0 ? -12 : 12),
              y: boss.y + 10,
              vx: Math.cos(baseAngle) * speed,
              vy: Math.sin(baseAngle) * speed,
              radius: 7,
              color: '#f97316',
              isPlayer: false,
              damage: 1,
              life: isPhase2 ? 3.2 : 2.6,
              maxLife: isPhase2 ? 3.2 : 2.6,
              type: 'armor',
              homing: true,
              homingStrength: isPhase2 ? 0.13 : 0.095,
            });
          }
          this.addFloatingText('SEEKING ARMOR!', boss.x, boss.y - 10, '#f97316');
          soundManager.playFireball();
        } else if (pattern === 1) {
          // Pattern 1: Aimed Armor Shard Fan straight at player
          const baseAngle = Math.atan2(dy, dx);
          const offsets = isPhase2 ? [-0.28, 0, 0.28] : [-0.2, 0.2];
          const boltSpeed = (isPhase2 ? 4.8 : 4.1) * speedMult;
          offsets.forEach((off, idx) => {
            const ang = baseAngle + off;
            this.projectiles.push({
              id: `armor_fan_${Date.now()}_${idx}_${Math.random()}`,
              x: bossCenterX,
              y: bossCenterY,
              vx: Math.cos(ang) * boltSpeed,
              vy: Math.sin(ang) * boltSpeed,
              radius: 6,
              color: isPhase2 ? '#ef4444' : '#38bdf8',
              isPlayer: false,
              damage: 1,
              life: 2.2,
              maxLife: 2.2,
              type: idx === 1 ? 'laser' : 'armor',
              homing: isPhase2 && idx === 1,
              homingStrength: 0.06,
            });
          });
          soundManager.playExplosion();
        } else if (pattern === 2) {
          // Pattern 2: Ballistic Cluster Armor Bomb aimed at player's X + Homing Armor Guard
          const throwVx = Math.max(-5.0, Math.min(5.0, dx / 28));
          this.projectiles.push({
            id: `boss_bomb_${Date.now()}_${Math.random()}`,
            x: bossCenterX,
            y: boss.y + 6,
            vx: throwVx,
            vy: -4.4,
            radius: 7,
            color: '#f97316',
            isPlayer: false,
            damage: 1,
            life: 2.5,
            maxLife: 2.5,
            type: 'bomb',
            splitOnHit: true,
          });
          if (isPhase2) {
            const ang = Math.atan2(dy, dx);
            this.projectiles.push({
              id: `armor_follow_${Date.now()}_${Math.random()}`,
              x: bossCenterX,
              y: bossCenterY,
              vx: Math.cos(ang) * 3.3 * speedMult,
              vy: Math.sin(ang) * 3.3 * speedMult,
              radius: 6,
              color: '#ef4444',
              isPlayer: false,
              damage: 1,
              life: 2.8,
              maxLife: 2.8,
              type: 'armor',
              homing: true,
              homingStrength: 0.11,
            });
          }
          soundManager.playFireball();
        } else {
          // Pattern 3: Telegraph Charge Surge directly toward the player
          boss.state = 'alert';
          boss.stateTimer = isPhase2 ? 0.36 : 0.48;
          this.addFloatingText('LOCK ON!', boss.x + 4, boss.y - 12, '#ef4444');
        }
      }
    }

    if (this.callbacks.onBossHealthUpdate) {
      this.callbacks.onBossHealthUpdate(boss.health, boss.maxHealth, 'The Iron Titan');
    }
  }

  public damageEnemy(enemy: Enemy, damage: number) {
    enemy.health -= damage;
    enemy.invulnerableTimer = 0.18;
    this.hitStopTimer = enemy.isBoss ? 0.04 : 0.028;
    soundManager.playStomp();
    this.addFloatingText(`-${Math.ceil(damage)}`, enemy.x + enemy.w / 2, enemy.y - 6, '#ef4444');

    if (enemy.isBoss && this.callbacks.onBossHealthUpdate) {
      this.callbacks.onBossHealthUpdate(Math.max(0, enemy.health), enemy.maxHealth, 'The Iron Titan');
    }

    if (enemy.health <= 0) {
      soundManager.playExplosion();
      const nextCombo = (this.player.comboCount || 0) + 1;
      this.player.comboCount = nextCombo;
      this.player.comboTimer = 3.5;
      this.callbacks.onComboUpdate?.(nextCombo);

      const comboMult = Math.min(4, 1 + (nextCombo - 1) * 0.5);
      const pts = Math.round((enemy.isBoss ? 2000 : 300) * comboMult);
      this.player.score += pts;
      this.callbacks.onScoreUpdate(this.player.score, this.player.coins, this.player.keys);
      const label = nextCombo > 1 ? `+${pts} (${nextCombo}x!)` : `+${pts}`;
      this.addFloatingText(label, enemy.x, enemy.y - 12, '#fbbf24');
      this.createDeathExplosion(enemy.x + enemy.w / 2, enemy.y + enemy.h / 2, '#f59e0b');

      if (Math.random() > 0.35 || enemy.isBoss) {
        this.items.push({
          id: `drop_${Date.now()}_${Math.random()}`,
          type: enemy.isBoss ? 'gem' : 'coin',
          x: enemy.x + enemy.w / 2 - 6,
          y: enemy.y + enemy.h / 2 - 6,
          w: 12,
          h: 12,
          collected: false,
          animTimer: 0,
          value: enemy.isBoss ? 500 : 100,
        });
      }

      const idx = this.enemies.indexOf(enemy);
      if (idx !== -1) {
        this.enemies.splice(idx, 1);
      }

      if (enemy.isBoss) {
        this.addFloatingText('BOSS SLAIN!', enemy.x, enemy.y - 24, '#22c55e');
        this.addTimeout(() => {
          this.completeLevel();
        }, 1400);
      }
    }
  }

  public hurtPlayer(damage: number, reason = '') {
    const p = this.player;
    if (p.invulnerableTimer > 0 || this.isGameOver || this.isCompleted) return;

    const diffConfig = DIFFICULTY_CONFIGS[this.difficulty] || DIFFICULTY_CONFIGS.normal;
    if (diffConfig.damageTakenMultiplier === 0) {
      p.invulnerableTimer = 0.6;
      this.addFloatingText('IMMORTAL', p.x, p.y - 10, '#38bdf8');
      return;
    }

    const finalDamage = Math.max(1, Math.round(damage * diffConfig.damageTakenMultiplier));

    p.health -= finalDamage;
    p.invulnerableTimer = 1.2;
    p.vy = -4.0;
    p.vx = p.facing === 'right' ? -2.5 : 2.5;

    soundManager.playPlayerHurt();
    this.triggerScreenShake(5, 0.25);
    this.addFloatingText(`-${finalDamage} HP`, p.x, p.y - 10, '#ef4444');
    this.callbacks.onPlayerHurt(p.health, p.maxHealth);

    if (p.health <= 0) {
      this.gameOver();
    }
  }

  private gameOver() {
    this.isGameOver = true;
    soundManager.playExplosion();
    this.addFloatingText('GAME OVER', this.player.x, this.player.y - 16, '#ef4444');
    this.addTimeout(() => {
      this.callbacks.onGameOver();
    }, 1200);
  }

  public completeLevel() {
    if (this.isCompleted) return;
    this.isCompleted = true;
    soundManager.playVictory();
    this.addFloatingText('STAGE CLEAR!', this.player.x, this.player.y - 20, '#22c55e');

    const diffConfig = DIFFICULTY_CONFIGS[this.difficulty] || DIFFICULTY_CONFIGS.normal;
    const baseScore = this.player.score + Math.max(0, Math.floor((this.level.targetTime - this.levelTime) * 50));
    const finalScore = Math.round(baseScore * diffConfig.scoreMultiplier);

    this.addTimeout(() => {
      this.callbacks.onLevelComplete(this.levelTime, finalScore, this.player.coins);
    }, 1500);
  }

  // ----------------------------------------------------
  // PROJECTILES & PARTICLES
  // ----------------------------------------------------
  private updateProjectiles(dt: number) {
    const p = this.player;
    const tileSize = this.level.tileSize;

    for (let i = this.projectiles.length - 1; i >= 0; i--) {
      const proj = this.projectiles[i];
      proj.life -= dt;

      // Active player-tracking steering for Titan homing armor projectiles
      if (!proj.isPlayer && proj.homing && proj.life > 0.25) {
        const targetX = p.x + p.width / 2;
        const targetY = p.y + p.height / 2;
        const tdx = targetX - proj.x;
        const tdy = targetY - proj.y;
        const tdist = Math.max(1, Math.hypot(tdx, tdy));
        const speed = Math.max(2.6, Math.hypot(proj.vx, proj.vy));
        const desiredVx = (tdx / tdist) * speed;
        const desiredVy = (tdy / tdist) * speed;
        const steer = proj.homingStrength ?? 0.1;
        proj.vx += (desiredVx - proj.vx) * steer;
        proj.vy += (desiredVy - proj.vy) * steer;
        // Re-normalize to preserve projectile momentum
        const newSpeed = Math.max(0.01, Math.hypot(proj.vx, proj.vy));
        proj.vx = (proj.vx / newSpeed) * speed;
        proj.vy = (proj.vy / newSpeed) * speed;

        if (Math.random() > 0.65) {
          this.particles.push({
            x: proj.x,
            y: proj.y,
            vx: (Math.random() - 0.5) * 0.8,
            vy: (Math.random() - 0.5) * 0.8,
            size: 2,
            color: proj.color,
            life: 0.2,
            maxLife: 0.2,
          });
        }
      }

      proj.x += proj.vx;
      proj.y += proj.vy;

      if (proj.type === 'bomb') {
        proj.vy += 0.2; // bomb gravity
      }

      // Check wall collision
      const tx = Math.floor(proj.x / tileSize);
      const ty = Math.floor(proj.y / tileSize);
      if (
        ty >= 0 &&
        ty < this.level.height &&
        tx >= 0 &&
        tx < this.level.width
      ) {
        const hitTile = this.level.tiles[ty][tx];
        if (hitTile === 'breakable' && proj.isPlayer) {
          this.breakBlocksInRect({ x: tx * tileSize, y: ty * tileSize, w: tileSize, h: tileSize });
          this.projectiles.splice(i, 1);
          continue;
        }
        if (hitTile === 'solid' || hitTile === 'breakable' || hitTile === 'ice' || hitTile === 'door' || hitTile === 'door_body') {
          this.createDeathExplosion(proj.x, proj.y, proj.color);
          // Cluster armor bomb splits into 2 tracking armor shards on surface impact
          if (!proj.isPlayer && proj.splitOnHit) {
            const spawnY = Math.min(proj.y - 8, ty * tileSize - 6);
            const pCenterX = p.x + p.width / 2;
            const pCenterY = p.y + p.height / 2;
            const baseAng = Math.atan2(pCenterY - spawnY, pCenterX - proj.x);
            [-0.4, 0.4].forEach((offset, sIdx) => {
              const ang = baseAng + offset;
              this.projectiles.push({
                id: `shard_${Date.now()}_${sIdx}_${Math.random()}`,
                x: proj.x,
                y: spawnY,
                vx: Math.cos(ang) * 2.9,
                vy: Math.min(-1.5, Math.sin(ang) * 2.9),
                radius: 5,
                color: '#ef4444',
                isPlayer: false,
                damage: 1,
                life: 1.9,
                maxLife: 1.9,
                type: 'armor',
                homing: true,
                homingStrength: 0.08,
              });
            });
          }
          this.projectiles.splice(i, 1);
          continue;
        }
      }

      // Check player collision if enemy projectile
      if (!proj.isPlayer) {
        if (
          checkAABB(
            { x: p.x, y: p.y, w: p.width, h: p.height },
            { x: proj.x - proj.radius, y: proj.y - proj.radius, w: proj.radius * 2, h: proj.radius * 2 }
          )
        ) {
          if (p.invulnerableTimer <= 0 && !p.isDashing) {
            this.hurtPlayer(proj.damage, 'Enemy Projectile');
            this.createDeathExplosion(proj.x, proj.y, proj.color);
            this.projectiles.splice(i, 1);
            continue;
          }
        }
      } else {
        // Player projectile hitting enemy
        for (let j = 0; j < this.enemies.length; j++) {
          const enemy = this.enemies[j];
          if (
            checkAABB(
              { x: enemy.x, y: enemy.y, w: enemy.w, h: enemy.h },
              { x: proj.x - proj.radius, y: proj.y - proj.radius, w: proj.radius * 2, h: proj.radius * 2 }
            ) &&
            enemy.invulnerableTimer <= 0
          ) {
            this.damageEnemy(enemy, proj.damage);
            this.createDeathExplosion(proj.x, proj.y, proj.color);
            this.projectiles.splice(i, 1);
            break;
          }
        }
      }

      if (proj.life <= 0) {
        this.projectiles.splice(i, 1);
      }
    }
  }

  private updateItemsAndObjects(dt: number) {
    const p = this.player;
    const skinConfig = SKIN_CONFIGS[this.skin] || SKIN_CONFIGS.vibrant;
    const magnetRadius = skinConfig.capability.magnetRadius || 0;
    const crystalMultiplier = skinConfig.capability.crystalValueMultiplier || 1.0;

    // Collectibles
    for (let i = 0; i < this.items.length; i++) {
      const item = this.items[i];
      if (item.collected) continue;
      item.animTimer += dt;

      // GameBoy DMG-01: Coin & Gem Magnet Capability
      if (magnetRadius > 0 && (item.type === 'coin' || item.type === 'gem')) {
        const dx = p.x + p.width / 2 - (item.x + item.w / 2);
        const dy = p.y + p.height / 2 - (item.y + item.h / 2);
        const dist = Math.hypot(dx, dy);
        if (dist < magnetRadius && dist > 1) {
          item.x += (dx / dist) * 2.8;
          item.y += (dy / dist) * 2.8;
        }
      }

      if (checkAABB({ x: p.x, y: p.y, w: p.width, h: p.height }, item)) {
        item.collected = true;
        if (item.type === 'coin') {
          p.coins += 1;
          const scoreGain = Math.round(item.value * crystalMultiplier);
          p.score += scoreGain;
          soundManager.playCoin();
          this.addFloatingText(`+${scoreGain}`, item.x, item.y - 8, '#fde047');
        } else if (item.type === 'gem') {
          p.coins += 5;
          const scoreGain = Math.round(item.value * crystalMultiplier);
          p.score += scoreGain;
          soundManager.playGem();
          this.addFloatingText(`+${scoreGain} GEM!`, item.x, item.y - 8, '#67e8f9');
        } else if (item.type === 'heart') {
          p.health = Math.min(p.maxHealth, p.health + 1);
          soundManager.playGem();
          this.addFloatingText('+1 HP', item.x, item.y - 8, '#f87171');
          this.callbacks.onPlayerHurt(p.health, p.maxHealth);
        } else if (item.type === 'key') {
          p.keys += 1;
          soundManager.playCheckpoint();
          this.addFloatingText('+1 KEY!', item.x, item.y - 8, '#fbbf24');
        }
        this.callbacks.onScoreUpdate(p.score, p.coins, p.keys);
      }
    }

    // Interactive Objects
    for (let i = 0; i < this.interactiveObjs.length; i++) {
      const obj = this.interactiveObjs[i];

      if (obj.type === 'checkpoint' && !obj.state) {
        if (checkAABB({ x: p.x, y: p.y, w: p.width, h: p.height }, obj)) {
          obj.state = true;
          this.lastCheckpoint = {
            x: Math.floor(obj.x / this.level.tileSize),
            y: Math.floor(obj.y / this.level.tileSize),
          };
          soundManager.playCheckpoint();
          this.addFloatingText('CHECKPOINT!', obj.x - 10, obj.y - 12, '#38bdf8');
          this.createDustParticle(obj.x + 8, obj.y, '#38bdf8', 12);
        }
      } else if (obj.type === 'door') {
        if (!obj.state) {
          const proximityBox = { x: obj.x - 4, y: obj.y, w: obj.w + 8, h: obj.h };
          if (checkAABB({ x: p.x, y: p.y, w: p.width, h: p.height }, proximityBox)) {
            if (p.keys > 0) {
              obj.state = true;
              p.keys -= 1;
              const dr = obj.data?.r;
              const dc = obj.data?.c;
              if (dr !== undefined && dc !== undefined) {
                this.level.tiles[dr][dc] = 'empty';
                if (dr + 1 < this.level.height && this.level.tiles[dr + 1][dc] === 'door_body') {
                  this.level.tiles[dr + 1][dc] = 'empty';
                }
              }
              soundManager.playCheckpoint();
              this.createDustParticle(obj.x + obj.w / 2, obj.y + obj.h / 2, '#fbbf24', 10);
              this.addFloatingText('DOOR UNLOCKED!', obj.x - 12, obj.y - 10, '#fbbf24');
              this.callbacks.onScoreUpdate(p.score, p.coins, p.keys);
            } else if (this.doorHintCooldown <= 0) {
              this.doorHintCooldown = 1.6;
              this.addFloatingText('FIND KEY!', obj.x - 10, obj.y - 10, '#fbbf24');
            }
          }
        }
      } else if (obj.type === 'exit') {
        if (checkAABB({ x: p.x, y: p.y, w: p.width, h: p.height }, obj)) {
          this.completeLevel();
        }
      }
    }
  }

  private updateParticles(dt: number) {
    for (let i = this.particles.length - 1; i >= 0; i--) {
      const pt = this.particles[i];
      pt.life -= dt;
      pt.x += pt.vx;
      pt.y += pt.vy;
      pt.vy += pt.gravity || 0.1;
      if (pt.life <= 0) {
        this.particles.splice(i, 1);
      }
    }

    for (let i = this.floatingTexts.length - 1; i >= 0; i--) {
      const ft = this.floatingTexts[i];
      ft.life -= dt;
      ft.y -= 0.6;
      if (ft.life <= 0) {
        this.floatingTexts.splice(i, 1);
      }
    }
  }

  private updateCamera(dt: number) {
    // Smooth lerp camera to center on player
    const viewW = this.canvas.width;
    const viewH = this.canvas.height;
    const targetX = this.player.x + this.player.width / 2 - viewW / 2;
    const targetY = this.player.y + this.player.height / 2 - viewH / 2;

    const levelMaxX = this.level.width * this.level.tileSize - viewW;
    const levelMaxY = this.level.height * this.level.tileSize - viewH;

    this.camera.targetX = Math.max(0, Math.min(levelMaxX, targetX));
    this.camera.targetY = Math.max(0, Math.min(levelMaxY, targetY));

    this.camera.x += (this.camera.targetX - this.camera.x) * 0.12;
    this.camera.y += (this.camera.targetY - this.camera.y) * 0.12;

    // Screen Shake
    if (this.screenShake.timer > 0) {
      this.screenShake.timer -= dt;
    }
  }

  public triggerScreenShake(intensity: number, duration: number) {
    this.screenShake.intensity = intensity;
    this.screenShake.timer = duration;
  }

  public addFloatingText(text: string, x: number, y: number, color: string) {
    this.floatingTexts.push({
      id: `ft_${Date.now()}_${Math.random()}`,
      text,
      x,
      y,
      color,
      life: 0.8,
      maxLife: 0.8,
    });
  }

  public createDustParticle(x: number, y: number, color: string, count: number) {
    for (let i = 0; i < count; i++) {
      this.particles.push({
        x,
        y,
        vx: (Math.random() - 0.5) * 2.2,
        vy: -Math.random() * 1.5,
        size: Math.floor(Math.random() * 3) + 2,
        color,
        life: 0.25 + Math.random() * 0.2,
        maxLife: 0.45,
        gravity: 0.05,
      });
    }
  }

  public createDeathExplosion(x: number, y: number, color: string) {
    for (let i = 0; i < 14; i++) {
      const angle = (Math.PI * 2 * i) / 14;
      const speed = Math.random() * 3 + 1.5;
      this.particles.push({
        x,
        y,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed,
        size: Math.floor(Math.random() * 4) + 2,
        color,
        life: 0.4 + Math.random() * 0.2,
        maxLife: 0.6,
        gravity: 0.08,
      });
    }
  }

  // ----------------------------------------------------
  // RENDER PIPELINE
  // ----------------------------------------------------
  public render() {
    const ctx = this.ctx;
    const w = this.canvas.width;
    const h = this.canvas.height;

    ctx.save();
    ctx.imageSmoothingEnabled = false;

    // Background clearing & Parallax background
    this.renderParallaxBackground(ctx, w, h);

    // Apply Camera & Screen Shake
    let camX = Math.floor(this.camera.x);
    let camY = Math.floor(this.camera.y);

    if (this.screenShake.timer > 0) {
      const shakeOffset = (Math.random() - 0.5) * this.screenShake.intensity * 2;
      camX += shakeOffset;
      camY += shakeOffset;
    }

    ctx.translate(-camX, -camY);

    // Render Tilemap
    const tileSize = this.level.tileSize;
    const startCol = Math.max(0, Math.floor(camX / tileSize));
    const endCol = Math.min(this.level.width - 1, Math.ceil((camX + w) / tileSize));
    const startRow = Math.max(0, Math.floor(camY / tileSize));
    const endRow = Math.min(this.level.height - 1, Math.ceil((camY + h) / tileSize));

    for (let r = startRow; r <= endRow; r++) {
      for (let c = startCol; c <= endCol; c++) {
        const tile = this.level.tiles[r][c];
        drawTile(ctx, tile, c * tileSize, r * tileSize, tileSize, this.level.biome);
      }
    }

    // Render Moving Platforms
    this.movingPlatforms.forEach((plat) => {
      drawMovingPlatform(ctx, plat.x, plat.y, plat.w, plat.h, plat.type, this.level.biome);
    });

    // Render Interactive Objects
    this.interactiveObjs.forEach((obj) => {
      if (obj.type === 'door') {
        drawDoor(ctx, obj.x, obj.y, obj.w, obj.h, obj.state);
      } else if (obj.type === 'checkpoint') {
        drawCheckpoint(ctx, obj.x, obj.y, obj.state);
      } else if (obj.type === 'exit') {
        drawExitPortal(ctx, obj.x, obj.y, obj.w, obj.h);
      }
    });

    // Render Collectible Items
    this.items.forEach((item) => {
      if (item.collected) return;
      if (item.type === 'coin') {
        drawCoin(ctx, item.x, item.y, item.w, item.animTimer);
      } else if (item.type === 'gem') {
        drawGem(ctx, item.x, item.y, item.w);
      } else if (item.type === 'heart') {
        drawHeart(ctx, item.x, item.y, item.w);
      } else if (item.type === 'key') {
        drawKey(ctx, item.x, item.y, item.w);
      }
    });

    // Render Enemies
    this.enemies.forEach((enemy) => {
      drawEnemy(ctx, enemy);
    });

    // Render Player
    drawHero(
      ctx,
      this.player.heroClass,
      this.player.x,
      this.player.y,
      this.player.facing,
      this.player.animState,
      this.player.animFrame,
      this.player.invulnerableTimer > 0,
      this.player.isDashing,
      Boolean(this.player.isBashActive)
    );

    // Render Projectiles
    this.projectiles.forEach((proj) => {
      if (proj.type === 'armor') {
        // Spinning spiked iron armor plate thrown by Titan
        ctx.save();
        ctx.translate(proj.x, proj.y);
        ctx.rotate(this.levelTime * 14);
        if (proj.homing && !proj.isPlayer) {
          ctx.strokeStyle = '#fef08a';
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.arc(0, 0, proj.radius + 2, 0, Math.PI * 2);
          ctx.stroke();
        }
        ctx.fillStyle = '#475569';
        ctx.fillRect(-proj.radius, -proj.radius, proj.radius * 2, proj.radius * 2);
        ctx.fillStyle = proj.color;
        ctx.fillRect(-proj.radius + 2, -proj.radius + 2, proj.radius * 2 - 4, proj.radius * 2 - 4);
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(-1.5, -1.5, 3, 3);
        ctx.restore();
      } else if (proj.type === 'laser') {
        const angle = Math.atan2(proj.vy, proj.vx);
        ctx.save();
        ctx.translate(proj.x, proj.y);
        ctx.rotate(angle);
        ctx.fillStyle = proj.color;
        ctx.fillRect(-proj.radius * 1.4, -3, proj.radius * 2.8, 6);
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(-proj.radius, -1.5, proj.radius * 2, 3);
        ctx.restore();
      } else {
        ctx.fillStyle = proj.color;
        ctx.beginPath();
        ctx.arc(proj.x, proj.y, proj.radius, 0, Math.PI * 2);
        ctx.fill();
        if (proj.type === 'bomb') {
          ctx.fillStyle = '#fef08a';
          ctx.fillRect(proj.x - 1, proj.y - proj.radius - 2, 2, 3);
        }
      }
    });

    // Render Particles
    this.particles.forEach((pt) => {
      ctx.fillStyle = pt.color;
      ctx.fillRect(Math.floor(pt.x), Math.floor(pt.y), pt.size, pt.size);
    });

    // Render Floating Text
    this.floatingTexts.forEach((ft) => {
      ctx.font = '8px "Press Start 2P", monospace';
      ctx.fillStyle = '#000000';
      ctx.fillText(ft.text, ft.x - 1, ft.y + 1);
      ctx.fillStyle = ft.color;
      ctx.fillText(ft.text, ft.x, ft.y);
    });

    ctx.restore();
  }

  private renderParallaxBackground(ctx: CanvasRenderingContext2D, w: number, h: number) {
    const biome = this.level.biome;

    if (biome === 'emerald') {
      // Lush sky + pixel clouds + mountains
      ctx.fillStyle = '#0c1a2e'; // Midnight blue top
      ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = '#1e3a5f';
      ctx.fillRect(0, h * 0.35, w, h * 0.65);

      // Distant mountain silhouettes (moves at 0.1x speed)
      const mOffsetX = (this.camera.x * 0.1) % 120;
      ctx.fillStyle = '#0f2942';
      for (let i = -1; i < w / 120 + 2; i++) {
        const mx = i * 120 - mOffsetX;
        ctx.beginPath();
        ctx.moveTo(mx, h);
        ctx.lineTo(mx + 60, h - 80);
        ctx.lineTo(mx + 120, h);
        ctx.fill();
      }

      // Glowing Moon
      ctx.fillStyle = '#fef08a';
      ctx.beginPath();
      ctx.arc(w - 60, 45, 18, 0, Math.PI * 2);
      ctx.fill();
    } else if (biome === 'caverns') {
      // Dark cavern background
      ctx.fillStyle = '#050711';
      ctx.fillRect(0, 0, w, h);
      // Faint crystal stalactites in background
      ctx.fillStyle = '#0b1329';
      for (let x = 0; x < w; x += 40) {
        ctx.fillRect(x, 0, 14, 30);
      }
    } else if (biome === 'magma') {
      // Molten orange glow
      ctx.fillStyle = '#1c0a06';
      ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = '#431407';
      ctx.fillRect(0, h * 0.5, w, h * 0.5);
      // Rising ember particles
      ctx.fillStyle = '#ea580c';
      const emberT = Date.now() / 400;
      for (let i = 0; i < 8; i++) {
        const ex = ((i * 57 + emberT * 20) % w);
        const ey = h - ((i * 33 + emberT * 40) % (h * 0.7));
        ctx.fillRect(ex, ey, 2, 2);
      }
    } else if (biome === 'frost') {
      // Frostpeak Arctic Twilight with starry skies & falling snow
      ctx.fillStyle = '#030712';
      ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = '#0f172a';
      ctx.fillRect(0, h * 0.4, w, h * 0.6);

      // Distant Glacier Peaks
      const mOffsetX = (this.camera.x * 0.12) % 100;
      ctx.fillStyle = '#1e293b';
      for (let i = -1; i < w / 100 + 2; i++) {
        const mx = i * 100 - mOffsetX;
        ctx.beginPath();
        ctx.moveTo(mx, h);
        ctx.lineTo(mx + 50, h - 90);
        ctx.lineTo(mx + 100, h);
        ctx.fill();
      }

      // Aurora Borealis Ribbon
      ctx.fillStyle = 'rgba(56, 189, 248, 0.15)';
      ctx.beginPath();
      ctx.moveTo(0, 30);
      for (let x = 0; x <= w; x += 30) {
        ctx.lineTo(x, 25 + Math.sin((x + Date.now() / 200) / 40) * 12);
      }
      ctx.lineTo(w, 55);
      ctx.lineTo(0, 55);
      ctx.closePath();
      ctx.fill();

      // Falling Snow Particles
      ctx.fillStyle = '#ffffff';
      const snowT = Date.now() / 300;
      for (let i = 0; i < 16; i++) {
        const sx = ((i * 37 + snowT * 15) % w);
        const sy = ((i * 29 + snowT * 35) % h);
        ctx.fillRect(sx, sy, 2, 2);
      }
    } else {
      // Cyber Matrix Grid
      ctx.fillStyle = '#05050a';
      ctx.fillRect(0, 0, w, h);
      ctx.strokeStyle = '#082f49';
      ctx.lineWidth = 1;
      const gridOffset = (this.camera.x * 0.2) % 32;
      for (let x = -gridOffset; x < w; x += 32) {
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, h);
        ctx.stroke();
      }
    }
  }
}
