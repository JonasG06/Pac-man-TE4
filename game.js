'use strict';

/**
 * Mini Pac-Man (förenklad) – uppdaterad enligt önskemål:
 * - Fast 28x31-labyrint (symmetrisk) från bifogad bild
 * - Pellets endast där bilden har pellets
 * - 2 wraps (vänster↔höger tunnlar på 2 rader => 4 ändar)
 * - Anti-collision för spöken (ingen delad tile, ingen "swap" i samma tick)
 * - Vid träff och liv kvar: paus + 3 blink vid död + reset + 3 blink vid spawn
 */

const CONFIG = Object.freeze({
  width: 28,
  height: 31,

  playerStepMs: 120,
  ghostStepMs: 170,

  pelletScore: 10,
  winLifeBonus: 100,

  livesStart: 3,

  blinkIntervalMs: 140,
  blinksPerPhase: 3, // 3 gånger vid död + 3 gånger vid spawn
});

const CellType = Object.freeze({ WALL: 1, FLOOR: 0 });

const Direction = Object.freeze({
  UP:    { dx: 0, dy: -1, name: 'UP' },
  DOWN:  { dx: 0, dy: 1,  name: 'DOWN' },
  LEFT:  { dx: -1,dy: 0,  name: 'LEFT' },
  RIGHT: { dx: 1, dy: 0,  name: 'RIGHT' },
});
const ALL_DIRS = [Direction.UP, Direction.DOWN, Direction.LEFT, Direction.RIGHT];

/**
 * MAZE (31 rader x 28 kolumner)
 * '#' = vägg, '.' = golv
 * OBS: Endast två wrap-tunnlar har '.' i kanten (raderna i WRAP_ROWS).
 */
const MAZE = Object.freeze([
  '############################',
  '#......##..........##......#',
  '#.####.##.########.##.####.#',
  '#.####.##.########.##.####.#',
  '#..........................#',
  '###.##.#####.##.#####.##.###',
  '###.##.#...#.##.#...#.##.###',
  '###.##.#####.##.#####.##.###',
  '....##.......##.......##....', // wrap tunnel (1)
  '###.####...#######..####.###',
  '###.####...#######..####.###',
  '###.##................##.###',
  '###.##.###.##..##.###.##.###',
  '###.##.###.#....#.###.##.###',
  '###.##.....#....#.....##.###',
  '###.##.....#....#.....##.###',
  '###.##.###.######.###.##.###',
  '.......##..........##.......', // wrap tunnel (2)
  '###.#######.####.#######.###',
  '###.#######.####.#######.###',
  '###.##................##.###',
  '###.##.###.######.###.##.###',
  '###.##.###.######.###.##.###',
  '#..........................#',
  '#.####.##.########.##.####.#',
  '#.####.##.########.##.####.#',
  '#...##................##...#',
  '###.##.#####.##.#####.##.###',
  '###.##.#####.##.#####.##.###',
  '#..........................#',
  '############################',
]);

/**
 * PELLET_MAP – exakt var pellets finns i bilden.
 * 'o' = pellet, ' ' = ingen pellet
 */
const PELLET_MAP = Object.freeze([
  '                            ',
  ' oooooo  oooooooooo  oooooo ',
  ' o    o  o        o  o    o ',
  ' o    o  o        o  o    o ',
  ' oooooooooooooooooooooooooo ',
  '   o  o     o  o     o  o   ',
  '   o  o     o  o     o  o   ',
  '   o  o     o  o     o  o   ',
  'oooo  ooooooo  ooooooo  oooo',
  '   o    oo         oo   o   ',
  '   o    oo         oo   o   ',
  '   o  ooooooooooooooooo o   ',
  '   o  o   oo    oo   o  o   ',
  '   o  o   o      o   o  o   ',
  '   o  oooo        oooo  o   ',
  '   o  oooo        oooo  o   ',
  '   o  o   o      o   o  o   ',
  'ooooooo  oooooooooo  ooooooo',
  '   ooooooo oooo ooooooo o   ',
  '   ooooooo oooo ooooooo o   ',
  '   o  ooooooooooooooooo o   ',
  '   o  o   oooooooo   o  o   ',
  '   o  o   oooooooo   o  o   ',
  ' oooooooooooooooooooooooooo ',
  ' o    o  o        o  o    o ',
  ' o    o  o        o  o    o ',
  ' ooo  ooooooooooooooooo  ooo ',
  '   o  o     o  o     o  o   ',
  '   o  o     o  o     o  o   ',
  ' oooooooooooooooooooooooooo ',
  '                            ',
]);

/**
 * Wrap-rader: två tunnlar (vänster↔höger).
 * Varje tunnel ger 2 "ändar" = 4 totalt.
 */
const WRAP_ROWS = Object.freeze([8, 17]);

class Game {
  constructor({ boardEl, scoreEl, livesEl, statusEl, overlayEl, overlayTitleEl, overlayTextEl, restartBtnEl, leaderboard }) {
    this.ui = { boardEl, scoreEl, livesEl, statusEl, overlayEl, overlayTitleEl, overlayTextEl, restartBtnEl };
    this.leaderboard = leaderboard ?? null;

    this.grid = [];
    this.cells = [];

    this.score = 0;
    this.lives = CONFIG.livesStart;
    this.pelletsRemaining = 0;

    this.playerPos = { x: 2, y: CONFIG.height - 3 };
    this.playerSpawn = { x: 2, y: CONFIG.height - 3 };
    this.playerDir = Direction.LEFT;
    this.playerNextDir = Direction.LEFT;

    this.ghosts = [];

    this.isGameOver = false;
    this.isWin = false;

    // Main loop timing
    this.lastFrameMs = 0;
    this.playerAccMs = 0;
    this.ghostAccMs = 0;

    // Respawn/blink state
    this.phase = 'playing'; // 'playing' | 'deathBlink' | 'spawnBlink'
    this.blinkAccMs = 0;
    this.blinkToggleCount = 0;
    this.blinkPos = null;

    this._bindUI();
  }

  startNewGame() {
    this._hideOverlay();

    this.score = 0;
    this.lives = CONFIG.livesStart;
    this.isGameOver = false;
    this.isWin = false;

    this.phase = 'playing';
    this.blinkAccMs = 0;
    this.blinkToggleCount = 0;
    this.blinkPos = null;

    this._loadMaze();
    this._buildBoardDOM();

    this._placeActors();
    this._placePelletsFromTemplate();

    this._renderAll();
    this._setStatus('Spelar');

    this.lastFrameMs = performance.now();
    this.playerAccMs = 0;
    this.ghostAccMs = 0;

    requestAnimationFrame((t) => this._loop(t));
  }

  _bindUI() {
    window.addEventListener('keydown', (e) => this._onKeyDown(e));
    this.ui.restartBtnEl.addEventListener('click', () => this.startNewGame());
  }

  _onKeyDown(e) {
    const dir = this._keyToDir(e.key);
    if (!dir) return;

    if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) e.preventDefault();
    this.playerNextDir = dir;
  }

  _keyToDir(key) {
    switch (key) {
      case 'ArrowUp':
      case 'w':
      case 'W':
        return Direction.UP;
      case 'ArrowDown':
      case 's':
      case 'S':
        return Direction.DOWN;
      case 'ArrowLeft':
      case 'a':
      case 'A':
        return Direction.LEFT;
      case 'ArrowRight':
      case 'd':
      case 'D':
        return Direction.RIGHT;
      default:
        return null;
    }
  }

  _loop(nowMs) {
    const dtMs = Math.min(50, nowMs - this.lastFrameMs);
    this.lastFrameMs = nowMs;

    if (!this.isGameOver && !this.isWin) {
      // Blink/respawn-sekvens pausar rörelse men tickar blink
      if (this.phase !== 'playing') {
        this._tickBlink(dtMs);
      } else {
        this.playerAccMs += dtMs;
        this.ghostAccMs += dtMs;

        while (this.playerAccMs >= CONFIG.playerStepMs) {
          this.playerAccMs -= CONFIG.playerStepMs;
          this._stepPlayer();
        }

        while (this.ghostAccMs >= CONFIG.ghostStepMs) {
          this.ghostAccMs -= CONFIG.ghostStepMs;
          this._stepGhostsWithAntiCollision();
        }
      }
    }

    requestAnimationFrame((t) => this._loop(t));
  }

  // -------------------------
  // Maze / DOM
  // -------------------------

  _loadMaze() {
    if (MAZE.length !== CONFIG.height || MAZE[0].length !== CONFIG.width) {
      throw new Error('MAZE måste vara exakt 28x31.');
    }

    this.grid = MAZE.map((row) => [...row].map((ch) => (ch === '#' ? CellType.WALL : CellType.FLOOR)));

    // Spelare start (säkra att det är golv)
    this.playerSpawn = this._ensureFloorPos(this.playerSpawn);
  }

  _buildBoardDOM() {
    const { boardEl } = this.ui;
    boardEl.innerHTML = '';
    this.cells = [];

    for (let y = 0; y < CONFIG.height; y++) {
      for (let x = 0; x < CONFIG.width; x++) {
        const cell = document.createElement('div');
        cell.className = 'cell';
        cell.setAttribute('role', 'gridcell');

        if (this.grid[y][x] === CellType.WALL) cell.classList.add('wall');

        boardEl.appendChild(cell);
        this.cells.push(cell);
      }
    }
  }

  // -------------------------
  // Actors + pellets
  // -------------------------

  _placeActors() {
    this.playerPos = this._ensureFloorPos({ ...this.playerSpawn });
    this.playerDir = Direction.LEFT;
    this.playerNextDir = Direction.LEFT;

    // 4 ghosts runt mitten, men alltid på golv
    const cx = Math.floor(CONFIG.width / 2);
    const cy = Math.floor(CONFIG.height / 2);

    const spawns = [
      { x: cx - 1, y: cy },
      { x: cx + 1, y: cy },
      { x: cx,     y: cy - 1 },
      // { x: cx,     y: cy + 1 }, // borttagen: fjärde spöket
    ].map((p) => this._ensureFloorPos(p));

    const classes = ['ghost1', 'ghost2', 'ghost3']; // borttagen: ghost4


    this.ghosts = spawns.map((spawn, i) => ({
      id: i,
      pos: { ...spawn },
      spawn: { ...spawn },
      dir: Direction.LEFT,
      cssClass: classes[i],
    }));
  }

  _placePelletsFromTemplate() {
    if (PELLET_MAP.length !== CONFIG.height || PELLET_MAP[0].length !== CONFIG.width) {
      throw new Error('PELLET_MAP måste vara exakt 28x31.');
    }

    // Rensa
    for (const el of this.cells) el.classList.remove('pellet');

    const occupied = new Set([
      `${this.playerPos.x},${this.playerPos.y}`,
      ...this.ghosts.map((g) => `${g.pos.x},${g.pos.y}`),
    ]);

    this.pelletsRemaining = 0;

    for (let y = 0; y < CONFIG.height; y++) {
      const row = PELLET_MAP[y];
      for (let x = 0; x < CONFIG.width; x++) {
        if (this.grid[y][x] !== CellType.FLOOR) continue;
        if (occupied.has(`${x},${y}`)) continue;

        if (row[x] === 'o') {
          this.cells[this._idx(x, y)].classList.add('pellet');
          this.pelletsRemaining++;
        }
      }
    }
  }

  _ensureFloorPos(pos) {
    if (this._isFloor(pos.x, pos.y)) return { ...pos };

    const maxR = Math.max(CONFIG.width, CONFIG.height);
    for (let r = 1; r <= maxR; r++) {
      for (let dy = -r; dy <= r; dy++) {
        for (let dx = -r; dx <= r; dx++) {
          const x = pos.x + dx;
          const y = pos.y + dy;
          if (!this._inBounds(x, y)) continue;
          if (this._isFloor(x, y)) return { x, y };
        }
      }
    }
    return { x: 1, y: 1 };
  }

  // -------------------------
  // Steps
  // -------------------------

  _stepPlayer() {
    const preferred = this.playerNextDir;
    const current = this.playerDir;

    if (this._canMove(this.playerPos, preferred)) {
      this.playerDir = preferred;
      this._movePlayer(preferred);
    } else if (this._canMove(this.playerPos, current)) {
      this._movePlayer(current);
    }

    this._checkPelletPickup();
    this._checkCollisions();
    this._checkWin();
    this._updateHUD();
  }

  _movePlayer(dir) {
    this._setCellClass(this.playerPos, 'player', false);
    this._setCellClass(this.playerPos, 'blinkOff', false);

    const next = this._nextPosConsideringWrap(this.playerPos, dir);
    if (next) this.playerPos = next;

    this._setCellClass(this.playerPos, 'player', true);
  }

  _stepGhostsWithAntiCollision() {
    // Anti-collision:
    // - Process i slumpad ordning
    // - Använd ett "occupied" set som inkluderar alla ghosts nuvarande positioner
    // - Ghost får inte gå in i en tile som är occupied (förhindrar också swap i samma tick)
    const order = [...this.ghosts].sort(() => Math.random() - 0.5);

    const occupied = new Set(this.ghosts.map((g) => `${g.pos.x},${g.pos.y}`));

    for (const ghost of order) {
      this._setCellClass(ghost.pos, ghost.cssClass, false);

      occupied.delete(`${ghost.pos.x},${ghost.pos.y}`);

      const dir = this._pickGhostDirectionAvoiding(ghost, occupied);
      const next = this._nextPosConsideringWrap(ghost.pos, dir);

      // Om inget giltigt: stå still
      if (next) {
        ghost.dir = dir;
        ghost.pos = next;
      }

      // Reservera tile
      occupied.add(`${ghost.pos.x},${ghost.pos.y}`);

      this._setCellClass(ghost.pos, ghost.cssClass, true);
    }

    this._checkCollisions();
    this._updateHUD();
  }

  _pickGhostDirectionAvoiding(ghost, occupiedSet) {
    const possible = ALL_DIRS
      .map((d) => ({ d, next: this._nextPosConsideringWrap(ghost.pos, d) }))
      .filter(({ next }) => next !== null)
      .filter(({ next }) => !occupiedSet.has(`${next.x},${next.y}`));

    if (possible.length === 0) return ghost.dir;

    // Undvik att backa direkt om andra finns
    const reverse = this._reverseDir(ghost.dir);
    const nonReverse = possible.filter(({ d }) => d !== reverse);
    const candidates = nonReverse.length > 0 ? nonReverse : possible;

    let best = candidates[0].d;
    let bestDist = Infinity;

    for (const { d, next } of candidates) {
      const dist = this._manhattan(next, this.playerPos);
      if (dist < bestDist) {
        bestDist = dist;
        best = d;
      } else if (dist === bestDist && Math.random() < 0.35) {
        best = d;
      }
    }

    return best;
  }

  // -------------------------
  // Collisions / Win / Death sequence
  // -------------------------

  _checkPelletPickup() {
    const cell = this.cells[this._idx(this.playerPos.x, this.playerPos.y)];
    if (!cell.classList.contains('pellet')) return;

    cell.classList.remove('pellet');
    this.pelletsRemaining--;
    this.score += CONFIG.pelletScore;
  }

  _checkCollisions() {
    const hit = this.ghosts.some((g) => g.pos.x === this.playerPos.x && g.pos.y === this.playerPos.y);
    if (!hit) return;

    this.lives -= 1;

    if (this.lives <= 0) {
      this._gameOver();
      return;
    }

    this._startDeathSequence();
  }

  _startDeathSequence() {
    // Pausa rörelse och blinka där man dog
    this.phase = 'deathBlink';
    this.blinkAccMs = 0;
    this.blinkToggleCount = 0;
    this.blinkPos = { ...this.playerPos };

    // Se till att vi börjar synlig och togglar off/on
    this._setCellClass(this.blinkPos, 'blinkOff', false);
  }

  _tickBlink(dtMs) {
    this.blinkAccMs += dtMs;

    while (this.blinkAccMs >= CONFIG.blinkIntervalMs) {
      this.blinkAccMs -= CONFIG.blinkIntervalMs;

      // Toggle blink
      const isOffNow = this._toggleCellClass(this.blinkPos, 'blinkOff');
      this.blinkToggleCount++;

      // 1 blink = off+on = 2 toggles
      const togglesPerPhase = CONFIG.blinksPerPhase * 2;

      if (this.blinkToggleCount >= togglesPerPhase) {
        // Säkerställ synlig när fasen slutar
        this._setCellClass(this.blinkPos, 'blinkOff', false);

        if (this.phase === 'deathBlink') {
          // Reset positioner + börja blinka vid spawn
          this._resetRoundPositions();

          this.phase = 'spawnBlink';
          this.blinkAccMs = 0;
          this.blinkToggleCount = 0;
          this.blinkPos = { ...this.playerPos };

          this._setCellClass(this.blinkPos, 'blinkOff', false);
        } else {
          // spawnBlink klar -> spela igen
          this.phase = 'playing';
          this.blinkPos = null;
          this.blinkAccMs = 0;
          this.blinkToggleCount = 0;
        }
      }

      // Om vi togglade OFF precis vid slutet av ett tick, lämna det – loop ovan fixar slut-synlighet.
      void isOffNow;
    }
  }

  _resetRoundPositions() {
    // Rensa klasser
    this._setCellClass(this.playerPos, 'player', false);
    this._setCellClass(this.playerPos, 'blinkOff', false);

    for (const g of this.ghosts) this._setCellClass(g.pos, g.cssClass, false);

    // Reset positioner
    this.playerPos = this._ensureFloorPos({ ...this.playerSpawn });
    this.playerDir = Direction.LEFT;
    this.playerNextDir = Direction.LEFT;

    for (const g of this.ghosts) {
      g.pos = { ...g.spawn };
      g.dir = Direction.LEFT;
    }

    // Rita igen
    this._setCellClass(this.playerPos, 'player', true);
    for (const g of this.ghosts) this._setCellClass(g.pos, g.cssClass, true);
  }

  _checkWin() {
    if (this.pelletsRemaining > 0) return;

    this.isWin = true;
    this.score += this.lives * CONFIG.winLifeBonus;

    this._setStatus('Vinst!');
    this._showOverlay(
      'Du vann!',
      `Alla pellets uppätna. Bonus: ${this.lives} liv × ${CONFIG.winLifeBonus} = ${this.lives * CONFIG.winLifeBonus} poäng.`
    );
    this._maybeRecordScore();
  }

  _gameOver() {
    this.isGameOver = true;
    this._setStatus('Game Over');
    this._showOverlay('Game Over', 'Du har slut på liv. Tryck “Starta om” för att spela igen.');
    this._maybeRecordScore();
  }

  // -------------------------
  // Movement helpers (wrap endast på två rader)
  // -------------------------

  _canMove(fromPos, dir) {
    return this._nextPosConsideringWrap(fromPos, dir) !== null;
  }

  _nextPosConsideringWrap(pos, dir) {
    const nx = pos.x + dir.dx;
    const ny = pos.y + dir.dy;

    // Vertikalt wrap finns inte (ska kännas som original: bara tunnlarna)
    if (ny < 0 || ny >= CONFIG.height) return null;

    // Horisontellt: wrap endast på WRAP_ROWS
    if (nx < 0) {
      if (!WRAP_ROWS.includes(pos.y)) return null;
      const tx = CONFIG.width - 1;
      return this._isFloor(tx, ny) ? { x: tx, y: ny } : null;
    }
    if (nx >= CONFIG.width) {
      if (!WRAP_ROWS.includes(pos.y)) return null;
      const tx = 0;
      return this._isFloor(tx, ny) ? { x: tx, y: ny } : null;
    }

    return this._isFloor(nx, ny) ? { x: nx, y: ny } : null;
  }

  _isFloor(x, y) {
    return this._inBounds(x, y) && this.grid[y][x] === CellType.FLOOR;
  }

  _inBounds(x, y) {
    return x >= 0 && y >= 0 && x < CONFIG.width && y < CONFIG.height;
  }

  _reverseDir(dir) {
    if (dir === Direction.UP) return Direction.DOWN;
    if (dir === Direction.DOWN) return Direction.UP;
    if (dir === Direction.LEFT) return Direction.RIGHT;
    return Direction.LEFT;
  }

  _manhattan(a, b) {
    return Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
  }

  _idx(x, y) {
    return y * CONFIG.width + x;
  }

  _setCellClass(pos, className, enabled) {
    const el = this.cells[this._idx(pos.x, pos.y)];
    if (!el) return;
    el.classList.toggle(className, enabled);
  }

  _toggleCellClass(pos, className) {
    const el = this.cells[this._idx(pos.x, pos.y)];
    if (!el) return false;
    el.classList.toggle(className);
    return el.classList.contains(className);
  }

  // -------------------------
  // Render / HUD / Overlay
  // -------------------------

  _renderAll() {
    this._setCellClass(this.playerPos, 'player', true);
    for (const g of this.ghosts) this._setCellClass(g.pos, g.cssClass, true);
    this._updateHUD();
  }

  _updateHUD() {
    this.ui.scoreEl.textContent = String(this.score);
    this.ui.livesEl.textContent = String(this.lives);
  }

  _setStatus(text) {
    this.ui.statusEl.textContent = text;
  }

  _maybeRecordScore() {
    if (!this.leaderboard) return;
    const initials = this._promptInitials();
    if (!initials) return;

    this.leaderboard.add({ name: initials, score: this.score });
  }

  _promptInitials() {
    // Exakt 3 tecken: A–Z / 0–9
    // prompt() är enklast och påverkar inte övrig spel-UI.
    for (let i = 0; i < 5; i++) {
      const raw = window.prompt('Skriv ditt namn (3 bokstäver/siffror):', '');
      if (raw === null) return null;

      const cleaned = raw.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 3);
      if (cleaned.length === 3) return cleaned;
    }
    return null;
  }


  _showOverlay(title, text) {
    this.ui.overlayTitleEl.textContent = title;
    this.ui.overlayTextEl.textContent = text;
    this.ui.overlayEl.hidden = false;
  }

  _hideOverlay() {
    this.ui.overlayEl.hidden = true;
  }
}
/**
 * Hanterar val av färgtema under spelets gång.
 * - Sätter data-theme på <html>
 * - Sparar valet i localStorage
 * - Synkar radio-knapparna med aktuellt tema
 */
class ThemeManager {
  static STORAGE_KEY = 'miniPacmanTheme';

  /**
   * @param {object} deps
   * @param {HTMLElement} deps.rootEl Elementet som får data-theme (normalt <html>)
   * @param {HTMLFormElement} deps.formEl Form som innehåller radio inputs för teman
   */
  constructor({ rootEl, formEl }) {
    this.rootEl = rootEl;
    this.formEl = formEl;

    /** @type {RadioNodeList} */
    this.themeInputs = this.formEl.elements.namedItem('theme');
  }

  init() {
    const savedTheme = this._readStoredTheme();
    const initialTheme = savedTheme ?? 'classic';

    this.applyTheme(initialTheme);
    this._syncForm(initialTheme);

    this.formEl.addEventListener('change', (event) => {
      const target = /** @type {HTMLInputElement} */ (event.target);
      if (!target || target.name !== 'theme') return;

      this.applyTheme(target.value);
    });
  }

  /**
   * @param {string} themeId
   */
  applyTheme(themeId) {
    this.rootEl.dataset.theme = themeId;
    this._storeTheme(themeId);
    this._syncForm(themeId);
  }

  /**
   * @returns {string|null}
   */
  _readStoredTheme() {
    try {
      const value = localStorage.getItem(ThemeManager.STORAGE_KEY);
      return typeof value === 'string' && value.trim() ? value : null;
    } catch {
      return null;
    }
  }

  /**
   * @param {string} themeId
   */
  _storeTheme(themeId) {
    try {
      localStorage.setItem(ThemeManager.STORAGE_KEY, themeId);
    } catch {
      // localStorage kan vara avstängt (t.ex. privat läge). Ignorera tyst.
    }
  }

  /**
   * @param {string} themeId
   */
  _syncForm(themeId) {
    const inputs = this.formEl.querySelectorAll('input[name="theme"]');
    inputs.forEach((input) => {
      input.checked = input.value === themeId;
    });
  }
}
/**
 * LocalStorage-baserad leaderboard (Top 10).
 * - Global (inte per tema)
 * - Sparas vid vinst / game over
 */
class Leaderboard {
  static STORAGE_KEY = 'miniPacmanLeaderboard';
  static LIMIT = 10;

  /**
   * @param {object} deps
   * @param {HTMLOListElement} deps.listEl
   */
  constructor({ listEl }) {
    this.listEl = listEl;
  }

  /** Ladda, rendera */
  init() {
    this.render();
  }

  /**
   * @returns {Array<{name:string, score:number, ts:number}>}
   */
  load() {
    try {
      const raw = localStorage.getItem(Leaderboard.STORAGE_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      return parsed
        .filter((e) => e && typeof e.name === 'string' && typeof e.score === 'number' && typeof e.ts === 'number')
        .slice(0, 500);
    } catch {
      return [];
    }
  }

  /**
   * @param {Array<{name:string, score:number, ts:number}>} entries
   */
  save(entries) {
    try {
      localStorage.setItem(Leaderboard.STORAGE_KEY, JSON.stringify(entries));
    } catch {
      // Om localStorage är avstängt: ignorera.
    }
  }

  /**
   * @param {{name:string, score:number}} entry
   */
  add(entry) {
    const entries = this.load();
    entries.push({ name: entry.name, score: entry.score, ts: Date.now() });

    entries.sort((a, b) => b.score - a.score || a.ts - b.ts);
    const trimmed = entries.slice(0, Leaderboard.LIMIT);

    this.save(trimmed);
    this.render(trimmed);
  }

  /**
   * @param {Array<{name:string, score:number, ts:number}>} [entries]
   */
  render(entries) {
    const data = entries ?? this.load();

    this.listEl.innerHTML = '';
    if (data.length === 0) {
      const li = document.createElement('li');
      li.className = 'leaderboardEmpty';
      li.textContent = 'Inga resultat ännu.';
      this.listEl.appendChild(li);
      return;
    }

    for (const row of data) {
      const li = document.createElement('li');

      const wrap = document.createElement('div');
      wrap.className = 'leaderboardRow';

      const nameEl = document.createElement('span');
      nameEl.className = 'leaderboardRow__name';
      nameEl.textContent = row.name;

      const scoreEl = document.createElement('span');
      scoreEl.className = 'leaderboardRow__score';
      scoreEl.textContent = String(row.score);

      wrap.appendChild(nameEl);
      wrap.appendChild(scoreEl);
      li.appendChild(wrap);

      this.listEl.appendChild(li);
    }
  }
}


// Bootstrap
function main() {
  const themeForm = document.getElementById('themeForm');
  if (themeForm) {
    const themeManager = new ThemeManager({
      rootEl: document.documentElement,
      formEl: themeForm,
    });
    themeManager.init();
  }

  const leaderboardList = document.getElementById('leaderboardList');
  const leaderboard = leaderboardList ? new Leaderboard({ listEl: leaderboardList }) : null;
  if (leaderboard) leaderboard.init();

  const game = new Game({
    boardEl: document.getElementById('board'),
    scoreEl: document.getElementById('score'),
    livesEl: document.getElementById('lives'),
    statusEl: document.getElementById('status'),
    overlayEl: document.getElementById('overlay'),
    overlayTitleEl: document.getElementById('overlayTitle'),
    overlayTextEl: document.getElementById('overlayText'),
    restartBtnEl: document.getElementById('restartBtn'),
    leaderboard,
  });

  game.startNewGame();
}

main();
