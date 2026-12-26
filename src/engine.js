function quantizeHex(r, g, b) {
  const q = (v) => Math.min(255, Math.round(v / 64) * 64);
  const hex = (n) => n.toString(16).padStart(2, "0");
  return `#${hex(q(r))}${hex(q(g))}${hex(q(b))}`;
}

export class MosaicEngine {
  constructor(canvas, onUpdate) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.onUpdate = onUpdate;
    this.gridSize = 8;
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
  }

  loadFromImage(img, gridSize) {
    const tmp = document.createElement("canvas");
    tmp.width = gridSize;
    tmp.height = gridSize;
    const tctx = tmp.getContext("2d");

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
    this.palette = [...paletteSet];
    this.completed = false;
    this.gameOver = false;
    this.wrongFlash = null;
    this.score = 0;
    this.combo = 0;
    this.lives = 5;
    this.rollQueue();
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

    const count = Math.min(3, pool.length);
    let guard = 0;
    while (this.activeQueue.length < count && guard < 40) {
      const pick = pool[Math.floor(Math.random() * pool.length)];
      if (!this.activeQueue.includes(pick)) this.activeQueue.push(pick);
      guard++;
    }
    this.selectedColor = this.activeQueue[0] || null;
    this.onUpdate?.({ type: "queue" });
  }

  selectColor(hex) {
    this.selectedColor = hex;
    this.draw(); // langsung refresh highlight clue di grid
    this.onUpdate?.({ type: "queue" });
  }

  handleTap(clientX, clientY) {
    if (!this.selectedColor || this.completed || this.gameOver) return;
    const rect = this.canvas.getBoundingClientRect();
    const x = Math.floor(((clientX - rect.left) * (this.canvas.width / rect.width)) / (this.canvas.width / this.gridSize));
    const y = Math.floor(((clientY - rect.top) * (this.canvas.height / rect.height)) / (this.canvas.height / this.gridSize));
    if (x < 0 || y < 0 || x >= this.gridSize || y >= this.gridSize) return;

    const idx = y * this.gridSize + x;
    if (this.placedGrid[idx]) return;

    if (this.targetGrid[idx] === this.selectedColor) {
      this.placedGrid[idx] = true;
      this.combo += 1;
      this.score += 10 * this.combo;

      const stillNeeds = this.countRemaining(this.selectedColor) > 0;
      if (!stillNeeds) this.rollQueue();
      else this.onUpdate?.({ type: "queue" }); // update angka sisa
      this.draw();
    } else {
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

  draw() {
    const size = this.gridSize;
    const cell = this.canvas.width / size;
    this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);

    let done = 0;
    for (let i = 0; i < size * size; i++) {
      const x = (i % size) * cell;
      const y = Math.floor(i / size) * cell;
      if (this.placedGrid[i]) {
        done++;
        this.ctx.fillStyle = this.targetGrid[i];
        this.ctx.fillRect(x + 1, y + 1, cell - 2, cell - 2);
      } else {
        const isHint = this.targetGrid[i] === this.selectedColor;
        this.ctx.fillStyle = isHint ? "#232a35" : "#161a20";
        this.ctx.fillRect(x + 1, y + 1, cell - 2, cell - 2);
        this.ctx.strokeStyle = isHint ? "#6b7280" : "#2d3540";
        this.ctx.strokeRect(x + 1, y + 1, cell - 2, cell - 2);

        // Titik clue kecil di tengah slot yang cocok dengan warna aktif
        if (isHint) {
          this.ctx.fillStyle = this.selectedColor;
          this.ctx.globalAlpha = 0.55;
          this.ctx.beginPath();
          this.ctx.arc(x + cell / 2, y + cell / 2, Math.max(3, cell * 0.14), 0, Math.PI * 2);
          this.ctx.fill();
          this.ctx.globalAlpha = 1;
        }
      }
    }

    if (this.wrongFlash && performance.now() < this.wrongFlash.until) {
      this.ctx.strokeStyle = "#ef4444";
      this.ctx.lineWidth = 3;
      this.ctx.strokeRect(
        this.wrongFlash.x * cell + 2,
        this.wrongFlash.y * cell + 2,
        cell - 4,
        cell - 4
      );
      this.ctx.lineWidth = 1;
    }

    const pct = Math.round((done / (size * size)) * 100);
    if (done === size * size) this.completed = true;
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
