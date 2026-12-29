// Formato del foglio principale dell'Excel delle assegnazioni. Export e import passano
// entrambi da qui, così le intestazioni non possono divergere.
//   Standard: PLAYER | TOT. CONS. | target...
//   Tier:     PLAYER | TIER | TOT. CONS. | target...   ([TOP] nell'intestazione dei boss top)

const H_PLAYER = 'PLAYER';
const H_TIER   = 'TIER';
const H_TOTAL  = 'TOT. CONS.';
const VALID_VALUES = new Set(['consigliato', 'affrontabile', 'sconsigliato']);

// I tier valgono solo per gli ultimi N livelli (stesso valore nel BE).
const TIER_LEVELS_COUNT = 5;

/** levels: livelli ordinati per id. */
export function getTierLevelIds(levels) {
  return new Set(levels.slice(-TIER_LEVELS_COUNT).map(l => l.id));
}

function targetHeader(t, top) {
  return `[${t.boss.levelDesc}][${t.isBoss ? 'B' : 'S'}]${top ? '[TOP]' : ''} ${t.label}`;
}

/** Colonne iniziali, 1-based: totalCol = TOT. CONS., firstTargetCol = primo target. */
export function sheetLayout(tierMode) {
  return tierMode
    ? { tierCol: 2, totalCol: 3, firstTargetCol: 4 }
    : { tierCol: null, totalCol: 2, firstTargetCol: 3 };
}

export function buildHeaders(targets, tierMode) {
  return [
    H_PLAYER,
    ...(tierMode ? [H_TIER] : []),
    H_TOTAL,
    ...targets.map(t => targetHeader(t, tierMode && t.isBoss && t.boss.topTier)),
  ];
}

function parseHeaders(ws, targets, tierLevelIds) {
  const headerRow = ws.getRow(1);
  const h = c => headerRow.getCell(c).value;

  const tierFile = h(1) === H_PLAYER && h(2) === H_TIER && h(3) === H_TOTAL;
  if (!tierFile && !(h(1) === H_PLAYER && h(2) === H_TOTAL)) {
    throw new Error('Formato non valido: intestazioni colonne non corrispondenti.');
  }

  const byHeader = {};
  for (const t of targets) {
    byHeader[targetHeader(t, false)] = { target: t, top: false };
    if (tierFile) byHeader[targetHeader(t, true)] = { target: t, top: true };
  }

  const columns = [];
  const topKeys = new Set();
  for (let c = sheetLayout(tierFile).firstTargetCol; c <= ws.columnCount; c++) {
    const header = h(c);
    if (!header) break;
    const match = Object.hasOwn(byHeader, header) ? byHeader[header] : null;
    if (!match) throw new Error(`Formato non valido: colonna sconosciuta "${header}".`);
    if (match.top) {
      if (!match.target.isBoss || !tierLevelIds.has(match.target.boss.levelId)) {
        throw new Error(`Formato non valido: [TOP] non ammesso nella colonna "${header}".`);
      }
      topKeys.add(match.target.key);
    }
    columns.push({ col: c, key: match.target.key });
  }
  if (columns.length !== targets.length) {
    throw new Error('Formato non valido: numero di colonne target non corrispondente.');
  }
  return { tierFile, columns, topKeys };
}

/**
 * Legge e valida l'intero foglio senza toccare lo stato: lancia un errore se qualcosa non va.
 * Restituisce { tierFile, topKeys, tiers: { userId: 'TOP'|'MID' }, assignments, importedCount }.
 * Le celle vuote lasciano invariato il valore già presente.
 */
export function parseAssignmentSheet(ws, { targets, tierLevelIds, nameToUserId, assignments }) {
  const { tierFile, columns, topKeys } = parseHeaders(ws, targets, tierLevelIds);
  const { tierCol } = sheetLayout(tierFile);
  const newAssignments = { ...assignments };
  const tiers = {};
  let importedCount = 0;

  ws.eachRow((row, rowNum) => {
    if (rowNum === 1) return;
    const playerName = row.getCell(1).value;
    if (!playerName || playerName === 'TOTALE') return;

    const userId = nameToUserId[playerName];
    if (!userId) return;

    if (tierFile) {
      const raw = row.getCell(tierCol).value;
      const tier = typeof raw === 'string' ? raw.trim().toUpperCase() : raw;
      if (tier === 'TOP' || tier === 'MID') {
        tiers[userId] = tier;
      } else if (tier !== null && tier !== undefined && tier !== '') {
        throw new Error(`Valore ${H_TIER} non valido "${raw}" per il giocatore "${playerName}".`);
      }
    }

    const playerAssign = { ...(newAssignments[userId] || {}) };
    for (const { col, key } of columns) {
      const raw = row.getCell(col).value;
      const normalized = typeof raw === 'string' ? raw.toLowerCase() : null;
      if (normalized && VALID_VALUES.has(normalized)) {
        playerAssign[key] = normalized;
      } else if (raw !== null && raw !== undefined) {
        throw new Error(`Valore non valido "${raw}" per il giocatore "${playerName}".`);
      }
    }
    newAssignments[userId] = playerAssign;
    importedCount++;
  });

  return { tierFile, topKeys, tiers, assignments: newAssignments, importedCount };
}
