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
    this.gridSize = 16;
    this.targetGrid = [];
    this.placedGrid = [];
    this.palette = [];
    this.activeQueue = [];
    this.selectedColor = null;
    this.completed = false;
    this.gameOver = false;
    this.wrongFlash = null;
    this.score = 0;
    this.combo = 0;
    this.lives = 5;
    this.sourceImg = null;
    this.ghostAlpha = 0;
    this.isPointerDown = false;
    this.lastPaintedIdx = -1;
    this.bgColor = null;
  }

  detectBackgroundColor(target, size) {
    const counts = new Map();
    const bump = (hex, weight = 1) => counts.set(hex, (counts.get(hex) || 0) + weight);

    // Sample tepi luar (sangat sering berupa background foto/ilustrasi)
    for (let i = 0; i < size; i++) {
      bump(target[i], 3); // atas
      bump(target[(size - 1) * size + i], 3); // bawah
      bump(target[i * size], 3); // kiri
      bump(target[i * size + (size - 1)], 3); // kanan
    }

    // Bandingkan dengan warna paling dominan di seluruh grid
    const totalCounts = new Map();
    for (const hex of target) {
      totalCounts.set(hex, (totalCounts.get(hex) || 0) + 1);
    }

    let bestHex = null;
    let bestScore = -1;
    for (const [hex, edgeWeight] of counts.entries()) {
      const total = totalCounts.get(hex) || 0;
      const ratio = total / (size * size);
      if (ratio >= 0.16) {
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
    this.sourceImg = img;
    this.ghostAlpha = 0;
    this.isPointerDown = false;
    this.lastPaintedIdx = -1;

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

    // Auto-fill background supaya pemain fokus merakit objeknya saja
    this.bgColor = this.detectBackgroundColor(target, gridSize);
    if (this.bgColor) {
      for (let i = 0; i < target.length; i++) {
        if (target[i] === this.bgColor) this.placedGrid[i] = true;
      }
    }

    this.palette = [...paletteSet].filter((hex) => hex !== this.bgColor);
    if (this.palette.length === 0) this.palette = [...paletteSet];

    this.completed = false;
    this.gameOver = false;
    this.wrongFlash = null;
    this.score = 0;
    this.combo = 0;
    this.lives = 5;
    this.rollQueue();
    this.draw();
  }

  toggleGhost() {
    this.ghostAlpha = this.ghostAlpha > 0 ? 0 : 0.24;
    this.draw();
  }

  countRemaining(hex) {
    let count = 0;
    for (let i = 0; i < this.targetGrid.length; i++) {
      if (!this.placedGrid[i] && this.targetGrid[i] === hex) count++;
    }
    return count;
  }

  rollQueue() {
    const remaining = [...new Set(this.targetGrid.filter((hex, i) => !this.placedGrid[i]))];
    const pool = remaining.length ? remaining : this.palette;
    this.activeQueue = [];

    const count = Math.min(4, pool.length);
    let guard = 0;
    while (this.activeQueue.length < count && guard < 60) {
      const pick = pool[Math.floor(Math.random() * pool.length)];
      if (!this.activeQueue.includes(pick)) this.activeQueue.push(pick);
      guard++;
    }
    this.selectedColor = this.activeQueue[0] || null;
    this.onUpdate?.({ type: "queue" });
  }

  selectColor(hex) {
    this.selectedColor = hex;
    this.draw();
    this.onUpdate?.({ type: "queue" });
  }

  getCellCoords(clientX, clientY) {
    const rect = this.canvas.getBoundingClientRect();
    const x = Math.floor(((clientX - rect.left) * (this.canvas.width / rect.width)) / (this.canvas.width / this.gridSize));
    const y = Math.floor(((clientY - rect.top) * (this.canvas.height / rect.height)) / (this.canvas.height / this.gridSize));
    if (x < 0 || y < 0 || x >= this.gridSize || y >= this.gridSize) return null;
    return { x, y, idx: y * this.gridSize + x };
  }

  handleTap(clientX, clientY, isDrag = false) {
    if (!this.selectedColor || this.completed || this.gameOver) return;
    const cell = this.getCellCoords(clientX, clientY);
    if (!cell) return;

    const { x, y, idx } = cell;
    if (isDrag && idx === this.lastPaintedIdx) return;
    this.lastPaintedIdx = idx;

    if (this.placedGrid[idx]) return;

    if (this.targetGrid[idx] === this.selectedColor) {
      this.placedGrid[idx] = true;
      this.combo += 1;
      this.score += 10 * this.combo;

      if (this.countRemaining(this.selectedColor) === 0) this.rollQueue();
      else this.onUpdate?.({ type: "queue" });
      this.draw();
    } else if (!isDrag) {
      this.combo = 0;
      this.lives -= 1;
      this.wrongFlash = { x, y, until: performance.now() + 260 };
      if (this.lives <= 0) this.gameOver = true;
      this.draw();
      setTimeout(() => {
        if (this.wrongFlash && performance.now() >= this.wrongFlash.until) {
          this.wrongFlash = null;
          this.draw();
        }
      }, 280);
    }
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
        const isHint = this.targetGrid[i] === this.selectedColor;
        const bg = this.ghostAlpha > 0
          ? (isHint ? "rgba(78,168,222,0.16)" : "rgba(18,20,23,0.45)")
          : (isHint ? "#232a35" : "#161a20");
        const border = isHint ? "#6b7280" : "rgba(45,53,64,0.6)";
        this.drawRoundedPiece(x + pad, y + pad, cell - pad * 2, rad, bg, border);

        if (isHint && size <= 24) {
          this.ctx.fillStyle = this.selectedColor;
          this.ctx.globalAlpha = 0.55;
          this.ctx.beginPath();
          this.ctx.arc(x + cell / 2, y + cell / 2, Math.max(2, cell * 0.14), 0, Math.PI * 2);
          this.ctx.fill();
          this.ctx.globalAlpha = 1;
        }
      }
    }

    if (this.wrongFlash && performance.now() < this.wrongFlash.until) {
      this.ctx.strokeStyle = "#ef4444";
      this.ctx.lineWidth = 2.5;
      this.ctx.strokeRect(this.wrongFlash.x * cell + 1.5, this.wrongFlash.y * cell + 1.5, cell - 3, cell - 3);
      this.ctx.lineWidth = 1;
    }

    const pct = Math.round((done / (size * size)) * 100);
    if (done === size * size) {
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
      gameOver: this.gameOver,
      score: this.score,
      combo: this.combo,
      lives: this.lives
    });
  }
}
