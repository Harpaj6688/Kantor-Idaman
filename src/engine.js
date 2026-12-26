function quantizeHex(r, g, b) {
  const step = 32;
  const q = (v) => Math.min(255, Math.round(v / step) * step);
  const hex = (n) => n.toString(16).padStart(2, "0");
  return `#${hex(q(r))}${hex(q(g))}${hex(q(b))}`;
}

class SoftSoundFX {
  constructor() {
    this.ctx = null;
    this.muted = false;
  }

  unlock() {
    if (this.muted) return null;
    try {
      if (!this.ctx) {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (!AudioCtx) return null;
        this.ctx = new AudioCtx();
      }
      if (this.ctx.state === "suspended") {
        this.ctx.resume().catch(() => {});
      }
      // Micro silent buffer untuk memastikan iOS/Chrome melepas audio lock
      const buf = this.ctx.createBuffer(1, 1, 22050);
      const src = this.ctx.createBufferSource();
      src.buffer = buf;
      src.connect(this.ctx.destination);
      src.start(0);
      return this.ctx;
    } catch {
      return null;
    }
  }

  playTurnSignalTick(pitchBoost = 0) {
    const ctx = this.unlock();
    if (!ctx) return;
    const now = ctx.currentTime;

    // Body klik lembut ala lampu sen mobil
    const osc = ctx.createOscillator();
    const filter = ctx.createBiquadFilter();
    const gain = ctx.createGain();

    osc.type = "triangle";
    const baseFreq = 580 + Math.min(240, pitchBoost * 22);
    osc.frequency.setValueAtTime(baseFreq, now);
    osc.frequency.exponentialRampToValueAtTime(baseFreq * 0.58, now + 0.055);

    filter.type = "bandpass";
    filter.frequency.setValueAtTime(1350, now);
    filter.Q.setValueAtTime(1.8, now);

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.14, now + 0.008);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.085);

    osc.connect(filter);
    filter.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.09);
  }

  playColorDoneChime() {
    const ctx = this.unlock();
    if (!ctx) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.type = "sine";
    osc.frequency.setValueAtTime(640, now);
    osc.frequency.exponentialRampToValueAtTime(920, now + 0.14);

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.09, now + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.22);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.24);
  }
}

export class MosaicEngine {
  constructor(canvas, onUpdate) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.onUpdate = onUpdate;
    this.sfx = new SoftSoundFX();

    this.gridSize = 16;
    this.targetGrid = [];
    this.placedGrid = [];
    this.palette = [];
    this.colorOptions = [];
    this.lockedColors = new Set();
    this.currentColorIdx = 0;
    this.selectedColor = null;
    this.completed = false;
    this.timeExpired = false;
    this.score = 0;
    this.bgColor = null;
    this.sourceImg = null;
    this.ghostAlpha = 0;

    this.mode = "normal"; // "normal" | "fast2x"
    this.timeLimitSec = 180;
    this.remainingSec = 180;
    this.timerActive = false;
    this.clockInterval = null;

    this.runnerTimer = null;
    this.isDelivering = false;
    this.isPaused = false;
    this.pendingCells = [];
    this.worker = null;
    this.stepCounter = 0;
  }

  stopDelivery() {
    if (this.runnerTimer) {
      clearInterval(this.runnerTimer);
      this.runnerTimer = null;
    }
    this.isDelivering = false;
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

  loadFromImage(img, gridSize) {
    this.stopDelivery();
    this.stopClock();
    this.sourceImg = img;
    this.ghostAlpha = 0;
    this.isPaused = false;
    this.timeExpired = false;
    this.completed = false;
    this.worker = null;
    this.pendingCells = [];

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
    const paletteSet = new Set();
    for (let i = 0; i < gridSize * gridSize; i++) {
      const hex = quantizeHex(data[i * 4], data[i * 4 + 1], data[i * 4 + 2]);
      target.push(hex);
      paletteSet.add(hex);
    }

    this.gridSize = gridSize;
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

    this.remainingSec = this.timeLimitSec;
    this.score = 0;
    this.buildNextColorBatch();
    this.draw();
    this.onUpdate?.({ type: "status" });
  }

  buildNextColorBatch() {
    const remaining = this.palette.filter((hex) => this.countRemaining(hex) > 0);
    // Acak urutan sedikit agar variasi warna terasa lebih menantang
    const shuffled = [...remaining].sort(() => Math.random() - 0.5);
    this.colorOptions = shuffled.slice(0, 10);

    // Kunci ~40% warna di batch (minimal 1 kalau opsi >= 3) agar tantangan terasa
    const lockCount = this.colorOptions.length >= 3
      ? Math.max(1, Math.floor(this.colorOptions.length * 0.4))
      : 0;
    this.lockedColors = new Set(this.colorOptions.slice(-lockCount));

    this.currentColorIdx = 0;
    this.selectedColor = this.colorOptions[0] || null;
    this.pendingCells = [];
    this.onUpdate?.({ type: "queue" });
  }

  unlockSomeColors() {
    const lockedArr = [...this.lockedColors];
    const toUnlock = lockedArr.slice(0, Math.max(1, Math.ceil(lockedArr.length / 2)));
    toUnlock.forEach((c) => this.lockedColors.delete(c));
  }

  isColorLocked(hex) {
    return this.lockedColors.has(hex);
  }

  collectCellsForColor(hex) {
    const list = [];
    for (let i = 0; i < this.targetGrid.length; i++) {
      if (!this.placedGrid[i] && this.targetGrid[i] === hex) list.push(i);
    }
    return list;
  }

  // Potongan cicilan acak (misal dari 300 -> 23, 39, 10, 54, dst.)
  pickRandomInstallmentCells(hex) {
    const all = this.collectCellsForColor(hex);
    if (!all.length) return [];
    const total = all.length;
    if (total <= 6) return all;

    const minChunk = Math.max(4, Math.floor(total * 0.08));
    const maxChunk = Math.max(minChunk + 2, Math.floor(total * 0.34));
    const chunkSize = Math.min(total, minChunk + Math.floor(Math.random() * (maxChunk - minChunk + 1)));

    // Ambil klaster berdekatan agar animasi kurir terlihat natural
    const startIdx = Math.floor(Math.random() * total);
    const ordered = [...all.slice(startIdx), ...all.slice(0, startIdx)];
    return ordered.slice(0, chunkSize);
  }

  countRemaining(hex) {
    let count = 0;
    for (let i = 0; i < this.targetGrid.length; i++) {
      if (!this.placedGrid[i] && this.targetGrid[i] === hex) count++;
    }
    return count;
  }

  toggleGhost() {
    this.ghostAlpha = this.ghostAlpha > 0 ? 0 : 0.24;
    this.draw();
  }

  toggleMute() {
    this.sfx.muted = !this.sfx.muted;
    if (!this.sfx.muted) this.sfx.playTurnSignalTick(1);
    return this.sfx.muted;
  }

  restartRunnerIfDelivering() {
    if (!this.isDelivering) return;
    if (this.runnerTimer) {
      clearInterval(this.runnerTimer);
      this.runnerTimer = null;
    }
    const isFast = this.mode === "fast2x";
    const intervalMs = isFast ? 130 : 420;
    const cellSize = this.canvas.width / this.gridSize;

    this.runnerTimer = setInterval(() => {
      if (this.isPaused || this.completed || this.timeExpired) return;

      if (!this.pendingCells.length) {
        this.stopDelivery();
        this.sfx.playColorDoneChime();

        // Buka sebagian warna terkunci setiap kali 1 cicilan beres
        this.unlockSomeColors();

        const stillHasRemaining = this.palette.some((c) => this.countRemaining(c) > 0);
        if (!stillHasRemaining) {
          this.completed = true;
          this.stopClock();
        } else if (this.colorOptions.every((c) => this.countRemaining(c) === 0)) {
          this.buildNextColorBatch();
        }
        this.draw();
        this.onUpdate?.({ type: "queue" });
        return;
      }

      const idx = this.pendingCells.shift();
      if (this.placedGrid[idx]) return;

      const targetX = (idx % this.gridSize) * cellSize + cellSize / 2;
      const targetY = Math.floor(idx / this.gridSize) * cellSize + cellSize / 2;
      const prevX = this.worker ? this.worker.x : this.canvas.width * 0.5;
      const prevY = this.worker ? this.worker.y : this.canvas.height + 6;

      this.worker = {
        fromX: prevX,
        fromY: prevY,
        x: targetX,
        y: targetY,
        hex: this.selectedColor,
        stepPhase: this.stepCounter % 2 === 0 ? 1 : -1
      };

      this.placedGrid[idx] = true;
      this.score += this.mode === "fast2x" ? 20 : 10;
      this.stepCounter += 1;

      if (this.mode === "fast2x" ? this.stepCounter % 2 === 1 : true) {
        this.sfx.playTurnSignalTick(this.stepCounter % 8);
      }

      this.draw();
      this.onUpdate?.({ type: "queue" });
    }, intervalMs);
  }

  // Adaptif: bisa pindah dari Normal ke 2x Fast kapan saja (termasuk saat cicilan berjalan)
  setNormalMode() {
    this.sfx.unlock();
    this.mode = "normal";
    this.stopClock();
    this.isPaused = false;
    this.restartRunnerIfDelivering();
    this.onUpdate?.({ type: "status" });
  }

  // Adaptif: bisa pindah dari 2x Fast ke Normal kapan saja (termasuk saat cicilan berjalan)
  activateFast2xMode() {
    if (this.completed || this.timeExpired) return;
    this.sfx.unlock();
    this.mode = "fast2x";
    this.isPaused = false;

    if (!this.timerActive) {
      this.timerActive = true;
      this.clockInterval = setInterval(() => {
        if (this.completed || this.isPaused || !this.timerActive) return;
        this.remainingSec -= 1;
        if (this.remainingSec <= 0) {
          this.remainingSec = 0;
          this.timeExpired = true;
          this.stopDelivery();
          this.stopClock();
          this.draw();
          this.onUpdate?.({ type: "timeout" });
          return;
        }
        this.onUpdate?.({ type: "timer" });
      }, 1000);
    }

    this.restartRunnerIfDelivering();
    this.onUpdate?.({ type: "status" });
  }

  togglePause() {
    if (this.completed || this.timeExpired) return false;
    this.sfx.unlock();
    this.isPaused = !this.isPaused;
    this.onUpdate?.({ type: "status" });
    return this.isPaused;
  }

  deliverColor(hex) {
    if (this.completed || this.timeExpired || this.isPaused || this.isDelivering) return;
    if (this.isColorLocked(hex)) {
      this.sfx.playTurnSignalTick(0);
      this.onUpdate?.({ type: "locked", hex });
      return;
    }

    this.sfx.unlock();
    const chunk = this.pickRandomInstallmentCells(hex);
    if (!chunk.length) return;

    const idxInOptions = this.colorOptions.indexOf(hex);
    if (idxInOptions >= 0) this.currentColorIdx = idxInOptions;
    this.selectedColor = hex;
    this.pendingCells = chunk;
    this.isDelivering = true;

    this.sfx.playTurnSignalTick(2);
    this.onUpdate?.({ type: "queue" });
    this.restartRunnerIfDelivering();
  }

  drawRoundedPiece(x, y, size, radius, fill, stroke) {
    const r = Math.min(radius, size / 2);
    this.ctx.beginPath();
    this.ctx.roundRect(x, y, size, size, r);
    if (fill) { this.ctx.fillStyle = fill; this.ctx.fill(); }
    if (stroke) { this.ctx.strokeStyle = stroke; this.ctx.stroke(); }
  }

  drawMiniOfficeWorker(worker, cellSize) {
    if (!worker || this.completed) return;
    const scale = Math.max(0.55, Math.min(1.35, cellSize / 24));
    const ctx = this.ctx;
    ctx.save();
    ctx.translate(worker.x, worker.y);
    ctx.scale(scale, scale);

    ctx.strokeStyle = "#1f2937";
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.moveTo(-2, 3); ctx.lineTo(-4 + worker.stepPhase * 2, 9);
    ctx.moveTo(2, 3);  ctx.lineTo(4 - worker.stepPhase * 2, 9);
    ctx.stroke();

    ctx.fillStyle = "#f8fafc";
    ctx.fillRect(-5, -4, 10, 8);
    ctx.fillStyle = worker.hex || "#4ea8de";
    ctx.fillRect(-3.5, -2.5, 7, 5);

    ctx.fillStyle = "#fde68a";
    ctx.beginPath();
    ctx.arc(0, -8, 4.2, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = "#0f172a";
    ctx.fillRect(-4, -12, 8, 2.5);
    ctx.restore();
  }

  draw() {
    const size = this.gridSize;
    const cell = this.canvas.width / size;
    const pad = size >= 32 ? 0.35 : size >= 24 ? 0.6 : 1.1;
    const rad = size >= 32 ? 1.2 : size >= 24 ? 2.2 : 4;
    this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);

    if (this.sourceImg && this.ghostAlpha > 0) {
      const minSide = Math.min(this.sourceImg.width, this.sourceImg.height);
      const sx = (this.sourceImg.width - minSide) / 2;
      const sy = (this.sourceImg.height - minSide) / 2;
      this.ctx.save();
      this.ctx.globalAlpha = this.ghostAlpha;
      this.ctx.drawImage(this.sourceImg, sx, sy, minSide, minSide, 0, 0, this.canvas.width, this.canvas.height);
      this.ctx.restore();
    }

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
        const bg = isCurrent ? "rgba(78,168,222,0.2)" : "#161a20";
        const border = isCurrent ? "#7dd3fc" : "rgba(45,53,64,0.65)";
        this.drawRoundedPiece(x + pad, y + pad, cell - pad * 2, rad, bg, border);
      }
    }

    if (this.mode === "normal" && this.isDelivering) {
      this.drawMiniOfficeWorker(this.worker, cell);
    }

    const pct = Math.round((done / (size * size)) * 100);
    if (done === size * size && !this.completed) {
      this.completed = true;
      this.stopDelivery();
      this.stopClock();
    }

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
      timeExpired: this.timeExpired,
      score: this.score,
      remainingSec: this.remainingSec,
      timerActive: this.timerActive,
      mode: this.mode,
      isPaused: this.isPaused
    });
  }
}
