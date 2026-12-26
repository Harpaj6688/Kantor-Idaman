export function getBufferCapacityByTier(tier = "Easy") {
  const t = String(tier).toLowerCase();
  if (t.includes("hard")) return 5;
  if (t.includes("med")) return 4;
  return 3;
}

// Cek jalur BFS 4-arah dari tepi grid lewat sel yang SUDAH terisi saja (bukan sel kosong lain)
export function getBufferCapacityByTier(tier = "Easy") {
  const t = String(tier).toLowerCase();
  if (t.includes("hard")) return 5;
  if (t.includes("med")) return 4;
  return 3;
}

// BFS lewat sel KOSONG (!placedGrid) dari tepi luar menuju targetIdx
export function findPathToCell(gridSize, placedGrid, targetIdx) {
  if (placedGrid[targetIdx]) return null;
  const total = gridSize * gridSize;
  const parent = new Int32Array(total).fill(-1);
  const visited = new Uint8Array(total);
  const queue = [];

  const pushEdgeEmpty = (idx) => {
    if (!visited[idx] && !placedGrid[idx]) {
      visited[idx] = 1;
      queue.push(idx);
    }
  };

  for (let i = 0; i < gridSize; i++) {
    pushEdgeEmpty(i);                      // atas
    pushEdgeEmpty((gridSize - 1) * gridSize + i); // bawah
    pushEdgeEmpty(i * gridSize);           // kiri
    pushEdgeEmpty(i * gridSize + (gridSize - 1)); // kanan
  }

  let reached = false;
  while (queue.length) {
    const cur = queue.shift();
    if (cur === targetIdx) {
      reached = true;
      break;
    }

    const x = cur % gridSize;
    const y = Math.floor(cur / gridSize);
    const neighbors = [];
    if (x > 0) neighbors.push(cur - 1);
    if (x < gridSize - 1) neighbors.push(cur + 1);
    if (y > 0) neighbors.push(cur - gridSize);
    if (y < gridSize - 1) neighbors.push(cur + gridSize);

    for (const n of neighbors) {
      if (!visited[n] && !placedGrid[n]) {
        visited[n] = 1;
        parent[n] = cur;
        queue.push(n);
      }
    }
  }

  if (!reached) return null;

  const path = [];
  let cur = targetIdx;
  while (cur !== -1) {
    path.push(cur);
    cur = parent[cur];
  }
  path.reverse();
  return path;
}

export function hasAccessPath(gridSize, placedGrid, targetIdx) {
  return findPathToCell(gridSize, placedGrid, targetIdx) !== null;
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

export function drawCourierSprite(ctx, x, y, hex, cellSize, stepPhase = 0) {
  const scale = Math.max(0.55, Math.min(1.25, cellSize / 20));
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(scale, scale);

  ctx.strokeStyle = "#0f172a";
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

export function findReachableCellsForColor(gridSize, targetGrid, placedGrid, hex) {
  const reachable = [];
  for (let i = 0; i < targetGrid.length; i++) {
    if (!placedGrid[i] && targetGrid[i] === hex && hasAccessPath(gridSize, placedGrid, i)) {
      reachable.push(i);
    }
  }
  return reachable;
}

// Game over jika semua slot buffer terisi DAN tidak ada satu pun warna di slot yang punya jalur masuk
export function isBufferDeadlocked(gridSize, targetGrid, placedGrid, slots, capacity) {
  if (slots.length < capacity) return false;
  return slots.every((hex) => findReachableCellsForColor(gridSize, targetGrid, placedGrid, hex).length === 0);
}

export function drawCourierSprite(ctx, x, y, hex, cellSize, stepPhase = 0) {
  const scale = Math.max(0.55, Math.min(1.25, cellSize / 20));
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(scale, scale);

  ctx.strokeStyle = "#0f172a";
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
