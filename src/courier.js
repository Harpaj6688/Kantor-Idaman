export function getBufferCapacityByTier(tier = "Easy") {
  const t = String(tier).toLowerCase();
  if (t.includes("hard")) return 5;
  if (t.includes("med")) return 4;
  return 3;
}

// Flood-fill ruang terbuka yang bisa dilewati kurir: area luar + sel yang sudah terisi
export function getWalkableOpenSet(gridSize, placedGrid, objectMask = null) {
  const total = gridSize * gridSize;
  const open = new Uint8Array(total);
  const queue = [];

  const isPassable = (idx) => {
    if (objectMask && !objectMask[idx]) return true;
    return Boolean(placedGrid[idx]);
  };

  const pushPassable = (idx) => {
    if (!open[idx] && isPassable(idx)) {
      open[idx] = 1;
      queue.push(idx);
    }
  };

  for (let i = 0; i < gridSize; i++) {
    pushPassable(i);
    pushPassable((gridSize - 1) * gridSize + i);
    pushPassable(i * gridSize);
    pushPassable(i * gridSize + (gridSize - 1));
  }

  while (queue.length) {
    const cur = queue.shift();
    const x = cur % gridSize;
    const y = Math.floor(cur / gridSize);
    if (x > 0) pushPassable(cur - 1);
    if (x < gridSize - 1) pushPassable(cur + 1);
    if (y > 0) pushPassable(cur - gridSize);
    if (y < gridSize - 1) pushPassable(cur + gridSize);
  }

  return open;
}

// Sel dianggap terbuka (exposed) jika bersentuhan 4-arah dengan ruang terbuka yang sudah dilalui BFS
export function isCellExposedFromOpenSet(gridSize, targetIdx, openSet) {
  const x = targetIdx % gridSize;
  const y = Math.floor(targetIdx / gridSize);
  if (x === 0 || x === gridSize - 1 || y === 0 || y === gridSize - 1) return true;
  if (x > 0 && openSet[targetIdx - 1]) return true;
  if (x < gridSize - 1 && openSet[targetIdx + 1]) return true;
  if (y > 0 && openSet[targetIdx - gridSize]) return true;
  if (y < gridSize - 1 && openSet[targetIdx + gridSize]) return true;
  return false;
}

// BFS ketat: hanya melewati area luar (!objectMask) atau sel yang sudah terisi (placedGrid)
export function findPathToCell(gridSize, placedGrid, targetIdx, objectMask = null, opts = {}) {
  const total = gridSize * gridSize;
  if (targetIdx < 0 || targetIdx >= total) return null;
  if (placedGrid[targetIdx]) return null;

  const allowPocketFallback = Boolean(opts.allowPocketFallback);
  const openSet = getWalkableOpenSet(gridSize, placedGrid, objectMask);

  // Jika tidak diizinkan fallback kantong, sel target wajib bersentuhan dengan area terbuka
  if (!allowPocketFallback && !isCellExposedFromOpenSet(gridSize, targetIdx, openSet)) {
    return null;
  }

  const parent = new Int32Array(total).fill(-1);
  const visited = new Uint8Array(total);
  const queue = [];

  const isPassable = (idx) => {
    if (idx === targetIdx) return true;
    if (objectMask && !objectMask[idx]) return true;
    return Boolean(placedGrid[idx]);
  };

  const pushNode = (idx, from = -1) => {
    if (!visited[idx] && isPassable(idx)) {
      visited[idx] = 1;
      parent[idx] = from;
      queue.push(idx);
    }
  };

  for (let i = 0; i < gridSize; i++) {
    pushNode(i);
    pushNode((gridSize - 1) * gridSize + i);
    pushNode(i * gridSize);
    pushNode(i * gridSize + (gridSize - 1));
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
    if (x > 0) pushNode(cur - 1, cur);
    if (x < gridSize - 1) pushNode(cur + 1, cur);
    if (y > 0) pushNode(cur - gridSize, cur);
    if (y < gridSize - 1) pushNode(cur + gridSize, cur);
  }

  if (!reached) {
    if (!allowPocketFallback) return null;
    // Fallback kantong terakhir: jalur lurus dari tepi terdekat agar tidak softlock
    const tx = targetIdx % gridSize;
    const ty = Math.floor(targetIdx / gridSize);
    const edges = [
      { idx: ty * gridSize, d: tx },
      { idx: ty * gridSize + (gridSize - 1), d: gridSize - 1 - tx },
      { idx: tx, d: ty },
      { idx: (gridSize - 1) * gridSize + tx, d: gridSize - 1 - ty }
    ];
    edges.sort((a, b) => a.d - b.d);
    return edges[0].idx === targetIdx ? [targetIdx] : [edges[0].idx, targetIdx];
  }

  const path = [];
  let cur = targetIdx;
  while (cur !== -1) {
    path.push(cur);
    cur = parent[cur];
  }
  path.reverse();
  return path;
}

export function isBufferDeadlocked(
  gridSize,
  targetGrid,
  placedGrid,
  slots,
  capacity,
  objectMask = null
) {
  if (!Array.isArray(slots) || slots.length < capacity) return false;
  return !slots.some((hex) => {
    for (let i = 0; i < targetGrid.length; i++) {
      if (objectMask && !objectMask[i]) continue;
      if (!placedGrid[i] && targetGrid[i] === hex) {
        const p = findPathToCell(gridSize, placedGrid, i, objectMask, { allowPocketFallback: false });
        if (p && p.length > 0) return true;
      }
    }
    return false;
  });
}

export function drawCourierSprite(ctx, x, y, hex, cellSize, stepPhase = 0) {
  if (!ctx) return;
  const scale = Math.max(0.45, Math.min(1.15, cellSize / 18));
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
