import {
  getBufferCapacityByTier,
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

function snapToCoreHex(r, g, b) {
  const cores = [
    "#e11d48",
    "#f97316",
    "#eab308",
    "#22c55e",
    "#06b6d4",
    "#3b82f6",
    "#cbd5e1",
    "#334155"
  ];
  const candidate = rgbToHex(r, g, b);
  let best = cores[0];
  let bestD = Infinity;
  for (const c of cores) {
    const d = colorDist(candidate, c);
    if (d < bestD) {
      bestD = d;
      best = c;
    }
  }
  return best;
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

    // Antrian tugas 1-klik per warna (maksimal 10 sel per klik)
    this.activeBatchQueue = [];
    this.activeBatchColor = null;
    this.batchQuotaPerClick = 10;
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

    const visited = new Uint8Array(total);
    const isBgLike = new Uint8Array(total);
    const queue = [];

    const tryPush = (idx) => {
      if (visited[idx]) return;
      if (colorDist(target[idx], bgHex) <= 58) {
        visited[idx] = 1;
        isBgLike[idx] = 1;
        queue.push(idx);
      }
    };

    for (let i = 0; i < size; i++) {
      tryPush(i);
      tryPush((size - 1) * size + i);
      tryPush(i * size);
      tryPush(i * size + (size - 1));
    }

    while (queue.length) {
      const cur = queue.shift();
      const x = cur % size;
      const y = Math.floor(cur / size);
      if (x > 0) tryPush(cur - 1);
      if (x < size - 1) tryPush(cur + 1);
      if (y > 0) tryPush(cur - size);
      if (y < size - 1) tryPush(cur + size);
    }

    const mask = Array(total).fill(true);
    for (let i = 0; i < total; i++) {
      if (isBgLike[i]) mask[i] = false;
    }
    return mask;
  }

  loadFromImage(img, gridSize, tier = "Easy") {
    this.stopWalk();
    this.stopClock();
    this.activeBatchQueue = [];
    this.activeBatchColor = null;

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
    const rawTarget = [];
    for (let i = 0; i < gridSize * gridSize; i++) {
      rawTarget.push(rgbToHex(data[i * 4], data[i * 4 + 1], data[i * 4 + 2]));
    }

    this.objectMask = this.buildObjectMask(rawTarget, gridSize);
    this.targetGrid = rawTarget.map((hex, i) =>
      this.objectMask[i] ? snapToCoreHex(...Object.values(hexToRgb(hex))) : hex
    );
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

    this.palette = [...freq.entries()]
      .sort((a, b) => {
        const aMud = isShadowOrMuddy(a[0]) ? 1 : 0;
        const bMud = isShadowOrMuddy(b[0]) ? 1 : 0;
        if (aMud !== bMud) return aMud - bMud;
        return b[1] - a[1];
      })
      .map(([hex]) => hex);

    this.buildNextColorBatch();
    this.draw();
    this.onUpdate?.({ type: "status" });
  }

  // Cari semua sel warna `hex` yang kosong & punya jalur BFS, urut dari paling luar
  findReachableTargetsForColor(hex, placedSnapshot = this.placedGrid, maxCount = 999) {
    const size = this.gridSize;
    const center = (size - 1) / 2;
    const candidates = [];

    for (let i = 0; i < this.targetGrid.length; i++) {
      if (!this.objectMask[i] || placedSnapshot[i] || this.targetGrid[i] !== hex) continue;
      const path = findPathToCell(size, placedSnapshot, i, this.objectMask);
      if (!path || path.length === 0) continue;

      const x = i % size;
      const y = Math.floor(i / size);
      const edgeDist = Math.min(x, y, size - 1 - x, size - 1 - y);
      const radialDist = Math.hypot(x - center, y - center);
      candidates.push({ targetIdx: i, pathLength: path.length, edgeDist, radialDist });
    }

    // Prioritas: paling luar (edgeDist kecil & radialDist besar), lalu jalur terpendek
    candidates.sort(
      (a, b) =>
        a.edgeDist - b.edgeDist ||
        b.radialDist - a.radialDist ||
        a.pathLength - b.pathLength
    );

    return candidates.slice(0, maxCount).map((c) => c.targetIdx);
  }

  hasAnyReachableCell(hex) {
    return this.findReachableTargetsForColor(hex, this.placedGrid, 1).length > 0;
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
      return true;
    }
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

    // Lepas warna di dock yang sudah selesai total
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

  // 1-klik swatch: jalankan batch terluar; jika tidak bisa jalan / melebihi sisa, masuk dock + refill opsi
  queueColorToSlot(hex) {
    if (this.completed || this.gameOver || this.timeExpired || this.isPaused) return;
    this.sfx.unlock();

    const optIdx = this.colorOptions.indexOf(hex);
    if (optIdx >= 0) this.currentColorIdx = optIdx;
    this.selectedColor = hex;

    const remaining = this.countRemaining(hex);
    if (remaining === 0) {
      if (optIdx >= 0) this.refillOptionAtIndex(optIdx);
      this.onUpdate?.({ type: "queue" });
      return;
    }

    // Rencanakan batch sel terluar yang terbuka (maksimal 10 per klik)
    const simPlaced = this.placedGrid.slice();
    const batchTargets = [];
    for (let k = 0; k < this.batchQuotaPerClick; k++) {
      const nextList = this.findReachableTargetsForColor(hex, simPlaced, 1);
      if (!nextList.length) break;
      const tIdx = nextList[0];
      batchTargets.push(tIdx);
      simPlaced[tIdx] = true;
    }

    // Jika tidak ada sel yang terbuka (ketutup di belakang warna lain) -> masuk dock + refill swatch
    if (batchTargets.length === 0) {
      this.parkIntoDockAndRefill(hex, optIdx);
      return;
    }

    // Jika swatch yang diklik lebih besar dari sisa atau hanya sebagian terbuka, tetap eksekusi batch dulu
    this.activeBatchColor = hex;
    this.activeBatchQueue = batchTargets;
    this.sfx.tick(1);
    this.onUpdate?.({ type: "queue" });

    if (!this.isDelivering) {
      this.runNextBatchStep();
    }
  }

  parkIntoDockAndRefill(hex, optIdx = -1) {
    if (this.slots.length >= this.slotCapacity) {
      // Cek dulu apakah ada warna di dock yang sekarang sudah terbuka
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

    // Coba jalankan slot yang sudah punya jalur (kalau ada yang kebuka)
    if (!this.isDelivering) {
      this.dispatchNextFromSlots();
    }
  }

  buildWalkPoints(targetIdx) {
    const rawPath = findPathToCell(this.gridSize, this.placedGrid, targetIdx, this.objectMask);
    const size = this.gridSize;
    const tx = targetIdx % size;
    const ty = Math.floor(targetIdx / size);

    const edges = [
      { idx: ty * size, d: tx },
      { idx: ty * size + (size - 1), d: size - 1 - tx },
      { idx: tx, d: ty },
      { idx: (size - 1) * size + tx, d: size - 1 - ty }
    ];
    edges.sort((a, b) => a.d - b.d);
    const startIdx = edges[0].idx;

    if (rawPath && rawPath.length > 1) return rawPath;
    if (startIdx === targetIdx) return [targetIdx];
    return [startIdx, targetIdx];
  }

  runNextBatchStep() {
    if (this.completed || this.gameOver || this.timeExpired || this.isPaused) return;

    const hex = this.activeBatchColor;
    if (!hex || !this.activeBatchQueue.length) {
      this.activeBatchColor = null;
      this.activeBatchQueue = [];
      this.isDelivering = false;
      this.courierPos = null;
      this.refillFinishedColors();
      this.draw();
      this.onUpdate?.({ type: "queue" });
      this.dispatchNextFromSlots();
      return;
    }

    // Cari target berikutnya di batch yang masih valid & terbuka (fallback cari kotak warna sama)
    let targetIdx = this.activeBatchQueue.shift();
    if (
      !this.objectMask[targetIdx] ||
      this.placedGrid[targetIdx] ||
      this.targetGrid[targetIdx] !== hex ||
      !findPathToCell(this.gridSize, this.placedGrid, targetIdx, this.objectMask)
    ) {
      const fallback = this.findReachableTargetsForColor(hex, this.placedGrid, 1);
      targetIdx = fallback[0] ?? -1;
    }

    if (targetIdx < 0) {
      this.activeBatchColor = null;
      this.activeBatchQueue = [];
      this.isDelivering = false;
      this.courierPos = null;
      if (this.countRemaining(hex) > 0) {
        const optIdx = this.colorOptions.indexOf(hex);
        this.parkIntoDockAndRefill(hex, optIdx);
      } else {
        this.refillFinishedColors();
        this.onUpdate?.({ type: "queue" });
      }
      return;
    }

    const path = this.buildWalkPoints(targetIdx);
    this.startWalkToCell(hex, path, targetIdx, () => {
      this.runNextBatchStep();
    });
  }

  dispatchNextFromSlots() {
    if (this.completed || this.gameOver || this.timeExpired || this.isPaused || this.isDelivering) return;
    if (!this.slots.length) return;

    let chosenSlotIdx = -1;
    let chosenHex = null;
    let chosenTargets = null;

    for (let s = 0; s < this.slots.length; s++) {
      const hex = this.slots[s];
      const targets = this.findReachableTargetsForColor(hex, this.placedGrid, this.batchQuotaPerClick);
      if (targets.length > 0) {
        chosenSlotIdx = s;
        chosenHex = hex;
        chosenTargets = targets;
        break;
      }
    }

    if (!chosenTargets) {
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

    this.slots.splice(chosenSlotIdx, 1);
    this.activeBatchColor = chosenHex;
    this.activeBatchQueue = chosenTargets;
    this.selectedColor = chosenHex;
    this.onUpdate?.({ type: "queue" });
    this.runNextBatchStep();
  }

  startWalkToCell(hex, path, targetIdx, onDone) {
    this.stopWalk();
    this.walkPath = path;
    this.walkStep = 0;
    this.isDelivering = true;

    const cellSize = this.canvas.width / this.gridSize;
    const stepDurationMs = this.mode === "fast2x" ? 32 : 70;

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
      this.activeBatchQueue = [];
      this.activeBatchColor = null;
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

    let done = 0;
    for (let i = 0; i < size * size; i++) {
      if (!this.objectMask[i]) {
        done++;
        continue;
      }

      const x = (i % size) * cell;
      const y = Math.floor(i / size) * cell;
      if (this.placedGrid[i]) {
        done++;
        this.drawRoundedPiece(
          x + pad,
          y + pad,
          cell - pad * 2,
          rad,
          this.targetGrid[i],
          "rgba(255,255,255,0.18)"
        );
      } else {
        const isCurrent = this.targetGrid[i] === this.selectedColor;
        const border = isCurrent ? "rgba(125,211,252,0.75)" : "rgba(255,255,255,0.18)";
        this.drawRoundedPiece(x + pad, y + pad, cell - pad * 2, rad, null, border);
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
