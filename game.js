// game.js
'use strict';

/**
 * Mini Pac-Man (förenklad)
 * - Grid: 28x31
 * - Slumpad labyrint med validering (alla gångrutor måste vara sammankopplade)
 * - Pellets på alla gångrutor (10 poäng)
 * - Spelare (WASD + pilar), ruta-för-ruta, wrap över kanter om inte vägg
 * - 4 fiender som jagar med enkel Manhattan-heuristik, lite långsammare
 * - 3 liv, kollision -> -1 liv och reset av positioner
 * - Vinst: alla pellets uppätna + bonus 100 poäng per kvarvarande liv
 */

const CONFIG = Object.freeze({
  width: 28,
  height: 31,

  // Vägg-generering: högre => fler väggar
  wallProbability: 0.28,

  // Försök att generera en validerad labyrint (undvik isolerade områden)
  maxMazeAttempts: 60,

  // Ticks (ms) för steg-rörelse
  playerStepMs: 120,
  ghostStepMs: 170, // lite långsammare än spelaren

  pelletScore: 10,
  winLifeBonus: 100,

  livesStart: 3,
});

/** @typedef {{x:number,y:number}} Pos */

const CellType = Object.freeze({
  WALL: 1,
  FLOOR: 0,
});

const Direction = Object.freeze({
  UP:    { dx: 0, dy: -1, name: 'UP' },
  DOWN:  { dx: 0, dy: 1,  name: 'DOWN' },
  LEFT:  { dx: -1,dy: 0,  name: 'LEFT' },
  RIGHT: { dx: 1, dy: 0,  name: 'RIGHT' },
});

const ALL_DIRS = [Direction.UP, Direction.DOWN, Direction.LEFT, Direction.RIGHT];

class Game {
  constructor({ boardEl, scoreEl, livesEl, statusEl, overlayEl, overlayTitleEl, overlayTextEl, restartBtnEl }) {
    this.ui = {
      boardEl,
      scoreEl,
      livesEl,
      statusEl,
      overlayEl,
      overlayTitleEl,
      overlayTextEl,
      restartBtnEl,
    };

    /** @type {number[][]} */
    this.grid = [];
    /** @type {HTMLElement[]} */
    this.cells = [];

    this.score = 0;
    this.lives = CONFIG.livesStart;
    this.pelletsRemaining = 0;

    /** @type {Pos} */
    this.playerPos = { x: 1, y: 1 };
    /** @type {Pos} */
    this.playerSpawn = { x: 1, y: 1 };

    this.playerDir = Direction.LEFT;        // aktuell riktning
    this.playerNextDir = Direction.LEFT;    // “buffrad” riktning

    /** @type {{id:number,pos:Pos,spawn:Pos,dir:any,cssClass:string}[]} */
    this.ghosts = [];

    this.isGameOver = false;
    this.isWin = false;

    // Timing (en loop, olika step-timers)
    this.lastFrameMs = 0;
    this.playerAccMs = 0;
    this.ghostAccMs = 0;

    this._bindUI();
  }

  startNewGame() {
    this._hideOverlay();

    this.score = 0;
    this.lives = CONFIG.livesStart;
    this.isGameOver = false;
    this.isWin = false;

    this._generateMazeAndBuildBoard();
    this._placeActors();
    this._placePellets();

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

    // Stoppa sid-scroll med pilar
    if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) {
      e.preventDefault();
    }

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
    const dtMs = Math.min(50, nowMs - this.lastFrameMs); // clamp för stabilitet
    this.lastFrameMs = nowMs;

    if (!this.isGameOver && !this.isWin) {
      this.playerAccMs += dtMs;
      this.ghostAccMs += dtMs;

      while (this.playerAccMs >= CONFIG.playerStepMs) {
        this.playerAccMs -= CONFIG.playerStepMs;
        this._stepPlayer();
      }

      while (this.ghostAccMs >= CONFIG.ghostStepMs) {
        this.ghostAccMs -= CONFIG.ghostStepMs;
        this._stepGhosts();
      }
    }

    requestAnimationFrame((t) => this._loop(t));
  }

  // -------------------------
  // Maze generation + board
  // -------------------------

  _generateMazeAndBuildBoard() {
    const attemptResult = this._generateConnectedRandomMaze(
      CONFIG.width,
      CONFIG.height,
      CONFIG.wallProbability,
      CONFIG.maxMazeAttempts
    );

    this.grid = attemptResult.grid;
    this.playerSpawn = attemptResult.playerSpawn;

    this._buildBoardDOM();
  }

  _generateConnectedRandomMaze(width, height, wallProbability, maxAttempts) {
    // Vi vill att alla FLOOR-celler ska vara nåbara från playerSpawn.
    // Vi bygger random walls, men skyddar spawns och använder flood-fill för validering.
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const grid = this._createBaseGrid(width, height);
      const playerSpawn = this._pickSpawnCandidate(width, height);

      // Skyddade positioner (spelare + “ghost house-ish” mittområde)
      const protectedPositions = this._getProtectedPositions(playerSpawn, width, height);

      // Slumpa väggar på floor (förutom protected)
      this._randomizeWalls(grid, wallProbability, protectedPositions);

      // “Städa” bort enstaka instängda 1x1-öar genom att undvika isolerade floors
      this._removeIsolatedFloors(grid);

      // Validera att alla floor-celler hänger ihop
      if (!this._isAllFloorsConnected(grid, playerSpawn)) {
        continue;
      }

      // Säkerställ att vi har nog med floor för pellets + rörelse
      const floorCount = this._countCells(grid, CellType.FLOOR);
      if (floorCount < Math.floor(width * height * 0.45)) {
        continue;
      }

      return { grid, playerSpawn };
    }

    // Fallback: om vi mot förmodan misslyckas många gånger, skapa helt öppen bana med kanter som vägg.
    const fallbackGrid = this._createBaseGrid(width, height);
    const fallbackSpawn = this._pickSpawnCandidate(width, height);
    return { grid: fallbackGrid, playerSpawn: fallbackSpawn };
  }

  _createBaseGrid(width, height) {
    // Bas: kanter är gångrutor också (wrap får lösa om man möter vägg efter wrap).
    // Men vi lägger lite “ram” av väggar för mer pac-man-känsla? Nej: wrap + slumpväggar räcker.
    const grid = [];
    for (let y = 0; y < height; y++) {
      const row = [];
      for (let x = 0; x < width; x++) {
        row.push(CellType.FLOOR);
      }
      grid.push(row);
    }

    return grid;
  }

  _pickSpawnCandidate(width, height) {
    // Spelare start nära nedre vänster-ish för känsla, men utan att hårdkoda exakt.
    // Vi väljer en punkt inom ett “säkert” område och anpassar sen om den råkar bli vägg.
    const x = 2;
    const y = height - 3;
    return { x, y };
  }

  _getProtectedPositions(playerSpawn, width, height) {
    // Skydda spelaren + ett mittområde för ghosts.
    const protectedSet = new Set();

    const protect = (x, y) => {
      if (x < 0 || y < 0 || x >= width || y >= height) return;
      protectedSet.add(`${x},${y}`);
    };

    // Skydda en liten zon runt spelaren
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        protect(playerSpawn.x + dx, playerSpawn.y + dy);
      }
    }

    // Skydda “ghost house-ish” zon i mitten
    const cx = Math.floor(width / 2);
    const cy = Math.floor(height / 2);
    for (let y = cy - 2; y <= cy + 2; y++) {
      for (let x = cx - 3; x <= cx + 3; x++) {
        protect(x, y);
      }
    }

    // Skydda wrap-linjer lite (så wrap ofta är möjligt)
    // Vi gör en “tunnel” rad i mitten där kanterna inte slumpas till vägg.
    const tunnelY = Math.floor(height / 2);
    protect(0, tunnelY);
    protect(width - 1, tunnelY);

    return protectedSet;
  }

  _randomizeWalls(grid, wallProbability, protectedPositions) {
    const height = grid.length;
    const width = grid[0].length;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const key = `${x},${y}`;
        if (protectedPositions.has(key)) continue;

        // Vi undviker att fylla allt med väggar: slumpa.
        if (Math.random() < wallProbability) {
          grid[y][x] = CellType.WALL;
        }
      }
    }
  }

  _removeIsolatedFloors(grid) {
    // En enkel “sanity pass”:
    // Om en floor-cell har 0 floor-grannar (upp/ner/vänster/höger) så gör den till vägg.
    // Detta minskar risken för konstiga 1x1-öar även innan flood-fill.
    const height = grid.length;
    const width = grid[0].length;

    const isFloor = (x, y) => this._inBounds(x, y, width, height) && grid[y][x] === CellType.FLOOR;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        if (grid[y][x] !== CellType.FLOOR) continue;

        const neighbors =
          (isFloor(x + 1, y) ? 1 : 0) +
          (isFloor(x - 1, y) ? 1 : 0) +
          (isFloor(x, y + 1) ? 1 : 0) +
          (isFloor(x, y - 1) ? 1 : 0);

        if (neighbors === 0) {
          grid[y][x] = CellType.WALL;
        }
      }
    }
  }

  _isAllFloorsConnected(grid, start) {
    const height = grid.length;
    const width = grid[0].length;

    // Om start råkar vara vägg: fail
    if (grid[start.y][start.x] !== CellType.FLOOR) return false;

    const totalFloors = this._countCells(grid, CellType.FLOOR);

    const visited = new Set();
    const queue = [start];
    visited.add(`${start.x},${start.y}`);

    while (queue.length > 0) {
      const cur = queue.shift();
      for (const dir of ALL_DIRS) {
        const nx = cur.x + dir.dx;
        const ny = cur.y + dir.dy;
        if (!this._inBounds(nx, ny, width, height)) continue;
        if (grid[ny][nx] !== CellType.FLOOR) continue;

        const key = `${nx},${ny}`;
        if (visited.has(key)) continue;

        visited.add(key);
        queue.push({ x: nx, y: ny });
      }
    }

    return visited.size === totalFloors;
  }

  _countCells(grid, cellType) {
    let count = 0;
    for (let y = 0; y < grid.length; y++) {
      for (let x = 0; x < grid[0].length; x++) {
        if (grid[y][x] === cellType) count++;
      }
    }
    return count;
  }

  _buildBoardDOM() {
    const { boardEl } = this.ui;
    boardEl.innerHTML = '';
    this.cells = [];

    const width = CONFIG.width;
    const height = CONFIG.height;

    // Bygg celler i DOM, spara referenser för snabb klass-uppdatering
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const cell = document.createElement('div');
        cell.className = 'cell';
        cell.setAttribute('role', 'gridcell');
        cell.dataset.x = String(x);
        cell.dataset.y = String(y);

        if (this.grid[y][x] === CellType.WALL) {
          cell.classList.add('wall');
        }

        boardEl.appendChild(cell);
        this.cells.push(cell);
      }
    }
  }

  // -------------------------
  // Actors + pellets
  // -------------------------

  _placeActors() {
    // Spelare spawn (om den mot förmodan blev vägg i fallback-scenarion, flytta till första floor)
    this.playerPos = this._ensureFloorPos(this.playerSpawn);
    this.playerDir = Direction.LEFT;
    this.playerNextDir = Direction.LEFT;

    // Ghost spawns: 4 runt mitten
    const cx = Math.floor(CONFIG.width / 2);
    const cy = Math.floor(CONFIG.height / 2);

    const ghostSpawnCandidates = [
      { x: cx - 1, y: cy },
      { x: cx + 1, y: cy },
      { x: cx,     y: cy - 1 },
      { x: cx,     y: cy + 1 },
    ].map((p) => this._ensureFloorPos(p));

    const ghostClasses = ['ghost1', 'ghost2', 'ghost3', 'ghost4'];

    this.ghosts = ghostSpawnCandidates.map((spawn, i) => ({
      id: i,
      pos: { ...spawn },
      spawn: { ...spawn },
      dir: Direction.LEFT,
      cssClass: ghostClasses[i],
    }));
  }

  _placePellets() {
    // Pellets på alla floor-celler utom de som innehåller player/ghosts vid start
    const occupied = new Set([
      `${this.playerPos.x},${this.playerPos.y}`,
      ...this.ghosts.map((g) => `${g.pos.x},${g.pos.y}`),
    ]);

    this.pelletsRemaining = 0;

    for (let y = 0; y < CONFIG.height; y++) {
      for (let x = 0; x < CONFIG.width; x++) {
        const idx = this._idx(x, y);
        const el = this.cells[idx];

        el.classList.remove('pellet');

        if (this.grid[y][x] !== CellType.FLOOR) continue;
        if (occupied.has(`${x},${y}`)) continue;

        el.classList.add('pellet');
        this.pelletsRemaining++;
      }
    }
  }

  _ensureFloorPos(pos) {
    if (this._isFloor(pos.x, pos.y)) return { ...pos };

    // Hitta första floor i grid (top-left scan) som fallback
    for (let y = 0; y < CONFIG.height; y++) {
      for (let x = 0; x < CONFIG.width; x++) {
        if (this._isFloor(x, y)) return { x, y };
      }
    }

    // Extremt fallback: 0,0
    return { x: 0, y: 0 };
  }

  // -------------------------
  // Movement + collisions
  // -------------------------

  _stepPlayer() {
    // Försök ta buffrad riktning, annars fortsätt i nuvarande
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

    this.playerPos = this._nextPosWithWrap(this.playerPos, dir);
    this._setCellClass(this.playerPos, 'player', true);
  }

  _stepGhosts() {
    for (const ghost of this.ghosts) {
      this._setCellClass(ghost.pos, ghost.cssClass, false);

      ghost.dir = this._pickGhostDirection(ghost);
      ghost.pos = this._nextPosWithWrap(ghost.pos, ghost.dir);

      this._setCellClass(ghost.pos, ghost.cssClass, true);
    }

    this._checkCollisions();
    this._updateHUD();
  }

  _pickGhostDirection(ghost) {
    // Enkel jakt:
    // Välj riktning som minskar Manhattan-avstånd till spelaren, men gå inte in i vägg.
    // Undvik att omedelbart gå “bakåt” om det finns andra alternativ (för jämnare rörelse).
    const possibleDirs = ALL_DIRS.filter((d) => this._canMove(ghost.pos, d));
    if (possibleDirs.length === 0) return ghost.dir;

    const reverseDir = this._reverseDir(ghost.dir);
    const nonReverse = possibleDirs.filter((d) => d !== reverseDir);
    const candidates = nonReverse.length > 0 ? nonReverse : possibleDirs;

    let best = candidates[0];
    let bestDist = Infinity;

    for (const dir of candidates) {
      const next = this._nextPosWithWrap(ghost.pos, dir);
      const dist = this._manhattan(next, this.playerPos);

      if (dist < bestDist) {
        bestDist = dist;
        best = dir;
      } else if (dist === bestDist) {
        // Tie-breaker: lite slump så de inte blir helt identiska
        if (Math.random() < 0.35) best = dir;
      }
    }

    return best;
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

  _checkPelletPickup() {
    const idx = this._idx(this.playerPos.x, this.playerPos.y);
    const cell = this.cells[idx];

    if (!cell.classList.contains('pellet')) return;

    cell.classList.remove('pellet');
    this.pelletsRemaining--;
    this.score += CONFIG.pelletScore;
  }

  _checkCollisions() {
    const hit = this.ghosts.some((g) => g.pos.x === this.playerPos.x && g.pos.y === this.playerPos.y);
    if (!hit) return;

    // Kollision: förlora liv, reset positioner (pellets kvar)
    this.lives -= 1;

    if (this.lives <= 0) {
      this._gameOver();
      return;
    }

    this._resetRoundPositions();
  }

  _resetRoundPositions() {
    // Rensa aktör-klasser
    this._setCellClass(this.playerPos, 'player', false);
    for (const g of this.ghosts) {
      this._setCellClass(g.pos, g.cssClass, false);
    }

    // Reset positioner
    this.playerPos = { ...this.playerSpawn };
    this.playerPos = this._ensureFloorPos(this.playerPos);

    this.playerDir = Direction.LEFT;
    this.playerNextDir = Direction.LEFT;

    for (const g of this.ghosts) {
      g.pos = { ...g.spawn };
      g.dir = Direction.LEFT;
    }

    // Rita igen
    this._setCellClass(this.playerPos, 'player', true);
    for (const g of this.ghosts) {
      this._setCellClass(g.pos, g.cssClass, true);
    }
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
  }

  _gameOver() {
    this.isGameOver = true;
    this._setStatus('Game Over');
    this._showOverlay('Game Over', 'Du har slut på liv. Tryck “Starta om” för att spela igen.');
  }

  // -------------------------
  // Helpers: movement / grid
  // -------------------------

  _canMove(fromPos, dir) {
    const next = this._nextPosWithWrap(fromPos, dir);
    return this._isFloor(next.x, next.y);
  }

  _nextPosWithWrap(pos, dir) {
    let nx = pos.x + dir.dx;
    let ny = pos.y + dir.dy;

    // Wrap: utanför -> andra sidan
    if (nx < 0) nx = CONFIG.width - 1;
    if (nx >= CONFIG.width) nx = 0;
    if (ny < 0) ny = CONFIG.height - 1;
    if (ny >= CONFIG.height) ny = 0;

    return { x: nx, y: ny };
  }

  _isFloor(x, y) {
    if (!this._inBounds(x, y, CONFIG.width, CONFIG.height)) return false;
    return this.grid[y][x] === CellType.FLOOR;
  }

  _inBounds(x, y, width, height) {
    return x >= 0 && y >= 0 && x < width && y < height;
  }

  _idx(x, y) {
    return y * CONFIG.width + x;
  }

  _setCellClass(pos, className, enabled) {
    const idx = this._idx(pos.x, pos.y);
    const el = this.cells[idx];
    if (!el) return;
    el.classList.toggle(className, enabled);
  }

  // -------------------------
  // Rendering / HUD / overlay
  // -------------------------

  _renderAll() {
    // Markera player + ghosts
    this._setCellClass(this.playerPos, 'player', true);
    for (const g of this.ghosts) {
      this._setCellClass(g.pos, g.cssClass, true);
    }

    this._updateHUD();
  }

  _updateHUD() {
    this.ui.scoreEl.textContent = String(this.score);
    this.ui.livesEl.textContent = String(this.lives);
  }

  _setStatus(text) {
    this.ui.statusEl.textContent = text;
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

// -------------------------
// Bootstrap
// -------------------------

function main() {
  const game = new Game({
    boardEl: document.getElementById('board'),
    scoreEl: document.getElementById('score'),
    livesEl: document.getElementById('lives'),
    statusEl: document.getElementById('status'),
    overlayEl: document.getElementById('overlay'),
    overlayTitleEl: document.getElementById('overlayTitle'),
    overlayTextEl: document.getElementById('overlayText'),
    restartBtnEl: document.getElementById('restartBtn'),
  });

  game.startNewGame();
}

main();
