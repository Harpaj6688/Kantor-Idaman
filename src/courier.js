export function getBufferCapacityByTier(tier = "Easy") {
  const t = String(tier).toLowerCase();
  if (t.includes("hard")) return 5;
  if (t.includes("med")) return 4;
  return 3;
}

// Cek apakah sel target punya jalur akses (BFS) dari tepi luar atau sel yang sudah terisi
export function hasAccessPath(gridSize, placedGrid, targetIdx) {
  if (placedGrid[targetIdx]) return false;
  const visited = new Uint8Array(gridSize * gridSize);
  const queue = [];

  const isOpen = (idx) => placedGrid[idx] || idx === targetIdx;
  const pushIfOpen = (idx) => {
    if (!visited[idx] && isOpen(idx)) {
      visited[idx] = 1;
      queue.push(idx);
    }
  };

  for (let i = 0; i < gridSize; i++) {
    pushIfOpen(i);
    pushIfOpen((gridSize - 1) * gridSize + i);
    pushIfOpen(i * gridSize);
    pushIfOpen(i * gridSize + (gridSize - 1));
  }

  while (queue.length) {
    const cur = queue.shift();
    if (cur === targetIdx) return true;
    const x = cur % gridSize;
    const y = Math.floor(cur / gridSize);
    if (x > 0) pushIfOpen(cur - 1);
    if (x < gridSize - 1) pushIfOpen(cur + 1);
    if (y > 0) pushIfOpen(cur - gridSize);
    if (y < gridSize - 1) pushIfOpen(cur + gridSize);
  }
  return false;
}

export function findReachableCellsForColor(gridSize, targetGrid, placedGrid, hex) {
  const reachable = [];
  for (let i = 0; i < targetGrid.length; i++) {
    if (!placedGrid[i] && targetGrid[i] === hex && hasAccessPath(gridSize, placedGrid, i)) {
      reachable.push(i);
    }
  }
  return reachable;
}

export function isBufferDeadlocked(gridSize, targetGrid, placedGrid, slots, capacity) {
  if (slots.length < capacity) return false;
  return slots.every((hex) => findReachableCellsForColor(gridSize, targetGrid, placedGrid, hex).length === 0);
}

// Animasi kurir berjalan dari (fromX, fromY) ke (toX, toY)
export function animateCourierWalk(ctx, state, cellSize, onArrive) {
  const duration = state.durationMs ?? 240;
  const start = performance.now();

  function frame(now) {
    const t = Math.min(1, (now - start) / duration);
    const ease = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
    const x = state.fromX + (state.toX - state.fromX) * ease;
    const y = state.fromY + (state.toY - state.fromY) * ease;
    const stepPhase = Math.sin(t * Math.PI * 6);

    drawCourierSprite(ctx, x, y, state.hex, cellSize, stepPhase);

    if (t < 1) {
      state.rafId = requestAnimationFrame(frame);
    } else {
      state.rafId = null;
      onArrive?.();
    }
  }

  state.rafId = requestAnimationFrame(frame);
}

export function drawCourierSprite(ctx, x, y, hex, cellSize, stepPhase = 0) {
  const scale = Math.max(0.6, Math.min(1.3, cellSize / 22));
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(scale, scale);

  ctx.strokeStyle = "#111827";
  ctx.lineWidth = 2.2;
  ctx.beginPath();
  ctx.moveTo(-2, 3); ctx.lineTo(-4 + stepPhase * 2.5, 9);
  ctx.moveTo(2, 3);  ctx.lineTo(4 - stepPhase * 2.5, 9);
  ctx.stroke();

  ctx.fillStyle = "#f8fafc";
  ctx.fillRect(-5, -4, 10, 8);
  ctx.fillStyle = hex || "#4ea8de";
  ctx.fillRect(-3.5, -2.5, 7, 5);

  ctx.fillStyle = "#fde68a";
  ctx.beginPath();
  ctx.arc(0, -8, 4.2, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = "#0f172a";
  ctx.fillRect(-4, -12, 8, 2.5);
  ctx.restore();
}