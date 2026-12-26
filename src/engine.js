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

  // Suara klik soft ala lampu sen mobil (versi halus, low-pass)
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
    gain.gain.linearRampToValueAtTime(0.055, now + 0.006);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.065);

    osc.connect(filter);
    filter.connect(gain);
    gain.connect(ctx.destination);

    osc.start(now);
    osc.stop(now + 0.07);
  }

  playLockedChime() {
    const ctx = this.ensureCtx();
    if (!ctx) return;

    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.type = "sine";
    osc.frequency.setValueAtTime(660, now);
    osc.frequency.exponentialRampToValueAtTime(880, now + 0.12);

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.04, now + 0.015);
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
    this.unlockedColors = new Set(); // warna yang dibuka sistem
    this.activeQueue = [];     // pilihan warna aktif dari sistem
    this.selectedColor = null;
    this.completed = false;
    this.score = 0;
    this.bgColor = null;

    this.sourceImg = null;
    this.ghostAlpha = 0;

    // Antrean animasi "berjalan" mengisi kotak
    this.fillTimer = null;
    this.isFilling = false;
    this.fillQueue = [];
    this.fillStepCount = 0;
  }

  stopFillAnimation() {
    if (this.fillTimer) {
      clearInterval(this.fillTimer);
      this.fillTimer = null;
    }
    this.isFilling = false;
    this.fillQueue = [];
    this.fillStepCount = 0;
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
    this.stopFillAnimation();
    this.sourceImg = img;
    this.ghostAlpha = 0;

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

    // Urutkan palet objek dari yang paling banyak kotaknya
    const freq = new Map();
    for (let i = 0; i < target.length; i++) {
      if (this.placedGrid[i]) continue;
      const hex = target[i];
      freq.set(hex, (freq.get(hex) || 0) + 1);
    }
    this.palette = [...freq.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([hex]) => hex);

    // Sistem mengunci warna: buka 3 warna awal saja
    this.unlockedColors = new Set(this.palette.slice(0, 3));
    this.completed = false;
    this.score = 0;
    this.refreshQueue();
    this.draw();
  }

  toggleGhost() {
    this.ghostAlpha = this.ghostAlpha > 0 ? 0 : 0.24;
    this.draw();
  }

  toggleMute() {
    this.sfx.muted = !this.sfx.muted;
    return this.sfx.muted;
  }

  countRemaining(hex) {
    let count = 0;
    for (let i = 0; i < this.targetGrid.length; i++) {
      if (!this.placedGrid[i] && this.targetGrid[i] === hex) count++;
    }
    return count;
  }

  // Buka warna baru dari palet terkunci jika slot aktif berkurang
  unlockNextIfNeeded() {
    const remainingLocked = this.palette.filter(
      (hex) => !this.unlockedColors.has(hex) && this.countRemaining(hex) > 0
    );
    while (this.activeQueue.length < 3 && remainingLocked.length > 0) {
      const nextHex = remainingLocked.shift();
      this.unlockedColors.add(nextHex);
      this.activeQueue.push(nextHex);
    }
  }

  refreshQueue() {
    const active = [...this.unlockedColors].filter((hex) => this.countRemaining(hex) > 0);
    this.activeQueue = active.slice(0, 4);
    this.unlockNextIfNeeded();
    this.selectedColor = this.activeQueue[0] || null;
    this.onUpdate?.({ type: "queue" });
  }

  rerollLockedChallenge() {
    if (this.isFilling || this.completed) return;
    const remaining = this.palette.filter((hex) => this.countRemaining(hex) > 0);
    if (remaining.length <= 1) return;

    // Putar tantangan warna yang disediakan sistem (tetap terbatas)
    const shuffled = [...remaining].sort(() => Math.random() - 0.5);
    this.unlockedColors = new Set(shuffled.slice(0, Math.min(3, shuffled.length)));
    this.sfx.playTurnSignalTick(2);
    this.refreshQueue();
  }

  // Klik 1 warna -> warna otomatis berjalan mengisi kotak kosong yang cocok
  triggerColorWave(hex) {
    if (this.completed || this.isFilling) return;
    if (!this.unlockedColors.has(hex)) return;

    const indices = [];
    for (let i = 0; i < this.targetGrid.length; i++) {
      if (!this.placedGrid[i] && this.targetGrid[i] === hex) {
        indices.push(i);
      }
    }
    if (indices.length === 0) {
      this.refreshQueue();
      return;
    }

    this.selectedColor = hex;
    this.fillQueue = indices;
    this.isFilling = true;
    this.fillStepCount = 0;
    this.onUpdate?.({ type: "queue" });

    // Kecepatan wave menyesuaikan ukuran grid biar tetap snappy
    const batchSize = this.gridSize >= 32 ? 4 : this.gridSize >= 24 ? 2 : 1;
    const intervalMs = this.gridSize >= 32 ? 26 : 36;

    this.fillTimer = setInterval(() => {
      if (!this.fillQueue.length) {
        this.stopFillAnimation();
        this.sfx.playLockedChime();
        this.refreshQueue();
        this.draw();
        return;
      }

      for (let b = 0; b < batchSize && this.fillQueue.length; b++) {
        const idx = this.fillQueue.shift();
        this.placedGrid[idx] = true;
        this.score += 10;
        this.fillStepCount += 1;
      }

      // Ritme klik soft ala lampu sen mobil
      if (this.fillStepCount % 2 === 1) {
        this.sfx.playTurnSignalTick(this.fillStepCount % 8);
      }

      this.draw();
    }, intervalMs);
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
        const isUnlocked = this.unlockedColors.has(this.targetGrid[i]);
        const isSelected = this.targetGrid[i] === this.selectedColor;
        const bg = isSelected
          ? "rgba(78,168,222,0.22)"
          : isUnlocked
            ? "#232a35"
            : "#14181e";
        const border = isSelected ? "#7dd3fc" : "rgba(45,53,64,0.65)";
        this.drawRoundedPiece(x + pad, y + pad, cell - pad * 2, rad, bg, border);
      }
    }

    const pct = Math.round((done / (size * size)) * 100);
    if (done === size * size) {
      this.stopFillAnimation();
      this.completed = true;
      if (this.sourceImg) {
        const minSide = Math.min(this.sourceImg.width, this.sourceImg.height);
        const sx = (this.sourceImg.width - minSide) / 2;
        const sy = (this.sourceImg.height - minSide) / 2;
        this.ctx.drawImage(this.sourceImg, sx, sy, minSide, minSide, 0, 0, this.canvas.width, this.canvas.height);
      }
    }

    this.onUpdate?.({
      type: "progress",
      pct,
      completed: this.completed,
      score: this.score,
      isFilling: this.isFilling
    });
  }
}
