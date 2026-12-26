import {
  getBufferCapacityByTier,
  findPathToCell,
  isBufferDeadlocked,
  drawCourierSprite
} from "./courier.js";
import { OfficeSound } from "./sound.js";

function quantizeHex(r, g, b) {
  const step = 32;
  const q = (v) => Math.min(255, Math.round(v / step) * step);
  const hex = (n) => n.toString(16).padStart(2, "0");
  return `#${hex(q(r))}${hex(q(g))}${hex(q(b))}`;
}

export class MosaicEngine {
  constructor(canvas, onUpdate) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.onUpdate = onUpdate;
    this.sfx = new OfficeSound();

    this.gridSize = 16;
    this.targetGrid = [];
    this.placedGrid = [];
    this.palette = [];
    this.colorOptions = [];
    this.lockedColors = new Set();
    this.currentColorIdx = 0;
    this.selectedColor = null;
    this.completed = false;
    this.score = 0;
    this.bgColor = null;
    this.sourceImg = null;

    // Mode & timer (2x Fast = 180s, jalan hanya saat aktif)
    this.mode = "normal";
    this.timeLimitSec = 180;
    this.remainingSec = 180;
    this.timerActive = false;
    this.clockInterval = null;
    this.isPaused = false;
    this.timeExpired = false;

    // Slot buffer (Easy: 3, Medium: 4, Hard: 5) + animasi jalan kurir
    this.slotCapacity = 3;
    this.slots = [];
    this.walkPath = [];
    this.walkStep = 0;
    this.walkTimer = null;
    this.courierPos = null;
    this.isDelivering = false;
    this.gameOver = false;
    this.gameOverReason = "";
    this.stepCounter = 0;
  }

  getOutsideOpenSet() {
    const size = this.gridSize;
    const total = size * size;
    const open = new Uint8Array(total);
    const queue = [];

    const pushEmpty = (idx) => {
      if (!open[idx] && !this.placedGrid[idx]) {
        open[idx] = 1;
        queue.push(idx);
      }
    };

    for (let i = 0; i < size; i++) {
      pushEmpty(i);
      pushEmpty((size - 1) * size + i);
      pushEmpty(i * size);
      pushEmpty(i * size + (size - 1));
    }

    while (queue.length) {
      const cur = queue.shift();
      const x = cur % size;
      const y = Math.floor(cur / size);
      if (x > 0) pushEmpty(cur - 1);
      if (x < size - 1) pushEmpty(cur + 1);
      if (y > 0) pushEmpty(cur - size);
      if (y < size - 1) pushEmpty(cur + size);
    }

    return open;
  }

  isCellReachableFromOutside(idx, openSet = null) {
    if (this.placedGrid[idx]) return false;
    const size = this.gridSize;
    const open = openSet || this.getOutsideOpenSet();
    const x = idx % size;
    const y = Math.floor(idx / size);

    if (x === 0 || x === size - 1 || y === 0 || y === size - 1) return true;
    if (x > 0 && open[idx - 1]) return true;
    if (x < size - 1 && open[idx + 1]) return true;
    if (y > 0 && open[idx - size]) return true;
    if (y < size - 1 && open[idx + size]) return true;
    return false;
  }

  stopWalk() {
    if (this.walkTimer) {
      clearInterval(this.walkTimer);
      this.walkTimer = null;
    }
    this.walkPath = [];
    this.walkStep = 0;
    this.isDelivering = false;
    this.courierPos = null;
  }

  stopClock() {
    if (this.clockInterval) {
      clearInterval(this.clockInterval);
      this.clockInterval = null;
    }
    this.timerActive = false;
  }

  detectBackgroundColor(target, size) {
    const edgeCounts = new Map();
    const bump = (hex, w = 1) => edgeCounts.set(hex, (edgeCounts.get(hex) || 0) + w);
    for (let i = 0; i < size; i++) {
      bump(target[i], 3);
      bump(target[(size - 1) * size + i], 3);
      bump(target[i * size], 3);
      bump(target[i * size + (size - 1)], 3);
    }
    const totalCounts = new Map();
    for (const hex of target) totalCounts.set(hex, (totalCounts.get(hex) || 0) + 1);

    let bestHex = null;
    let bestScore = -1;
    for (const [hex, edgeWeight] of edgeCounts.entries()) {
      const total = totalCounts.get(hex) || 0;
      if (total / (size * size) >= 0.16) {
        const score = edgeWeight + total * 0.5;
        if (score > bestScore) {
          bestScore = score;
          bestHex = hex;
        }
      }
    }
    return bestHex;
  }

  loadFromImage(img, gridSize, tier = "Easy") {
    this.stopWalk();
    this.stopClock();

    this.sourceImg = img;
    this.gridSize = gridSize;
    this.slotCapacity = getBufferCapacityByTier(tier);
    this.slots = [];
    this.completed = false;
    this.gameOver = false;
    this.gameOverReason = "";
    this.timeExpired = false;
    this.isPaused = false;
    this.remainingSec = this.timeLimitSec;
    this.score = 0;

    const tmp = document.createElement("canvas");
    tmp.width = gridSize;
    tmp.height = gridSize;
    const tctx = tmp.getContext("2d");
    tctx.imageSmoothingEnabled = true;
    tctx.imageSmoothingQuality = "high";

    const minSide = Math.min(img.width, img.height);
    const sx = (img.width - minSide) / 2;
    const sy = (img.height - minSide) / 2;
    tctx.drawImage(img, sx, sy, minSide, minSide, 0, 0, gridSize, gridSize);

    const data = tctx.getImageData(0, 0, gridSize, gridSize).data;
    const target = [];
    for (let i = 0; i < gridSize * gridSize; i++) {
      target.push(quantizeHex(data[i * 4], data[i * 4 + 1], data[i * 4 + 2]));
    }

    this.targetGrid = target;
    this.placedGrid = Array(gridSize * gridSize).fill(false);

    this.bgColor = this.detectBackgroundColor(target, gridSize);
    if (this.bgColor) {
      for (let i = 0; i < target.length; i++) {
        if (target[i] === this.bgColor) this.placedGrid[i] = true;
      }
    }

    const freq = new Map();
    for (let i = 0; i < target.length; i++) {
      if (this.placedGrid[i]) continue;
      const hex = target[i];
      freq.set(hex, (freq.get(hex) || 0) + 1);
    }
    this.palette = [...freq.entries()].sort((a, b) => b[1] - a[1]).map(([hex]) => hex);

    this.buildNextColorBatch();
    this.draw();
    this.onUpdate?.({ type: "status" });
  }

  buildNextColorBatch() {
    const remaining = this.palette.filter((hex) => this.countRemaining(hex) > 0);
    const cap = Math.max(1, this.slotCapacity || 3);
    const openSet = this.getOutsideOpenSet();

    // Cari warna yang punya minimal 1 sel terbuka dari luar (BFS playable)
    const exposedColors = remaining.filter((hex) =>
      this.targetGrid.some(
        (c, i) => !this.placedGrid[i] && c === hex && this.isCellReachableFromOutside(i, openSet)
      )
    );

    exposedColors.sort((a, b) => this.countRemaining(b) - this.countRemaining(a));

    const picked = [];
    // Prioritaskan warna playable dulu sampai batas kapasitas dock
    for (const hex of exposedColors) {
      if (picked.length >= cap) break;
      if (!picked.includes(hex)) picked.push(hex);
    }

    // Lengkapi sisa slot dari warna remaining agar jumlah opsi == jumlah dock
    if (picked.length < cap) {
      const rest = remaining
        .filter((h) => !picked.includes(h))
        .sort(() => Math.random() - 0.5);
      for (const hex of rest) {
        if (picked.length >= cap) break;
        picked.push(hex);
      }
    }

    this.colorOptions = picked.slice(0, cap);
    this.lockedColors = new Set();
    this.currentColorIdx = 0;
    this.selectedColor = this.colorOptions[0] || null;
    this.onUpdate?.({ type: "queue" });
  }

  isColorLocked(hex) {
    return this.lockedColors.has(hex);
  }

  countRemaining(hex) {
    let count = 0;
    for (let i = 0; i < this.targetGrid.length; i++) {
      if (!this.placedGrid[i] && this.targetGrid[i] === hex) count++;
    }
    return count;
  }

  toggleMute() {
    return this.sfx.toggleMute();
  }

  togglePause() {
    if (this.completed || this.gameOver || this.timeExpired) return false;
    this.sfx.unlock();
    this.isPaused = !this.isPaused;
    this.onUpdate?.({ type: "status" });
    return this.isPaused;
  }

  setNormalMode() {
    this.sfx.unlock();
    this.mode = "normal";
    this.stopClock();
    this.isPaused = false;
    if (this.isDelivering && this.walkPath.length) {
      const hex = this.selectedColor;
      const path = this.walkPath.slice(this.walkStep);
      this.startWalkToCell(hex, path);
    }
    this.onUpdate?.({ type: "status" });
  }

  activateFast2xMode() {
    if (this.completed || this.gameOver || this.timeExpired) return;
    this.sfx.unlock();
    this.mode = "fast2x";
    this.isPaused = false;

    if (!this.timerActive) {
      this.timerActive = true;
      this.clockInterval = setInterval(() => {
        if (this.completed || this.gameOver || this.isPaused || !this.timerActive) return;
        this.remainingSec -= 1;
        if (this.remainingSec <= 0) {
          this.remainingSec = 0;
          this.timeExpired = true;
          this.stopWalk();
          this.stopClock();
          this.draw();
          this.onUpdate?.({ type: "timeout" });
        } else {
          this.onUpdate?.({ type: "timer" });
        }
      }, 1000);
    }

    if (this.isDelivering && this.walkPath.length) {
      const hex = this.selectedColor;
      const path = this.walkPath.slice(this.walkStep);
      this.startWalkToCell(hex, path);
    }
    this.onUpdate?.({ type: "status" });
  }

  queueColorToSlot(hex) {
    if (this.completed || this.gameOver || this.timeExpired || this.isPaused) return;
    this.sfx.unlock();

    if (this.isColorLocked(hex)) {
      this.sfx.blocked();
      this.onUpdate?.({ type: "locked", hex });
      return;
    }

    if (this.slots.length >= this.slotCapacity) {
      this.sfx.blocked();
      this.onUpdate?.({ type: "slot_full" });
      return;
    }

    this.slots.push(hex);
    this.selectedColor = hex;
    const idx = this.colorOptions.indexOf(hex);
    if (idx >= 0) this.currentColorIdx = idx;

    this.sfx.tick(1);
    this.onUpdate?.({ type: "queue" });

    if (!this.isDelivering) {
      this.dispatchNextFromSlots();
    }
  }

  dispatchNextFromSlots() {
    if (this.completed || this.gameOver || this.timeExpired || this.isPaused) return;
    if (!this.slots.length) return;

    let chosenSlotIdx = -1;
    let chosenPath = null;

    for (let s = 0; s < this.slots.length; s++) {
      const hex = this.slots[s];
      for (let i = 0; i < this.targetGrid.length; i++) {
        if (!this.placedGrid[i] && this.targetGrid[i] === hex) {
          const path = findPathToCell(this.gridSize, this.placedGrid, i);
          if (path && path.length > 0) {
            chosenSlotIdx = s;
            chosenPath = path;
            break;
          }
        }
      }
      if (chosenPath) break;
    }

    if (!chosenPath) {
      if (
        isBufferDeadlocked(
          this.gridSize,
          this.targetGrid,
          this.placedGrid,
          this.slots,
          this.slotCapacity
        )
      ) {
        this.gameOver = true;
        this.gameOverReason = "Slot penuh & kurir tidak punya celah masuk!";
        this.stopWalk();
        this.stopClock();
        this.sfx.blocked();
        this.draw();
        this.onUpdate?.({ type: "gameover", reason: this.gameOverReason });
      }
      return;
    }

    const [hex] = this.slots.splice(chosenSlotIdx, 1);
    this.selectedColor = hex;
    this.onUpdate?.({ type: "queue" });
    this.startWalkToCell(hex, chosenPath);
  }

  startWalkToCell(hex, path) {
    if (this.walkTimer) {
      clearInterval(this.walkTimer);
      this.walkTimer = null;
    }

    this.walkPath = path;
    this.walkStep = 0;
    this.isDelivering = true;

    const cellSize = this.canvas.width / this.gridSize;
    const stepMs = this.mode === "fast2x" ? 25 : 65;

    this.walkTimer = setInterval(() => {
      if (this.isPaused || this.completed || this.gameOver || this.timeExpired) return;

      const idx = this.walkPath[this.walkStep];
      if (idx === undefined) {
        this.stopWalk();
        this.draw();
        this.dispatchNextFromSlots();
        return;
      }

      const x = (idx % this.gridSize) * cellSize + cellSize / 2;
      const y = Math.floor(idx / this.gridSize) * cellSize + cellSize / 2;

      this.courierPos = {
        x,
        y,
        hex,
        stepPhase: this.walkStep % 2 === 0 ? 1 : -1
      };

      if (this.walkStep === this.walkPath.length - 1) {
        if (!this.placedGrid[idx] && this.targetGrid[idx] === hex) {
          this.placedGrid[idx] = true;
          this.score += this.mode === "fast2x" ? 20 : 10;
          this.stepCounter += 1;
          this.sfx.tick(this.stepCounter);
        }

        if (this.placedGrid.every(Boolean)) {
          this.completed = true;
          this.stopWalk();
          this.stopClock();
          this.sfx.win();
          this.draw();
          this.onUpdate?.({ type: "win" });
          return;
        }

        if (this.colorOptions.every((c) => this.countRemaining(c) === 0)) {
          this.buildNextColorBatch();
        }

        this.stopWalk();
        this.draw();
        this.onUpdate?.({ type: "queue" });
        this.dispatchNextFromSlots();
        return;
      }

      this.walkStep += 1;
      this.draw();
    }, stepMs);
  }

  drawRoundedPiece(x, y, size, radius, fill, stroke) {
    const r = Math.min(radius, size / 2);
    this.ctx.beginPath();
    this.ctx.roundRect(x, y, size, size, r);
    if (fill) { this.ctx.fillStyle = fill; this.ctx.fill(); }
    if (stroke) { this.ctx.strokeStyle = stroke; this.ctx.stroke(); }
  }

  draw() {
    const size = this.gridSize;
    const cell = this.canvas.width / size;
    const pad = size >= 40 ? 0.2 : size >= 32 ? 0.35 : 0.6;
    const rad = size >= 40 ? 0.8 : size >= 32 ? 1.2 : 2.2;
    this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);

    let done = 0;
    for (let i = 0; i < size * size; i++) {
      const x = (i % size) * cell;
      const y = Math.floor(i / size) * cell;
      if (this.placedGrid[i]) {
        done++;
        const isBg = this.targetGrid[i] === this.bgColor;
        const fill = isBg ? "rgba(255,255,255,0.03)" : this.targetGrid[i];
        const stroke = isBg ? "rgba(255,255,255,0.04)" : "rgba(255,255,255,0.1)";
        this.drawRoundedPiece(x + pad, y + pad, cell - pad * 2, rad, fill, stroke);
      } else {
        const isCurrent = this.targetGrid[i] === this.selectedColor;
        const bg = isCurrent ? "rgba(78,168,222,0.18)" : "rgba(22,26,32,0.52)";
        const border = isCurrent ? "#7dd3fc" : "rgba(255,255,255,0.14)";
        this.drawRoundedPiece(x + pad, y + pad, cell - pad * 2, rad, bg, border);
      }
    }

    if (this.courierPos && !this.completed) {
      drawCourierSprite(
        this.ctx,
        this.courierPos.x,
        this.courierPos.y,
        this.courierPos.hex,
        cell,
        this.courierPos.stepPhase
      );
    }

    const pct = Math.round((done / (size * size)) * 100);
    if (this.completed && this.sourceImg) {
      const minSide = Math.min(this.sourceImg.width, this.sourceImg.height);
      const sx = (this.sourceImg.width - minSide) / 2;
      const sy = (this.sourceImg.height - minSide) / 2;
      this.ctx.drawImage(this.sourceImg, sx, sy, minSide, minSide, 0, 0, this.canvas.width, this.canvas.height);
    }

    this.onUpdate?.({
      type: "progress",
      pct,
      completed: this.completed,
      gameOver: this.gameOver,
      gameOverReason: this.gameOverReason,
      timeExpired: this.timeExpired,
      score: this.score,
      remainingSec: this.remainingSec,
      timerActive: this.timerActive,
      mode: this.mode,
      isPaused: this.isPaused
    });
  }
}
