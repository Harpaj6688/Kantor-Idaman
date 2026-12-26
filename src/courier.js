export function getBufferCapacityByTier(tier = "Easy") {
  const t = String(tier).toLowerCase();
  if (t.includes("hard")) return 5;
  if (t.includes("med")) return 4;
  return 3;
}

// Flood-fill ruang terbuka dari tepi luar (hanya melewati sel yang BELUM terisi)
export function getOutsideOpenSet(gridSize, placedGrid) {
  const total = gridSize * gridSize;
  const open = new Uint8Array(total);
  const queue = [];

  const pushIfEmpty = (idx) => {
    if (!open[idx] && !placedGrid[idx]) {
      open[idx] = 1;
      queue.push(idx);
    }
  };

  for (let i = 0; i < gridSize; i++) {
    pushIfEmpty(i);
    pushIfEmpty((gridSize - 1) * gridSize + i);
    pushIfEmpty(i * gridSize);
    pushIfEmpty(i * gridSize + (gridSize - 1));
  }

  while (queue.length) {
    const cur = queue.shift();
    const x = cur % gridSize;
    const y = Math.floor(cur / gridSize);
    if (x > 0) pushIfEmpty(cur - 1);
    if (x < gridSize - 1) pushIfEmpty(cur + 1);
    if (y > 0) pushIfEmpty(cur - gridSize);
    if (y < gridSize - 1) pushIfEmpty(cur + gridSize);
  }

  return open;
}

// Sel dianggap bisa diisi kurir jika belum terisi DAN bersentuhan (4-arah) dengan ruang luar terbuka
export function isCellExposedFromOutside(gridSize, placedGrid, targetIdx, openSet = null) {
  if (placedGrid[targetIdx]) return false;
  const open = openSet || getOutsideOpenSet(gridSize, placedGrid);
  const x = targetIdx % gridSize;
  const y = Math.floor(targetIdx / gridSize);

  if (x === 0 || x === gridSize - 1 || y === 0 || y === gridSize - 1) return true;
  if (open[targetIdx - 1]) return true;
  if (open[targetIdx + 1]) return true;
  if (open[targetIdx - gridSize]) return true;
  if (open[targetIdx + gridSize]) return true;
  return false;
}

// Urutkan sel terluar (paling dekat ke tepi/ruang luar) untuk warna tertentu
export function findExposedCellsForColor(gridSize, targetGrid, placedGrid, hex) {
  const open = getOutsideOpenSet(gridSize, placedGrid);
  const center = (gridSize - 1) / 2;
  const candidates = [];

  for (let i = 0; i < targetGrid.length; i++) {
    if (placedGrid[i] || targetGrid[i] !== hex) continue;
    if (!isCellExposedFromOutside(gridSize, placedGrid, i, open)) continue;

    const x = i % gridSize;
    const y = Math.floor(i / gridSize);
    const edgeDist = Math.min(x, y, gridSize - 1 - x, gridSize - 1 - y);
    const radialDist = Math.hypot(x - center, y - center);
    candidates.push({ idx: i, edgeDist, radialDist });
  }

  // Prioritas: paling pinggir dulu, lalu paling luar dari pusat
  candidates.sort((a, b) => (a.edgeDist - b.edgeDist) || (b.radialDist - a.radialDist));
  return candidates.map((c) => c.idx);
}

// Path di area terbuka luar menuju sel target (untuk animasi kurir berjalan di luar)
export function findOutsidePathToCell(gridSize, placedGrid, targetIdx) {
  if (placedGrid[targetIdx]) return null;
  const total = gridSize * gridSize;
  const parent = new Int32Array(total).fill(-1);
  const visited = new Uint8Array(total);
  const queue = [];

  const pushOpen = (idx) => {
    if (!visited[idx] && !placedGrid[idx]) {
      visited[idx] = 1;
      queue.push(idx);
    }
  };

  for (let i = 0; i < gridSize; i++) {
    pushOpen(i);
    pushOpen((gridSize - 1) * gridSize + i);
    pushOpen(i * gridSize);
    pushOpen(i * gridSize + (gridSize - 1));
  }

  let found = false;
  while (queue.length) {
    const cur = queue.shift();
    if (cur === targetIdx) {
      found = true;
      break;
    }
    const x = cur % gridSize;
    const y = Math.floor(cur / gridSize);
    if (x > 0) pushOpen(cur - 1);
    if (x < gridSize - 1) pushOpen(cur + 1);
    if (y > 0) pushOpen(cur - gridSize);
    if (y < gridSize - 1) pushOpen(cur + gridSize);
  }

  if (!found) return null;
  const path = [];
  let cur = targetIdx;
  while (cur !== -1) {
    path.push(cur);
    cur = parent[cur];
  }
  path.reverse();
  return path;
}

export function isBufferDeadlocked(gridSize, targetGrid, placedGrid, slots, capacity) {
  if (!Array.isArray(slots) || slots.length < capacity) return false;
  return slots.every(
    (hex) => findExposedCellsForColor(gridSize, targetGrid, placedGrid, hex).length === 0
  );
}

export function drawCourierSprite(ctx, x, y, hex, cellSize, stepPhase = 0) {
  if (!ctx) return;
  const scale = Math.max(0.55, Math.min(1.25, cellSize / 20));
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(scale, scale);

  ctx.strokeStyle = "#0f172a";
  ctx.lineWidth = 2.2;
  ctx.beginPath();
  ctx.moveTo(-2, 3);
  ctx.lineTo(-4 + stepPhase * 2.5, 9);
  ctx.moveTo(2, 3);
  ctx.lineTo(4 - stepPhase * 2.5, 9);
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


  // Susun rencana pengiriman maksimal `quota` (misal 10) kotak yang valid & terbuka dari luar
export function planColorDeliveryBatch(gridSize, targetGrid, placedGrid, hex, quota = 10) {
  const simPlaced = placedGrid.slice();
  const targets = [];

  for (let step = 0; step < quota; step++) {
    const exposed = findExposedCellsForColor(gridSize, targetGrid, simPlaced, hex);
    if (!exposed.length) break;

    const targetIdx = exposed[0];
    const path = findOutsidePathToCell(gridSize, simPlaced, targetIdx);
    if (!path || path.length === 0) break;

    targets.push({ targetIdx, path });
    simPlaced[targetIdx] = true; // simulasi agar langkah berikutnya tidak menumpuk sel yang sama
  }

  return targets;
}
}
