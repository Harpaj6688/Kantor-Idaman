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

  ensureCtx() {
    if (this.muted) return null;
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (AudioCtx) this.ctx = new AudioCtx();
    }
    if (this.ctx && this.ctx.state === "suspended") {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  playTurnSignalTick(pitchBoost = 0) {
    const ctx = this.ensureCtx();
    if (!ctx) return;

    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const filter = ctx.createBiquadFilter();
    const gain = ctx.createGain();

    osc.type = "triangle";
    const baseFreq = 520 + Math.min(240, pitchBoost * 18);
    osc.frequency.setValueAtTime(baseFreq, now);
    osc.frequency.exponentialRampToValueAtTime(baseFreq * 0.65, now + 0.045);

    filter.type = "lowpass";
    filter.frequency.setValueAtTime(1450, now);

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.05, now + 0.006);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.065);

    osc.connect(filter);
    filter.connect(gain);
    gain.connect(ctx.destination);

    osc.start(now);
    osc.stop(now + 0.07);
  }

  playColorDoneChime() {
    const ctx = this.ensureCtx();
    if (!ctx) return;

    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.type = "sine";
    osc.frequency.setValueAtTime(660, now);
    osc.frequency.exponentialRampToValueAtTime(880, now + 0.12);

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.035, now + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.18);

    osc.connect(gain);
    gain.connect(ctx.destination);

    osc.start(now);
    osc.stop(now + 0.2);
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
    this.colorOptions = []; // maksimal 10 warna per batch tantangan
    this.currentColorIdx = 0;
    this.selectedColor = null;
    this.completed = false;
    this.score = 0;
    this.bgColor = null;

    this.sourceImg = null;
    this.ghostAlpha = 0;

    // Auto-runner state
    this.timer = null;
    this.isRunning = false;
    this.isPaused = false;
    this.speedMultiplier = 1; // 1x, 2x, 4x
    this.pendingCells = [];
    this.flyingPiece = null; // { hex, fromX, fromY, toX, toY, progress }
    this.stepCounter = 0;
  }

  stopRunner() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.isRunning = false;
    this.flyingPiece = null;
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
    this.stopRunner();
    this.sourceImg = img;
    this.ghostAlpha = 0;
    this.isPaused = false;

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

    this.palette = [...freq.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([hex]) => hex);

    this.buildNextColorBatch();
    this.completed = false;
    this.score = 0;
    this.draw();
    this.startAutoDelivery();
  }

  // Ambil maksimal 10 warna aktif dari sisa objek yang belum selesai
  buildNextColorBatch() {
    const remaining = this.palette.filter((hex) => this.countRemaining(hex) > 0);
    this.colorOptions = remaining.slice(0, 10);
    this.currentColorIdx = 0;
    this.selectedColor = this.colorOptions[0] || null;
    this.pendingCells = this.selectedColor ? this.collectCellsForColor(this.selectedColor) : [];
    this.onUpdate?.({ type: "queue" });
  }

  collectCellsForColor(hex) {
    const list = [];
    for (let i = 0; i < this.targetGrid.length; i++) {
      if (!this.placedGrid[i] && this.targetGrid[i] === hex) list.push(i);
    }
    return list;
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
    return this.sfx.muted;
  }

  setSpeed(mult) {
    this.speedMultiplier = mult;
    if (this.isRunning && !this.isPaused) {
      this.startAutoDelivery();
    }
  }

  togglePause() {
    if (this.completed) return false;
    this.isPaused = !this.isPaused;
    if (!this.isPaused) {
      this.startAutoDelivery();
    } else {
      this.stopRunner();
    }
    this.onUpdate?.({ type: "status" });
    return this.isPaused;
  }

  // Jalankan pengiriman otomatis warna 1 -> 10 ke kotak kosong yang sesuai
  startAutoDelivery() {
    this.stopRunner();
    if (this.completed || this.isPaused) return;

    this.isRunning = true;
    const baseMs = 95;
    const intervalMs = Math.max(22, Math.round(baseMs / this.speedMultiplier));

    this.timer = setInterval(() => {
      if (this.isPaused || this.completed) return;

      // Jika warna aktif saat ini sudah habis, geser otomatis ke warna berikutnya di opsi 10 warna
      if (!this.pendingCells.length) {
        this.sfx.playColorDoneChime();
        this.currentColorIdx += 1;

        if (this.currentColorIdx >= this.colorOptions.length) {
          const stillHasRemaining = this.palette.some((hex) => this.countRemaining(hex) > 0);
          if (stillHasRemaining) {
            this.buildNextColorBatch();
          } else {
            this.finishLevel();
            return;
          }
        } else {
          this.selectedColor = this.colorOptions[this.currentColorIdx];
          this.pendingCells = this.collectCellsForColor(this.selectedColor);
          this.onUpdate?.({ type: "queue" });
        }
      }

      const batch = this.speedMultiplier >= 4 ? 3 : this.speedMultiplier >= 2 ? 2 : 1;
      for (let b = 0; b < batch && this.pendingCells.length; b++) {
        const idx = this.pendingCells.shift();
        if (this.placedGrid[idx]) continue;

        const cellSize = this.canvas.width / this.gridSize;
        const toX = (idx % this.gridSize) * cellSize + cellSize / 2;
        const toY = Math.floor(idx / this.gridSize) * cellSize + cellSize / 2;

        // Titik asal efek "terbang" dari tray warna di bawah canvas
        const traySlot = this.currentColorIdx % Math.max(1, this.colorOptions.length);
        const fromX = ((traySlot + 0.5) / Math.max(1, this.colorOptions.length)) * this.canvas.width;
        const fromY = this.canvas.height + 10;

        this.flyingPiece = { hex: this.selectedColor, fromX, fromY, toX, toY };
        this.placedGrid[idx] = true;
        this.score += 10;
        this.stepCounter += 1;

        if (this.stepCounter % 2 === 1) {
          this.sfx.playTurnSignalTick(this.stepCounter % 8);
        }
      }

      this.draw();
      this.onUpdate?.({ type: "queue" });
    }, intervalMs);
  }

  finishLevel() {
    this.stopRunner();
    this.completed = true;
    this.draw();
  }

  drawRoundedPiece(x, y, size, radius, fill, stroke) {
    const r = Math.min(radius, size / 2);
    this.ctx.beginPath();
    this.ctx.roundRect(x, y, size, size, r);
    if (fill) {
      this.ctx.fillStyle = fill;
      this.ctx.fill();
    }
    if (stroke) {
      this.ctx.strokeStyle = stroke;
      this.ctx.stroke();
    }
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

    // Indikator kepingan yang baru mendarat
    if (this.flyingPiece && !this.completed) {
      this.ctx.save();
      this.ctx.strokeStyle = "#ffffff";
      this.ctx.lineWidth = 2;
      this.ctx.beginPath();
      this.ctx.arc(this.flyingPiece.toX, this.flyingPiece.toY, Math.max(4, cell * 0.48), 0, Math.PI * 2);
      this.ctx.stroke();
      this.ctx.restore();
    }

    const pct = Math.round((done / (size * size)) * 100);
    if (done === size * size && !this.completed) {
      this.finishLevel();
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
      score: this.score,
      isRunning: this.isRunning,
      isPaused: this.isPaused
    });
  }
}
