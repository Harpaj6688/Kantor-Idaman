import {
  getBufferCapacityByTier,
  getWalkableOpenSet,
  findPathToCell,
  isBufferDeadlocked,
  drawCourierSprite
} from "./courier.js";
import { OfficeSound } from "./sound.js";

function hexToRgb(hex) {
  const clean = (hex || "#000000").replace("#", "");
  return {
    r: parseInt(clean.slice(0, 2), 16) || 0,
    g: parseInt(clean.slice(2, 4), 16) || 0,
    b: parseInt(clean.slice(4, 6), 16) || 0
  };
}

function rgbToHex(r, g, b) {
  const clamp = (v) => Math.max(0, Math.min(255, Math.round(v)));
  const h = (n) => clamp(n).toString(16).padStart(2, "0");
  return `#${h(r)}${h(g)}${h(b)}`;
}

function colorDist(a, b) {
  const ra = hexToRgb(a);
  const rb = hexToRgb(b);
  return Math.hypot(ra.r - rb.r, ra.g - rb.g, ra.b - rb.b);
}

function isShadowOrMuddy(hex) {
  const { r, g, b } = hexToRgb(hex);
  const maxC = Math.max(r, g, b);
  const minC = Math.min(r, g, b);
  const sat = maxC === 0 ? 0 : (maxC - minC) / maxC;
  return maxC < 95 && sat < 0.45;
}

function buildAdaptivePalette(rawColors, mask, maxColors = 9) {
  const clusters = [];

  for (let i = 0; i < rawColors.length; i++) {
    if (!mask[i]) continue;
    const rgb = hexToRgb(rawColors[i]);
    let matched = null;
    let bestD = Infinity;

    for (const c of clusters) {
      const d = Math.hypot(rgb.r - c.r, rgb.g - c.g, rgb.b - c.b);
      if (d <= 44 && d < bestD) {
        bestD = d;
        matched = c;
      }
    }

    if (matched) {
      matched.sumR += rgb.r;
      matched.sumG += rgb.g;
      matched.sumB += rgb.b;
      matched.count += 1;
      matched.r = matched.sumR / matched.count;
      matched.g = matched.sumG / matched.count;
      matched.b = matched.sumB / matched.count;
    } else {
      clusters.push({
        sumR: rgb.r,
        sumG: rgb.g,
        sumB: rgb.b,
        r: rgb.r,
        g: rgb.g,
        b: rgb.b,
        count: 1
      });
    }
  }

  clusters.sort((a, b) => b.count - a.count);
  const top = clusters.slice(0, maxColors).map((c) => rgbToHex(c.r, c.g, c.b));

  const mapped = rawColors.map((hex, i) => {
    if (!mask[i]) return hex;
    let best = top[0] || hex;
    let bestD = Infinity;
    for (const t of top) {
      const d = colorDist(hex, t);
      if (d < bestD) {
        bestD = d;
        best = t;
      }
    }
    return best;
  });

  return { mapped, palette: top };
}

export class MosaicEngine {
  constructor(canvas, onUpdate) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.onUpdate = onUpdate;
    this.sfx = new OfficeSound();

    this.gridSize = 16;
    this.targetGrid = [];
    this.objectMask = [];
    this.placedGrid = [];
    this.palette = [];
    this.colorOptions = [];
    this.upcomingColors = [];
    this.lockedColors = new Set();
    this.currentColorIdx = 0;
    this.selectedColor = null;
    this.completed = false;
    this.score = 0;
    this.bgColor = null;
    this.sourceImg = null;

    this.mode = "normal";
    this.timeLimitSec = 180;
    this.remainingSec = 180;
    this.timerActive = false;
    this.clockInterval = null;
    this.isPaused = false;
    this.timeExpired = false;

    this.slotCapacity = 3;
    this.slots = [];
    this.walkPath = [];
    this.walkStep = 0;
    this.walkTimer = null;
    this.walkRafId = null;
    this.courierPos = null;
    this.isDelivering = false;
    this.gameOver = false;
    this.gameOverReason = "";
    this.stepCounter = 0;

    this.activeColor = null;
    this.activeSource = null; // "tray" | "dock"
  }

  stopWalk() {
    if (this.walkTimer) {
      clearTimeout(this.walkTimer);
      clearInterval(this.walkTimer);
      this.walkTimer = null;
    }
    if (this.walkRafId) {
      cancelAnimationFrame(this.walkRafId);
      this.walkRafId = null;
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

  buildObjectMask(target, size) {
    const total = size * size;
    const edgeColors = [];
    for (let i = 0; i < size; i++) {
      edgeColors.push(target[i]);
      edgeColors.push(target[(size - 1) * size + i]);
      edgeColors.push(target[i * size]);
      edgeColors.push(target[i * size + (size - 1)]);
    }

    const freq = new Map();
    for (const c of edgeColors) freq.set(c, (freq.get(c) || 0) + 1);
    let bgHex = target[0];
    let best = -1;
    for (const [hex, cnt] of freq.entries()) {
      if (cnt > best) {
        best = cnt;
        bgHex = hex;
      }
    }
    this.bgColor = bgHex;

    // Buang background luar maupun lubang di dalam gagang yang mirip bgHex
    const mask = Array(total).fill(true);
    for (let i = 0; i < total; i++) {
      if (colorDist(target[i], bgHex) <= 38) {
        mask[i] = false;
      }
    }
    return mask;
  }

  loadFromImage(img, gridSize, tier = "Easy") {
    this.stopWalk();
    this.stopClock();
    this.activeColor = null;
    this.activeSource = null;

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

    // Nearest-neighbor agar batas kotak pixel tajam dan tidak bocor ke tetangga
    const tmp = document.createElement("canvas");
    tmp.width = gridSize;
    tmp.height = gridSize;
    const tctx = tmp.getContext("2d");
    tctx.imageSmoothingEnabled = false;

    const minSide = Math.min(img.width, img.height);
    const sx = (img.width - minSide) / 2;
    const sy = (img.height - minSide) / 2;
    tctx.drawImage(img, sx, sy, minSide, minSide, 0, 0, gridSize, gridSize);

    const data = tctx.getImageData(0, 0, gridSize, gridSize).data;
    const rawTarget = [];
    for (let i = 0; i < gridSize * gridSize; i++) {
      rawTarget.push(rgbToHex(data[i * 4], data[i * 4 + 1], data[i * 4 + 2]));
    }

    this.objectMask = this.buildObjectMask(rawTarget, gridSize);
    const { mapped, palette } = buildAdaptivePalette(rawTarget, this.objectMask, 9);

    this.targetGrid = mapped;
    this.placedGrid = Array(gridSize * gridSize).fill(false);

    for (let i = 0; i < this.targetGrid.length; i++) {
      if (!this.objectMask[i]) this.placedGrid[i] = true;
    }

    const freq = new Map();
    for (let i = 0; i < this.targetGrid.length; i++) {
      if (!this.objectMask[i]) continue;
      const hex = this.targetGrid[i];
      freq.set(hex, (freq.get(hex) || 0) + 1);
    }

    const sortedPalette = [...freq.entries()]
      .sort((a, b) => {
        const aMud = isShadowOrMuddy(a[0]) ? 1 : 0;
        const bMud = isShadowOrMuddy(b[0]) ? 1 : 0;
        if (aMud !== bMud) return aMud - bMud;
        return b[1] - a[1];
      })
      .map(([hex]) => hex);

    this.palette = sortedPalette.length ? sortedPalette : palette;

    this.buildNextColorBatch();
    this.draw();
    this.onUpdate?.({ type: "status" });
  }

  refreshUpcomingPreview() {
    const cap = Math.max(1, this.slotCapacity || 3);
    const used = new Set([...this.colorOptions, ...this.slots]);
    const remaining = this.palette.filter((hex) => this.countRemaining(hex) > 0);
    const next = remaining.filter((hex) => !used.has(hex));
    this.upcomingColors = next.slice(0, cap);
  }

  findNextReachableTargetForColor(hex, allowPocketFallback = false) {
    const size = this.gridSize;
    const center = (size - 1) / 2;
    const openSet = getWalkableOpenSet(size, this.placedGrid, this.objectMask);
    let best = null;

    for (let i = 0; i < this.targetGrid.length; i++) {
      if (!this.objectMask[i] || this.placedGrid[i] || this.targetGrid[i] !== hex) continue;
      const path = findPathToCell(size, this.placedGrid, i, this.objectMask, {
        allowPocketFallback
      });
      if (!path || path.length === 0) continue;

      const x = i % size;
      const y = Math.floor(i / size);
      const edgeDist = Math.min(x, y, size - 1 - x, size - 1 - y);
      const radialDist = Math.hypot(x - center, y - center);
      const exposedBonus =
        (x > 0 && openSet[i - 1]) ||
        (x < size - 1 && openSet[i + 1]) ||
        (y > 0 && openSet[i - size]) ||
        (y < size - 1 && openSet[i + size])
          ? 0
          : 1;

      if (
        !best ||
        exposedBonus < best.exposedBonus ||
        (exposedBonus === best.exposedBonus && edgeDist < best.edgeDist) ||
        (exposedBonus === best.exposedBonus &&
          edgeDist === best.edgeDist &&
          radialDist > best.radialDist)
      ) {
        best = { targetIdx: i, exposedBonus, edgeDist, radialDist };
      }
    }

    return best ? best.targetIdx : -1;
  }

  hasAnyReachableCell(hex) {
    return this.findNextReachableTargetForColor(hex, false) >= 0;
  }

  hasAnyPocketFallbackCell() {
    const anyOpen = this.palette.some((hex) => this.hasAnyReachableCell(hex));
    if (anyOpen) return false;
    return this.palette.some((hex) => this.countRemaining(hex) > 0);
  }

  pickReplacementColor(excludeSet) {
    const remaining = this.palette.filter((hex) => this.countRemaining(hex) > 0);
    if (!remaining.length) return null;

    const playable = remaining.filter(
      (hex) => !excludeSet.has(hex) && this.hasAnyReachableCell(hex)
    );
    if (playable.length) return playable[0];

    const unused = remaining.filter((hex) => !excludeSet.has(hex));
    if (unused.length) return unused[0];

    return remaining[0];
  }

  refillOptionAtIndex(slotIndex) {
    const activeSet = new Set(
      this.colorOptions.filter((hex, i) => i !== slotIndex && this.countRemaining(hex) > 0)
    );
    const nextHex = this.pickReplacementColor(activeSet);
    if (nextHex) {
      this.colorOptions[slotIndex] = nextHex;
      this.refreshUpcomingPreview();
      return true;
    }
    this.refreshUpcomingPreview();
    return false;
  }

  refillFinishedColors() {
    const cap = Math.max(1, this.slotCapacity || 3);
    let changed = false;

    for (let i = 0; i < cap; i++) {
      const cur = this.colorOptions[i];
      if (!cur || this.countRemaining(cur) === 0) {
        if (this.refillOptionAtIndex(i)) changed = true;
      }
    }

    const beforeSlots = this.slots.length;
    this.slots = this.slots.filter((hex) => this.countRemaining(hex) > 0);
    if (this.slots.length !== beforeSlots) changed = true;

    if (
      !this.colorOptions.includes(this.selectedColor) ||
      this.countRemaining(this.selectedColor) === 0
    ) {
      this.selectedColor = this.colorOptions.find((h) => this.countRemaining(h) > 0) || null;
      this.currentColorIdx = Math.max(0, this.colorOptions.indexOf(this.selectedColor));
    }

    this.refreshUpcomingPreview();
    return changed;
  }

  buildNextColorBatch() {
    const cap = Math.max(1, this.slotCapacity || 3);
    const remaining = this.palette.filter((hex) => this.countRemaining(hex) > 0);
    const playable = remaining.filter((hex) => this.hasAnyReachableCell(hex));
    const picked = [];

    for (const hex of playable) {
      if (picked.length >= cap) break;
      if (!picked.includes(hex)) picked.push(hex);
    }

    for (const hex of remaining) {
      if (picked.length >= cap) break;
      if (!picked.includes(hex)) picked.push(hex);
    }

    this.colorOptions = picked.slice(0, cap);
    this.lockedColors = new Set();
    this.currentColorIdx = 0;
    this.selectedColor = this.colorOptions[0] || null;
    this.refreshUpcomingPreview();
    this.onUpdate?.({ type: "queue" });
  }

  isColorLocked(hex) {
    return this.lockedColors.has(hex);
  }

  countRemaining(hex) {
    let count = 0;
    for (let i = 0; i < this.targetGrid.length; i++) {
      if (this.objectMask[i] && !this.placedGrid[i] && this.targetGrid[i] === hex) count++;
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

    this.onUpdate?.({ type: "status" });
  }

  queueColorToSlot(hex) {
    if (this.completed || this.gameOver || this.timeExpired || this.isPaused) return;
    this.sfx.unlock();

    const optIdx = this.colorOptions.indexOf(hex);
    if (optIdx >= 0) this.currentColorIdx = optIdx;
    this.selectedColor = hex;

    if (this.countRemaining(hex) === 0) {
      if (optIdx >= 0) this.refillOptionAtIndex(optIdx);
      this.onUpdate?.({ type: "queue" });
      return;
    }

    this.activeColor = hex;
    this.activeSource = "tray";

    if (!this.hasAnyReachableCell(hex) && !this.hasAnyPocketFallbackCell()) {
      this.handleStuckColor(hex, optIdx);
      return;
    }

    this.sfx.tick(1);
    this.onUpdate?.({ type: "queue" });

    if (!this.isDelivering) {
      this.continueSweep();
    }
  }

  handleStuckColor(hex, optIdx = -1) {
    this.activeColor = null;
    this.activeSource = null;

    if (this.countRemaining(hex) === 0) {
      if (optIdx >= 0) this.refillOptionAtIndex(optIdx);
      this.onUpdate?.({ type: "queue" });
      return;
    }

    if (this.slots.length >= this.slotCapacity) {
      const unblocked = this.slots.some((sHex) => this.hasAnyReachableCell(sHex));
      if (!unblocked) {
        this.gameOver = true;
        this.gameOverReason = "Slot penuh & kurir tidak punya celah masuk!";
        this.stopWalk();
        this.stopClock();
        this.sfx.blocked();
        this.draw();
        this.onUpdate?.({ type: "gameover", reason: this.gameOverReason });
        return;
      }
      this.dispatchNextFromSlots();
      return;
    }

    if (!this.slots.includes(hex)) {
      this.slots.push(hex);
    }
    if (optIdx >= 0) {
      this.refillOptionAtIndex(optIdx);
    }

    this.sfx.blocked();
    this.onUpdate?.({ type: "queue" });

    if (!this.isDelivering) {
      this.dispatchNextFromSlots();
    }
  }

  continueSweep() {
    if (this.completed || this.gameOver || this.timeExpired || this.isPaused) return;

    const hex = this.activeColor;
    if (!hex) {
      this.dispatchNextFromSlots();
      return;
    }

    const allowFallback = this.hasAnyPocketFallbackCell();
    const targetIdx = this.findNextReachableTargetForColor(hex, allowFallback);

    if (targetIdx < 0) {
      const optIdx = this.activeSource === "tray" ? this.colorOptions.indexOf(hex) : -1;
      if (this.activeSource === "dock") {
        this.slots = this.slots.filter((s) => s !== hex);
        this.activeColor = null;
        this.activeSource = null;
        this.refillFinishedColors();
        this.onUpdate?.({ type: "queue" });
        this.dispatchNextFromSlots();
        return;
      }
      this.handleStuckColor(hex, optIdx);
      return;
    }

    const path = findPathToCell(this.gridSize, this.placedGrid, targetIdx, this.objectMask, {
      allowPocketFallback: allowFallback
    });

    this.startWalkToCell(hex, path || [targetIdx], targetIdx, () => {
      this.continueSweep();
    });
  }

  dispatchNextFromSlots() {
    if (this.completed || this.gameOver || this.timeExpired || this.isPaused || this.isDelivering) return;
    if (!this.slots.length) return;

    let chosenIdx = -1;
    let chosenHex = null;
    for (let s = 0; s < this.slots.length; s++) {
      const hex = this.slots[s];
      if (this.hasAnyReachableCell(hex)) {
        chosenIdx = s;
        chosenHex = hex;
        break;
      }
    }

    if (!chosenHex) {
      if (
        isBufferDeadlocked(
          this.gridSize,
          this.targetGrid,
          this.placedGrid,
          this.slots,
          this.slotCapacity,
          this.objectMask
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

    this.slots.splice(chosenIdx, 1);
    this.activeColor = chosenHex;
    this.activeSource = "dock";
    this.selectedColor = chosenHex;
    this.onUpdate?.({ type: "queue" });
    this.continueSweep();
  }

  startWalkToCell(hex, path, targetIdx, onDone) {
    this.stopWalk();
    this.walkPath = path;
    this.walkStep = 0;
    this.isDelivering = true;

    const cellSize = this.canvas.width / this.gridSize;
    const stepDurationMs = this.mode === "fast2x" ? 28 : 55;

    const animateSegment = (segIdx) => {
      if (this.isPaused || this.completed || this.gameOver || this.timeExpired) {
        this.walkTimer = setTimeout(() => animateSegment(segIdx), 100);
        return;
      }

      const fromIdx = this.walkPath[Math.max(0, segIdx - 1)];
      const toIdx = this.walkPath[segIdx];
      if (toIdx === undefined) {
        this.finishStep(hex, targetIdx, onDone);
        return;
      }

      const fromX = (fromIdx % this.gridSize) * cellSize + cellSize / 2;
      const fromY = Math.floor(fromIdx / this.gridSize) * cellSize + cellSize / 2;
      const toX = (toIdx % this.gridSize) * cellSize + cellSize / 2;
      const toY = Math.floor(toIdx / this.gridSize) * cellSize + cellSize / 2;
      const t0 = performance.now();

      const tickRaf = (now) => {
        if (this.isPaused || this.completed || this.gameOver || this.timeExpired) {
          this.walkRafId = requestAnimationFrame(tickRaf);
          return;
        }
        const t = Math.min(1, (now - t0) / stepDurationMs);
        this.courierPos = {
          x: fromX + (toX - fromX) * t,
          y: fromY + (toY - fromY) * t,
          hex,
          stepPhase: Math.sin((segIdx + t) * Math.PI * 2)
        };
        this.draw();

        if (t < 1) {
          this.walkRafId = requestAnimationFrame(tickRaf);
        } else if (segIdx + 1 < this.walkPath.length) {
          animateSegment(segIdx + 1);
        } else {
          this.finishStep(hex, targetIdx, onDone);
        }
      };

      this.walkRafId = requestAnimationFrame(tickRaf);
    };

    if (this.walkPath.length === 1) {
      animateSegment(0);
    } else {
      animateSegment(1);
    }
  }

  finishStep(hex, targetIdx, onDone) {
    if (
      targetIdx >= 0 &&
      this.objectMask[targetIdx] &&
      !this.placedGrid[targetIdx] &&
      this.targetGrid[targetIdx] === hex
    ) {
      this.placedGrid[targetIdx] = true;
      this.score += this.mode === "fast2x" ? 20 : 10;
      this.stepCounter += 1;
      this.sfx.tick(this.stepCounter);
    }

    this.refillFinishedColors();

    if (this.placedGrid.every(Boolean)) {
      this.completed = true;
      this.activeColor = null;
      this.activeSource = null;
      this.stopWalk();
      this.stopClock();
      this.sfx.win();
      this.draw();
      this.onUpdate?.({ type: "win" });
      return;
    }

    this.isDelivering = false;
    this.draw();
    this.onUpdate?.({ type: "queue" });
    onDone?.();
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

    if (this.sourceImg) {
      const minSide = Math.min(this.sourceImg.width, this.sourceImg.height);
      const sx = (this.sourceImg.width - minSide) / 2;
      const sy = (this.sourceImg.height - minSide) / 2;
      this.ctx.save();
      this.ctx.globalAlpha = this.completed ? 1 : 0.34;
      this.ctx.drawImage(
        this.sourceImg,
        sx,
        sy,
        minSide,
        minSide,
        0,
        0,
        this.canvas.width,
        this.canvas.height
      );
      this.ctx.restore();
    }

    let done = 0;
    for (let i = 0; i < size * size; i++) {
      if (!this.objectMask[i]) {
        done++;
        continue;
      }
      if (this.placedGrid[i]) {
        done++;
        const x = (i % size) * cell;
        const y = Math.floor(i / size) * cell;
        this.drawRoundedPiece(
          x + pad,
          y + pad,
          cell - pad * 2,
          rad,
          this.targetGrid[i],
          "rgba(255,255,255,0.18)"
        );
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
      upcoming: this.upcomingColors,
      mode: this.mode,
      isPaused: this.isPaused
    });
  }
}
