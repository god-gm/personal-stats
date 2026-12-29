import React, { useEffect, useState, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  getLevels,
  getBosses,
  computeAssignmentStats,
  listSavedAssignments,
  saveAssignment,
  loadAssignment,
  loadHiddenSides,
  checkAssignmentExists,
  getEnabledPlayers,
} from '../api/client';
import {
  buildHeaders,
  getTierLevelIds,
  parseAssignmentSheet,
  sheetLayout,
} from '../utils/assignmentExcel';
import ScifiSpinner from '../components/ScifiSpinner';
import './AssignmentsPage.css';

// ── Helpers ──────────────────────────────────────────────────────────────────

function fmt(n) {
  if (!n && n !== 0) return '—';
  if (n >= 1_000_000) return (n / 1_000_000).toFixed(2) + 'M';
  if (n >= 1_000) return (n / 1_000).toFixed(1) + 'K';
  return String(n);
}

const ASSIGNMENT_TYPES = ['consigliato', 'affrontabile', 'sconsigliato'];
const ASSIGNMENT_LABELS = {
  consigliato:  '✓ Consigliato',
  affrontabile: '~ Affrontabile',
  sconsigliato: '✗ Sconsigliato',
};

/** Flag top tier per livello (levelId → true) ricavati dai boss di un risultato. */
function topTiersOf(stats) {
  return Object.fromEntries((stats?.bosses || []).filter(b => b.topTier).map(b => [b.levelId, true]));
}

// ── Main page ────────────────────────────────────────────────────────────────

export default function AssignmentsPage() {
  const navigate = useNavigate();

  // Anag data
  const [levels, setLevels] = useState([]);
  const [bosses, setBosses] = useState([]);

  // Configuration state: levelId → bossId
  const [config, setConfig] = useState({});

  // Modalità di calcolo; topTiers (levelId → bool) e rankingReference valgono solo in modalità TIER
  const [mode, setMode] = useState('STANDARD');
  const [topTiers, setTopTiers] = useState({});
  const [rankingReference, setRankingReference] = useState('PREVIOUS');

  // Stats result
  const [stats, setStats] = useState(null);
  const [computing, setComputing] = useState(false);
  const [computeError, setComputeError] = useState('');

  // Assignments editable state
  // key: playerId, value: { targetKey → 'consigliato'|'affrontabile'|'sconsigliato' }
  const [assignments, setAssignments] = useState({});

  // Hidden sides: Set of mini target keys that should be hidden in the dashboard
  const [hiddenSides, setHiddenSides] = useState(new Set());

  // Detail popup (boss/mini view)
  const [detailTarget, setDetailTarget] = useState(null);
  // Player detail popup (player-centric view)
  const [playerDetailTarget, setPlayerDetailTarget] = useState(null);
  // Filtered popup (only players of one assignment type on a target, or only targets of one type for a player)
  const [filterDetail, setFilterDetail] = useState(null);

  // Save / Load
  const [savedList, setSavedList] = useState([]);
  const [saveName, setSaveName] = useState('');
  const [saveSeason, setSaveSeason] = useState(null);
  const [saving, setSaving] = useState(false);
  const [loading, setLoading] = useState(false);
  const [loadName, setLoadName] = useState('');
  const [loadSeason, setLoadSeason] = useState('');
  const [loadError, setLoadError] = useState('');
  const [exporting, setExporting] = useState(false);
  const [importing, setImporting] = useState(false);
  const importInputRef = useRef(null);

  // Toast notification
  const [toast, setToast] = useState(null); // { message, type: 'success'|'error' }
  const toastTimer = useRef(null);

  // In-page overwrite confirm dialog
  const [confirmDialog, setConfirmDialog] = useState(null); // { message, onConfirm }

  // Ref to skip the assignments-init effect when loading from saved data
  const skipAssignmentInitRef = useRef(false);

  // Extra players added manually (not in the compute response)
  const [extraPlayers, setExtraPlayers] = useState([]);

  // Add-player modal
  const [showAddPlayerModal, setShowAddPlayerModal] = useState(false);
  const [availablePlayers, setAvailablePlayers] = useState([]);
  const [loadingPlayers, setLoadingPlayers] = useState(false);

  // ── Load anag on mount ──────────────────────────────────────────────────
  useEffect(() => {
    Promise.all([getLevels(), getBosses()])
      .then(([lvlRes, bossRes]) => {
        if (lvlRes.status === 'OK') setLevels(lvlRes.data);
        if (bossRes.status === 'OK') setBosses(bossRes.data);
      })
      .catch(() => {});
    refreshSavedList();
  }, []);

  // Toast auto-dismiss
  useEffect(() => {
    if (!toast) return;
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 3200);
    return () => clearTimeout(toastTimer.current);
  }, [toast]);

  function showToast(message, type = 'success') {
    setToast({ message, type });
  }

  function showConfirm(message, onConfirm) {
    setConfirmDialog({ message, onConfirm });
  }

  // When stats arrive from a fresh compute, initialise assignments from the server suggestion.
  // Skip when loading from saved data (skipAssignmentInitRef guards this).
  useEffect(() => {
    if (!stats) return;
    if (skipAssignmentInitRef.current) {
      skipAssignmentInitRef.current = false;
      return;
    }
    const init = {};
    for (const pa of stats.playerAssignments) {
      init[pa.userId] = { ...pa.assignments };
    }
    setAssignments(init);
    setHiddenSides(new Set());
    setSaveSeason(stats.currentSeason);
  }, [stats]);

  // Derive available season options for save/load
  const seasonOptions = saveSeason
    ? [saveSeason - 1, saveSeason, saveSeason + 1]
    : [];

  // ── Config helpers ──────────────────────────────────────────────────────
  const tierMode = mode === 'TIER';
  const tierLevelIds = getTierLevelIds(levels);
  const allConfigured = levels.length > 0 && levels.every(l => config[l.id]);

  function handleBossSelect(levelId, bossId) {
    setConfig(prev => ({ ...prev, [levelId]: bossId ? Number(bossId) : undefined }));
    resetResult();
  }

  // Reset stats when config changes
  function resetResult() {
    setStats(null);
    setComputeError('');
  }

  function handleModeChange(nextMode) {
    if (nextMode === mode) return;
    setMode(nextMode);
    resetResult();
  }

  function handleTopTierToggle(levelId) {
    setTopTiers(prev => ({ ...prev, [levelId]: !prev[levelId] }));
    resetResult();
  }

  function handleRankingReferenceChange(value) {
    setRankingReference(value);
    resetResult();
  }

  // ── Compute ─────────────────────────────────────────────────────────────
  async function handleCompute() {
    setComputing(true);
    setComputeError('');
    try {
      const payload = levels.map(l => ({
        levelId: l.id,
        bossId: config[l.id],
        ...(tierMode ? { topTier: tierLevelIds.has(l.id) && !!topTiers[l.id] } : {}),
      }));
      const res = await computeAssignmentStats(payload, tierMode ? { mode, rankingReference } : undefined);
      if (res.status === 'OK' && tierMode && res.data?.mode !== 'TIER') {
        // BE non aggiornato: ignora la modalità e risponde con un calcolo Standard
        setStats(null);
        setComputeError('Modalità Tier non disponibile sul server.');
      } else if (res.status === 'OK') {
        setStats(res.data);
      } else {
        if (tierMode) setStats(null);
        setComputeError(res.message || 'Errore nel calcolo.');
      }
    } catch (e) {
      if (tierMode) setStats(null);
      setComputeError(e.message || 'Errore di rete.');
    } finally {
      setComputing(false);
    }
  }

  // ── Assignment editing ───────────────────────────────────────────────────
  function setPlayerAssignment(userId, targetKey, value) {
    setAssignments(prev => ({
      ...prev,
      [userId]: { ...prev[userId], [targetKey]: value },
    }));
  }

  function toggleHiddenSide(miniKey) {
    setHiddenSides(prev => {
      const next = new Set(prev);
      if (next.has(miniKey)) next.delete(miniKey);
      else next.add(miniKey);
      return next;
    });
  }

  // ── Counts per target ────────────────────────────────────────────────────
  function countByType(targetKey, type) {
    return Object.values(assignments).filter(a => a[targetKey] === type).length;
  }

  // ── Player summary ───────────────────────────────────────────────────────
  function playerSummary(userId) {
    const pa = assignments[userId] || {};
    const c = Object.values(pa).filter(v => v === 'consigliato').length;
    const a = Object.values(pa).filter(v => v === 'affrontabile').length;
    const s = Object.values(pa).filter(v => v === 'sconsigliato').length;
    return { c, a, s };
  }

  // ── All target keys (boss + minis) in order ──────────────────────────────
  function allTargetKeys() {
    if (!stats) return [];
    const keys = [];
    for (const b of stats.bosses) {
      const bossKey = `${b.levelId}_${b.apiType}`;
      keys.push({ key: bossKey, label: b.bossDesc, isBoss: true, boss: b });
      for (const m of b.minis) {
        keys.push({ key: `${bossKey}__${m.unitId}`, label: m.name, isBoss: false, mini: m, boss: b });
      }
    }
    return keys;
  }

  function migrateAssignments(oldAssignments, bosses) {
    const bossLevels = {};
    for (const boss of bosses) {
      if (!bossLevels[boss.apiType]) bossLevels[boss.apiType] = [];
      bossLevels[boss.apiType].push(boss.levelId);
    }
    const result = {};
    for (const [userId, userAssignments] of Object.entries(oldAssignments)) {
      const migrated = {};
      for (const [key, value] of Object.entries(userAssignments)) {
        if (/^\d+_/.test(key)) {
          migrated[key] = value;
        } else {
          const apiType = key.includes('__') ? key.split('__')[0] : key;
          const levelIds = bossLevels[apiType] || [];
          for (const levelId of levelIds) {
            migrated[`${levelId}_${key}`] = value;
          }
        }
      }
      result[userId] = migrated;
    }
    return result;
  }

  // ── Save ─────────────────────────────────────────────────────────────────
  async function doSave() {
    setSaving(true);
    try {
      const data = JSON.stringify({
        config,
        assignments,           // full per-player per-target state
        stats: stats || null,  // full stats object for immediate restore on load
        saveSeason,
        extraPlayers,          // players added manually after compute
      });
      await saveAssignment(saveName.trim(), saveSeason, data, [...hiddenSides]);
      showToast('Salvataggio effettuato con successo', 'success');
      await refreshSavedList();
    } catch (e) {
      showToast('Errore nel salvataggio: ' + (e.message || 'sconosciuto'), 'error');
    } finally {
      setSaving(false);
    }
  }

  async function handleSave() {
    if (!saveName.trim()) return;
    setSaving(true);
    try {
      const checkRes = await checkAssignmentExists(saveName.trim(), saveSeason);
      const exists   = checkRes.status === 'OK' && checkRes.data === true;
      if (exists) {
        setSaving(false);
        showConfirm(
          `Esiste già un salvataggio "${saveName}" per la season ${saveSeason}. Vuoi sovrascriverlo?`,
          () => doSave()
        );
        return;
      }
    } catch (_) { /* network error — proceed anyway */ }
    await doSave();
  }

  // ── Load ─────────────────────────────────────────────────────────────────
  async function handleLoad() {
    if (!loadName || !loadSeason) return;
    setLoadError('');
    setLoading(true);
    try {
      const res = await loadAssignment(loadName, Number(loadSeason));
      if (res.status !== 'OK') { setLoadError(res.message || 'Non trovato'); return; }
      const parsed = JSON.parse(res.data);
      if (parsed.config)      setConfig(parsed.config);
      if (parsed.assignments) {
        const bosses = parsed.stats?.bosses || [];
        setAssignments(bosses.length ? migrateAssignments(parsed.assignments, bosses) : parsed.assignments);
      }
      if (parsed.saveSeason)  setSaveSeason(parsed.saveSeason);
      else                    setSaveSeason(Number(loadSeason));
      setExtraPlayers(parsed.extraPlayers || []);
      // I salvataggi precedenti alla modalità Tier non hanno stats.mode
      setMode(parsed.stats?.mode === 'TIER' ? 'TIER' : 'STANDARD');
      setTopTiers(topTiersOf(parsed.stats));
      setRankingReference(parsed.stats?.rankingReference || 'PREVIOUS');
      if (parsed.stats) {
        // Restore saved stats without triggering the assignments-init effect
        skipAssignmentInitRef.current = true;
        setStats(parsed.stats);
      } else {
        setStats(null);
      }

      // Restore hidden sides from the dedicated table
      try {
        const hiddenRes = await loadHiddenSides(loadName);
        if (hiddenRes.status === 'OK') setHiddenSides(new Set(hiddenRes.data || []));
        else setHiddenSides(new Set());
      } catch (_) {
        setHiddenSides(new Set());
      }

      showToast('Caricamento completato', 'success');
    } catch (e) {
      setLoadError('Errore nel caricamento: ' + (e.message || 'sconosciuto'));
    } finally {
      setLoading(false);
    }
  }

  async function refreshSavedList() {
    try {
      const res = await listSavedAssignments();
      if (res.status === 'OK') setSavedList(res.data || []);
    } catch (_) {}
  }

  // ── Wolf Mode ───────────────────────────────────────────────────────────
  function handleWolfMode() {
    const targets = allTargetKeys();
    setAssignments(prev => {
      const next = { ...prev };
      for (const userId of Object.keys(next)) {
        const updated = { ...next[userId] };
        for (const { key, isBoss } of targets) {
          updated[key] = isBoss ? 'affrontabile' : 'sconsigliato';
        }
        next[userId] = updated;
      }
      return next;
    });
  }

  // ── Export ───────────────────────────────────────────────────────────────
  async function handleExport() {
    if (!stats) return;
    setExporting(true);
    try {
      const { default: ExcelJS } = await import('exceljs');
      const workbook = new ExcelJS.Workbook();
      const sheetName = `S${stats.currentSeason}`;
      const ws = workbook.addWorksheet(sheetName);

      const targets = allTargetKeys();

      const CELL_FILL = {
        consigliato:  { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE8F5E9' } },
        affrontabile: { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFF8E1' } },
        sconsigliato: { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFEBEE' } },
      };
      const CELL_FONT_COLOR = {
        consigliato:  { argb: 'FF2E7D32' },
        affrontabile: { argb: 'FFE65100' },
        sconsigliato: { argb: 'FFC62828' },
      };
      const LABEL_EXPORT = {
        consigliato:  'Consigliato',
        affrontabile: 'Affrontabile',
        sconsigliato: 'Sconsigliato',
      };
      const DARK_BG    = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF070D18' } };
      const HEADER_BG  = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0D1B2A' } };

      // ── Header row ──────────────────────────────────────────────────────
      const tierExport = stats.mode === 'TIER';
      const { tierCol, totalCol, firstTargetCol: targetStart } = sheetLayout(tierExport);
      const headerValues = buildHeaders(targets, tierExport);
      const hRow = ws.addRow(headerValues);
      hRow.height = 30;
      hRow.eachCell(cell => {
        cell.font = { bold: true, color: { argb: 'FF00C8FF' }, size: 10 };
        cell.fill = HEADER_BG;
        cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
      });
      hRow.getCell(1).alignment = { horizontal: 'left', vertical: 'middle' };

      // Converts 1-based column index to Excel letter(s): 1→A, 27→AA, etc.
      function colLetter(n) {
        let s = '';
        while (n > 0) {
          const rem = (n - 1) % 26;
          s = String.fromCharCode(65 + rem) + s;
          n = Math.floor((n - 1) / 26);
        }
        return s;
      }

      // ── Player rows ──────────────────────────────────────────────────────
      // Column layout: see sheetLayout (TOT.CONS. is a formula)
      const players = stats.playerAssignments;
      const firstDataRow = 2;                          // row 1 is header
      const lastDataRow  = firstDataRow + players.length - 1;
      const firstTargetCol = colLetter(targetStart);
      const lastTargetCol  = colLetter(targetStart + targets.length - 1);

      players.forEach((p, pIdx) => {
        const rowNum = firstDataRow + pIdx;
        const ua = assignments[p.userId] || {};
        const assignValues = targets.map(t => LABEL_EXPORT[ua[t.key] || 'sconsigliato']);
        // TOT.CONS. is left empty here — will be overwritten with formula below
        const row = ws.addRow([p.playerName, ...(tierExport ? [p.tier || null] : []), null, ...assignValues]);

        row.getCell(1).font = { bold: true, color: { argb: 'FFC8D8E8' }, size: 10 };
        row.getCell(1).fill = DARK_BG;

        if (tierExport) {
          const tierCell = row.getCell(tierCol);
          tierCell.font = { bold: true, color: { argb: p.tier === 'TOP' ? 'FFFFA040' : 'FFC8D8E8' }, size: 10 };
          tierCell.fill = DARK_BG;
          tierCell.alignment = { horizontal: 'center', vertical: 'middle' };
        }

        const totCell = row.getCell(totalCol);
        totCell.value = { formula: `COUNTIF(${firstTargetCol}${rowNum}:${lastTargetCol}${rowNum},"Consigliato")` };
        totCell.font = { bold: true, color: { argb: 'FF40C880' }, size: 10 };
        totCell.fill = DARK_BG;
        totCell.alignment = { horizontal: 'center', vertical: 'middle' };

        targets.forEach((t, idx) => {
          const val = ua[t.key] || 'sconsigliato';
          const cell = row.getCell(targetStart + idx);
          cell.fill = CELL_FILL[val];
          cell.font = { color: CELL_FONT_COLOR[val], size: 10 };
          cell.alignment = { horizontal: 'center', vertical: 'middle' };
        });
      });

      // ── Total row ────────────────────────────────────────────────────────
      // TOT.CONS. = SUM of its column; target columns = COUNTIF per target
      const tRow = ws.addRow(['TOTALE', ...headerValues.slice(1).map(() => null)]);

      // Grand total: sum of the TOT.CONS. column
      const bCol = colLetter(totalCol);
      tRow.getCell(totalCol).value = { formula: `SUM(${bCol}${firstDataRow}:${bCol}${lastDataRow})` };

      // Per-target count: COUNTIF down each target column
      targets.forEach((_, idx) => {
        const colIdx = targetStart + idx;
        const col = colLetter(colIdx);
        tRow.getCell(colIdx).value = {
          formula: `COUNTIF(${col}${firstDataRow}:${col}${lastDataRow},"Consigliato")`,
        };
      });

      tRow.eachCell((cell, col) => {
        cell.font = { bold: true, color: { argb: 'FFFFA040' }, size: 10 };
        cell.fill = HEADER_BG;
        if (col > 1) cell.alignment = { horizontal: 'center', vertical: 'middle' };
      });

      // ── Column widths ─────────────────────────────────────────────────────
      ws.getColumn(1).width = 22;
      if (tierExport) ws.getColumn(tierCol).width = 8;
      ws.getColumn(totalCol).width = 12;
      for (let c = targetStart; c < targetStart + targets.length; c++) {
        ws.getColumn(c).width = 18;
      }

      // ── Per-boss detail sheets ───────────────────────────────────────────
      // One sheet per boss with side-by-side Player/Media tables: one for the
      // boss itself, plus one per side that has at least one "consigliato" player.
      function sanitizeSheetName(name) {
        let s = String(name).replace(/[:\\/?*[\]]/g, '').trim();
        if (!s) s = 'Sheet';
        return s.slice(0, 31);
      }

      const usedSheetNames = new Set([sheetName]);
      function uniqueSheetName(base) {
        let candidate = sanitizeSheetName(base);
        let n = 2;
        while (usedSheetNames.has(candidate)) {
          const suffix = ` (${n})`;
          candidate = sanitizeSheetName(base).slice(0, 31 - suffix.length) + suffix;
          n++;
        }
        usedSheetNames.add(candidate);
        return candidate;
      }

      // Writes a titled Player/Media table starting at startCol; returns the last column used.
      function writeStatsTable(targetWs, startCol, title, guildAverage, playerStats) {
        targetWs.mergeCells(1, startCol, 1, startCol + 1);
        const titleCell = targetWs.getCell(1, startCol);
        titleCell.value = `${title} — Media gilda: ${fmt(guildAverage)}`;
        titleCell.font = { bold: true, color: { argb: 'FF00C8FF' }, size: 11 };
        titleCell.fill = HEADER_BG;
        titleCell.alignment = { horizontal: 'center', vertical: 'middle' };

        const headerRow = targetWs.getRow(2);
        headerRow.getCell(startCol).value = 'Player';
        headerRow.getCell(startCol + 1).value = 'Media';
        [startCol, startCol + 1].forEach(c => {
          const cell = headerRow.getCell(c);
          cell.font = { bold: true, color: { argb: 'FF00C8FF' }, size: 10 };
          cell.fill = HEADER_BG;
          cell.alignment = { horizontal: 'center', vertical: 'middle' };
        });

        const sorted = [...(playerStats || [])].sort((a, b) =>
          b.average !== a.average
            ? b.average - a.average
            : a.playerName.localeCompare(b.playerName)
        );

        sorted.forEach((ps, idx) => {
          const row = targetWs.getRow(3 + idx);
          const nameCell = row.getCell(startCol);
          const avgCell = row.getCell(startCol + 1);
          nameCell.value = ps.playerName;
          nameCell.font = { color: { argb: 'FFC8D8E8' }, size: 10 };
          nameCell.fill = DARK_BG;
          avgCell.value = ps.average;
          avgCell.numFmt = '#,##0';
          avgCell.font = { color: { argb: 'FFC8D8E8' }, size: 10 };
          avgCell.fill = DARK_BG;
          avgCell.alignment = { horizontal: 'center', vertical: 'middle' };
        });

        targetWs.getColumn(startCol).width = 22;
        targetWs.getColumn(startCol + 1).width = 14;

        return startCol + 1;
      }

      for (const b of stats.bosses) {
        const bossKey = `${b.levelId}_${b.apiType}`;
        const bws = workbook.addWorksheet(uniqueSheetName(`${b.levelDesc} ${b.bossDesc}`));

        let nextCol = writeStatsTable(bws, 1, b.bossDesc, b.guildAverage, b.playerStats) + 2;

        for (const m of b.minis) {
          const miniKey = `${bossKey}__${m.unitId}`;
          const hasConsigliato = Object.values(assignments).some(a => a[miniKey] === 'consigliato');
          if (!hasConsigliato) continue;
          nextCol = writeStatsTable(bws, nextCol, m.name, m.guildAverage, m.playerStats) + 2;
        }
      }

      // ── Download ──────────────────────────────────────────────────────────
      const buffer = await workbook.xlsx.writeBuffer();
      const blob = new Blob([buffer], {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `${sheetName}_assignments.xlsx`;
      link.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      showToast('Errore esportazione: ' + (err.message || 'sconosciuto'), 'error');
    } finally {
      setExporting(false);
    }
  }

  // ── Import ───────────────────────────────────────────────────────────────
  async function handleImport(e) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !stats) return;

    setImporting(true);
    try {
      const { default: ExcelJS } = await import('exceljs');
      const workbook = new ExcelJS.Workbook();
      await workbook.xlsx.load(await file.arrayBuffer());

      const ws = workbook.worksheets[0];
      if (!ws) throw new Error('Nessun foglio trovato nel file.');

      const nameToUserId = {};
      for (const pa of stats.playerAssignments) nameToUserId[pa.playerName] = pa.userId;
      for (const ep of extraPlayers) {
        if (ep.userId && ep.playerName) nameToUserId[ep.playerName] = ep.userId;
      }

      const result = parseAssignmentSheet(ws, {
        targets: allTargetKeys(),
        tierLevelIds,
        nameToUserId,
        assignments,
      });

      if (result.tierFile) {
        const nextStats = {
          ...stats,
          mode: 'TIER',
          bosses: stats.bosses.map(b => ({ ...b, topTier: result.topKeys.has(`${b.levelId}_${b.apiType}`) })),
          playerAssignments: stats.playerAssignments.map(pa => ({
            ...pa,
            tier: result.tiers[pa.userId] || pa.tier,
          })),
        };
        // Solo qui cambia stats: le assegnazioni del file non vanno sovrascritte da quelle iniziali
        skipAssignmentInitRef.current = true;
        setStats(nextStats);
        setMode('TIER');
        setTopTiers(topTiersOf(nextStats));
      }
      setAssignments(result.assignments);
      showToast(`Importati ${result.importedCount} giocatori dall'excel.`, 'success');
    } catch (err) {
      showToast('Errore importazione: ' + (err.message || 'sconosciuto'), 'error');
    } finally {
      setImporting(false);
    }
  }

  function handleLogout() {
    localStorage.removeItem('jwt_token');
    localStorage.removeItem('user_game_name');
    localStorage.removeItem('user_role');
    localStorage.removeItem('user_avatar_url');
    navigate('/');
  }

  // ── Detail popup ─────────────────────────────────────────────────────────
  function openDetail(targetKey, label) {
    setDetailTarget({ key: targetKey, label });
  }
  function closeDetail() { setDetailTarget(null); }

  function openPlayerDetail(userId, playerName) {
    setPlayerDetailTarget({ userId, playerName });
  }
  function closePlayerDetail() { setPlayerDetailTarget(null); }

  function openTargetFilter(targetKey, type, label) {
    setFilterDetail({ mode: 'target', key: targetKey, type, label });
  }
  function openPlayerFilter(userId, type, playerName) {
    setFilterDetail({ mode: 'player', key: userId, type, label: playerName });
  }
  function closeFilterDetail() { setFilterDetail(null); }

  // ── Add player modal ─────────────────────────────────────────────────────
  async function openAddPlayerModal() {
    setLoadingPlayers(true);
    setShowAddPlayerModal(true);
    setAvailablePlayers([]);
    try {
      const res = await getEnabledPlayers();
      const existingIds = new Set(Object.keys(assignments));
      setAvailablePlayers((res.data || []).filter(p => !existingIds.has(p.userId)));
    } catch {
      setAvailablePlayers([]);
    } finally {
      setLoadingPlayers(false);
    }
  }

  function handleAddPlayer(player) {
    const newAssignments = {};
    for (const { key } of targetKeys) {
      newAssignments[key] = 'sconsigliato';
    }
    setAssignments(prev => ({ ...prev, [player.userId]: newAssignments }));
    setExtraPlayers(prev => [...prev, { userId: player.userId, playerName: player.userGameName }]);
    setShowAddPlayerModal(false);
  }

  // ── Render ───────────────────────────────────────────────────────────────
  const targetKeys = allTargetKeys();
  const allPlayers = [
    ...(stats ? stats.playerAssignments.map(pa => ({ userId: pa.userId, playerName: pa.playerName, tier: pa.tier })) : []),
    ...extraPlayers,
  ].sort((a, b) => a.playerName.localeCompare(b.playerName));

  return (
    <div className="assign-wrapper">
      {/* Header */}
      <header className="dash-header">
        <div className="dash-header__logo">
          <span className="dash-header__icon">☠</span>
          <span className="dash-header__name">ORDO MALLEUS</span>
        </div>
        <div className="dash-header__right">
          {localStorage.getItem('user_avatar_url') && (
            <img className="dash-header__avatar" src={localStorage.getItem('user_avatar_url')} alt="" />
          )}
          <span className="dash-header__player">
            {localStorage.getItem('user_game_name') || ''}
          </span>
          <button className="dash-assignments-btn" onClick={() => navigate('/dashboard')}>
            DASHBOARD
          </button>
          <button className="dash-logout-btn" onClick={handleLogout}>LOGOUT</button>
        </div>
      </header>

      <main className="assign-main">
        {/* ── Section 1: Season configuration ─────────────────────────── */}
        <section className="assign-section">
          <h2 className="assign-section__title">CONFIGURAZIONE SEASON</h2>

          <div className="assign-mode">
            <div className="assign-mode__switch">
              {[['STANDARD', 'STANDARD'], ['TIER', 'TIER MODE']].map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  className={`assign-mode__btn${mode === value ? ' assign-mode__btn--active' : ''}`}
                  aria-pressed={mode === value}
                  onClick={() => handleModeChange(value)}
                >
                  {label}
                </button>
              ))}
            </div>
            {tierMode && (
              <label className="assign-mode__ranking">
                Classifica di riferimento
                <select
                  className="assign-select"
                  value={rankingReference}
                  onChange={e => handleRankingReferenceChange(e.target.value)}
                >
                  <option value="PREVIOUS">Precedente (corrente − 1)</option>
                  <option value="CURRENT">Corrente</option>
                </select>
              </label>
            )}
          </div>

          <div className="assign-config-grid">
            {levels.map(level => (
              <div key={level.id} className="assign-config-row">
                <span className="assign-config-row__label">{level.descrizione}</span>
                <select
                  className="assign-select"
                  value={config[level.id] || ''}
                  onChange={e => handleBossSelect(level.id, e.target.value)}
                >
                  <option value="">— seleziona boss —</option>
                  {bosses.map(b => (
                    <option key={b.id} value={b.id}>{b.descrizione}</option>
                  ))}
                </select>
                {tierMode && (
                  <label
                    className="assign-top-flag"
                    title={tierLevelIds.has(level.id)
                      ? 'Top tier se selezionato, altrimenti low tier'
                      : 'I tier valgono solo per gli ultimi 5 boss: sconsigliato per tutti'}
                  >
                    <input
                      type="checkbox"
                      className="assign-hide-check"
                      disabled={!tierLevelIds.has(level.id)}
                      checked={tierLevelIds.has(level.id) && !!topTiers[level.id]}
                      onChange={() => handleTopTierToggle(level.id)}
                    />
                    TOP
                  </label>
                )}
              </div>
            ))}
          </div>

          <button
            className="assign-calc-btn"
            disabled={!allConfigured || computing}
            onClick={handleCompute}
          >
            {computing ? 'CALCOLO IN CORSO…' : 'CALCOLA'}
          </button>
          {computeError && <p className="assign-error">{computeError}</p>}
        </section>

        {/* ── Section 2: Save / Load ──────────────────────────────────── */}
        <section className="assign-section assign-section--saveload">
          <div className="assign-saveload">
            <div className="assign-saveload__block">
              <h3 className="assign-saveload__title">SALVA</h3>
              <div className="assign-saveload__row">
                <input
                  className="assign-input"
                  placeholder="Nome salvataggio"
                  value={saveName}
                  onChange={e => setSaveName(e.target.value)}
                />
                <select
                  className="assign-select assign-select--sm"
                  value={saveSeason || ''}
                  onChange={e => setSaveSeason(Number(e.target.value))}
                >
                  {seasonOptions.length === 0 && (
                    <option value="">—</option>
                  )}
                  {seasonOptions.map(s => (
                    <option key={s} value={s}>{s}</option>
                  ))}
                </select>
                <button
                  className="assign-action-btn"
                  disabled={saving || !saveName.trim() || !saveSeason}
                  onClick={handleSave}
                >
                  {saving ? '…' : 'SALVA'}
                </button>
              </div>
            </div>

            <div className="assign-saveload__block">
              <h3 className="assign-saveload__title">CARICA</h3>
              <div className="assign-saveload__row">
                <select
                  className="assign-select"
                  value={loadName && loadSeason ? `${loadName}||${loadSeason}` : ''}
                  onChange={e => {
                    const [n, s] = e.target.value.split('||');
                    setLoadName(n || '');
                    setLoadSeason(s || '');
                  }}
                >
                  <option value="">— seleziona —</option>
                  {savedList.map(s => (
                    <option key={`${s.name}||${s.seasonNumber}`} value={`${s.name}||${s.seasonNumber}`}>
                      {s.name} (S{s.seasonNumber})
                    </option>
                  ))}
                </select>
                <button
                  className="assign-action-btn"
                  disabled={!loadName}
                  onClick={handleLoad}
                >
                  CARICA
                </button>
              </div>
              {loadError && <p className="assign-error">{loadError}</p>}
            </div>
          </div>
        </section>

        {/* ── Section 3: Assignment table ─────────────────────────────── */}
        {stats && (
          <section className="assign-section assign-section--table">
            <h2 className="assign-section__title">
              ASSIGNMENT TABLE — Season {stats.currentSeason}
              {stats.mode === 'TIER' && (
                <span className="assign-tier-info">
                  TIER MODE{stats.rankingSeason ? ` — Classifica: S${stats.rankingSeason}` : ''}
                </span>
              )}
            </h2>

            <div className="assign-table-wrap">
              <table className="assign-table">
                <thead>
                  <tr>
                    <th className="assign-th assign-th--target">Boss / Mini</th>
                    <th className="assign-th assign-th--guild">Media Gilda</th>
                    <th className="assign-th assign-th--count">Cons.</th>
                    <th className="assign-th assign-th--count">Aff.</th>
                    <th className="assign-th assign-th--count">Scon.</th>
                    <th className="assign-th assign-th--hide">Hide</th>
                    <th className="assign-th">Dettaglio</th>
                  </tr>
                </thead>
                <tbody>
                  {stats.bosses.map(boss => {
                    const bossKey = `${boss.levelId}_${boss.apiType}`;
                    return (
                    <React.Fragment key={bossKey}>
                      {/* Boss row */}
                      <tr className={`assign-tr assign-tr--boss${hiddenSides.has(bossKey) ? ' assign-tr--hidden' : ''}`}>
                        <td className="assign-td assign-td--target">
                          <span className="assign-level-badge">{boss.levelDesc}</span>
                          {boss.bossDesc}
                          {boss.topTier && <span className="assign-tier-badge assign-tier-badge--top">TOP</span>}
                          {boss.minis.length > 0 && (
                            <span className="assign-mini-count"> +{boss.minis.length} mini</span>
                          )}
                        </td>
                        <td className="assign-td assign-td--guild">{fmt(boss.guildAverage)}</td>
                        <td className="assign-td assign-td--count assign-count--cons">
                          {countByType(bossKey, 'consigliato')}
                          <button className="assign-lens-btn" title="Mostra player" onClick={() => openTargetFilter(bossKey, 'consigliato', boss.bossDesc)}>🔍</button>
                        </td>
                        <td className="assign-td assign-td--count assign-count--aff">
                          {countByType(bossKey, 'affrontabile')}
                          <button className="assign-lens-btn" title="Mostra player" onClick={() => openTargetFilter(bossKey, 'affrontabile', boss.bossDesc)}>🔍</button>
                        </td>
                        <td className="assign-td assign-td--count assign-count--scon">
                          {countByType(bossKey, 'sconsigliato')}
                          <button className="assign-lens-btn" title="Mostra player" onClick={() => openTargetFilter(bossKey, 'sconsigliato', boss.bossDesc)}>🔍</button>
                        </td>
                        <td className="assign-td assign-td--hide">
                          <input
                            type="checkbox"
                            className="assign-hide-check"
                            checked={hiddenSides.has(bossKey)}
                            onChange={() => toggleHiddenSide(bossKey)}
                            title="Nascondi nella dashboard"
                          />
                        </td>
                        <td className="assign-td">
                          <button
                            className="assign-detail-btn"
                            onClick={() => openDetail(bossKey, boss.bossDesc)}
                          >
                            ▶
                          </button>
                        </td>
                      </tr>
                      {/* Mini rows */}
                      {boss.minis.map(mini => {
                        const miniKey = `${bossKey}__${mini.unitId}`;
                        const isHidden = hiddenSides.has(miniKey);
                        return (
                          <tr key={miniKey} className={`assign-tr assign-tr--mini${isHidden ? ' assign-tr--hidden' : ''}`}>
                            <td className="assign-td assign-td--target assign-td--mini">
                              └ {mini.name}
                            </td>
                            <td className="assign-td assign-td--guild">{fmt(mini.guildAverage)}</td>
                            <td className="assign-td assign-td--count assign-count--cons">
                              {countByType(miniKey, 'consigliato')}
                              <button className="assign-lens-btn" title="Mostra player" onClick={() => openTargetFilter(miniKey, 'consigliato', `${boss.bossDesc} → ${mini.name}`)}>🔍</button>
                            </td>
                            <td className="assign-td assign-td--count assign-count--aff">
                              {countByType(miniKey, 'affrontabile')}
                              <button className="assign-lens-btn" title="Mostra player" onClick={() => openTargetFilter(miniKey, 'affrontabile', `${boss.bossDesc} → ${mini.name}`)}>🔍</button>
                            </td>
                            <td className="assign-td assign-td--count assign-count--scon">
                              {countByType(miniKey, 'sconsigliato')}
                              <button className="assign-lens-btn" title="Mostra player" onClick={() => openTargetFilter(miniKey, 'sconsigliato', `${boss.bossDesc} → ${mini.name}`)}>🔍</button>
                            </td>
                            <td className="assign-td assign-td--hide">
                              <input
                                type="checkbox"
                                className="assign-hide-check"
                                checked={isHidden}
                                onChange={() => toggleHiddenSide(miniKey)}
                                title="Nascondi nella dashboard"
                              />
                            </td>
                            <td className="assign-td">
                              <button
                                className="assign-detail-btn"
                                onClick={() => openDetail(miniKey, `${boss.bossDesc} → ${mini.name}`)}
                              >
                                ▶
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </React.Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* ── Section 4: Player summary table ─────────────────────── */}
            <div className="assign-section__title-row">
              <h2 className="assign-section__title assign-section__title--mt">
                RIEPILOGO PLAYER
              </h2>
              <button className="assign-add-player-btn" onClick={openAddPlayerModal}>
                + Aggiungi
              </button>
            </div>
            <div className="assign-table-wrap">
              <table className="assign-table">
                <thead>
                  <tr>
                    <th className="assign-th">Player</th>
                    <th className="assign-th assign-th--count assign-count--cons">Cons.</th>
                    <th className="assign-th assign-th--count assign-count--aff">Aff.</th>
                    <th className="assign-th assign-th--count assign-count--scon">Scon.</th>
                    <th className="assign-th">Dettaglio</th>
                  </tr>
                </thead>
                <tbody>
                  {allPlayers.map(p => {
                    const { c, a, s } = playerSummary(p.userId);
                    return (
                      <tr key={p.userId} className="assign-tr">
                        <td className="assign-td assign-td--player">
                          {p.playerName}
                          {stats.mode === 'TIER' && p.tier && (
                            <span className={`assign-tier-badge assign-tier-badge--${p.tier.toLowerCase()}`}>{p.tier}</span>
                          )}
                        </td>
                        <td className="assign-td assign-td--count assign-count--cons">
                          {c}
                          <button className="assign-lens-btn" title="Mostra boss" onClick={() => openPlayerFilter(p.userId, 'consigliato', p.playerName)}>🔍</button>
                        </td>
                        <td className="assign-td assign-td--count assign-count--aff">
                          {a}
                          <button className="assign-lens-btn" title="Mostra boss" onClick={() => openPlayerFilter(p.userId, 'affrontabile', p.playerName)}>🔍</button>
                        </td>
                        <td className="assign-td assign-td--count assign-count--scon">
                          {s}
                          <button className="assign-lens-btn" title="Mostra boss" onClick={() => openPlayerFilter(p.userId, 'sconsigliato', p.playerName)}>🔍</button>
                        </td>
                        <td className="assign-td">
                          <button
                            className="assign-detail-btn"
                            onClick={() => openPlayerDetail(p.userId, p.playerName)}
                          >
                            ▶
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <input
              ref={importInputRef}
              type="file"
              accept=".xlsx"
              style={{ display: 'none' }}
              onChange={handleImport}
            />
            <div className="assign-export-row">
              <button
                className="assign-wolf-btn"
                onClick={handleWolfMode}
              >
                WOLF MODE
              </button>
              <div className="assign-export-actions">
                <button
                  className="assign-import-btn"
                  disabled={importing || !stats}
                  onClick={() => importInputRef.current?.click()}
                >
                  {importing ? '...' : 'IMPORT'}
                </button>
                <button
                  className="assign-export-btn"
                  disabled={exporting}
                  onClick={handleExport}
                >
                  {exporting ? '...' : 'EXPORT'}
                </button>
              </div>
            </div>
          </section>
        )}
      </main>

      {/* ── Boss/mini detail popup ─────────────────────────────────────────── */}
      {detailTarget && (
        <DetailPopup
          targetKey={detailTarget.key}
          label={detailTarget.label}
          stats={stats}
          assignments={assignments}
          extraPlayers={extraPlayers}
          setPlayerAssignment={setPlayerAssignment}
          onClose={closeDetail}
        />
      )}

      {/* ── Player detail popup ────────────────────────────────────────────── */}
      {playerDetailTarget && (
        <PlayerDetailPopup
          userId={playerDetailTarget.userId}
          playerName={playerDetailTarget.playerName}
          stats={stats}
          assignments={assignments}
          setPlayerAssignment={setPlayerAssignment}
          onClose={closePlayerDetail}
        />
      )}

      {/* ── Filtered detail popup (by assignment type) ───────────────────────── */}
      {filterDetail && (
        <FilteredDetailPopup
          mode={filterDetail.mode}
          filterKey={filterDetail.key}
          type={filterDetail.type}
          label={filterDetail.label}
          stats={stats}
          assignments={assignments}
          extraPlayers={extraPlayers}
          onClose={closeFilterDetail}
        />
      )}

      {/* ── Toast notification ─────────────────────────────────────────────── */}
      {toast && (
        <div className={`assign-toast assign-toast--${toast.type}`} onClick={() => setToast(null)}>
          <span className="assign-toast__icon">{toast.type === 'success' ? '✓' : '✕'}</span>
          <span className="assign-toast__msg">{toast.message}</span>
        </div>
      )}

      {/* ── Confirm dialog ─────────────────────────────────────────────────── */}
      {confirmDialog && (
        <div className="assign-confirm-overlay" onClick={() => setConfirmDialog(null)}>
          <div className="assign-confirm-modal" onClick={e => e.stopPropagation()}>
            <p className="assign-confirm__msg">{confirmDialog.message}</p>
            <div className="assign-confirm__actions">
              <button
                className="assign-confirm__btn assign-confirm__btn--cancel"
                onClick={() => setConfirmDialog(null)}
              >
                ANNULLA
              </button>
              <button
                className="assign-confirm__btn assign-confirm__btn--ok"
                onClick={() => {
                  setConfirmDialog(null);
                  confirmDialog.onConfirm();
                }}
              >
                CONFERMA
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Add player modal ───────────────────────────────────────────────── */}
      {showAddPlayerModal && (
        <AddPlayerModal
          players={availablePlayers}
          loading={loadingPlayers}
          onAdd={handleAddPlayer}
          onClose={() => setShowAddPlayerModal(false)}
        />
      )}

      {/* ── Loading spinner ─────────────────────────────────────────────────── */}
      {(computing || saving || loading) && (
        <ScifiSpinner message={
          computing ? 'CALCOLO IN CORSO...' :
          saving    ? 'SALVATAGGIO...' :
                      'CARICAMENTO...'
        } />
      )}
    </div>
  );
}

// ── Colored assignment badge ──────────────────────────────────────────────────

function AssignBadge({ value }) {
  return (
    <span className={`assign-badge assign-badge--${value}`}>
      {ASSIGNMENT_LABELS[value]}
    </span>
  );
}

// ── Detail popup component ────────────────────────────────────────────────────

function DetailPopup({ targetKey, label, stats, assignments, extraPlayers = [], setPlayerAssignment, onClose }) {
  const isMini = targetKey.includes('__');
  let levelId, apiType, miniUnitId;
  if (isMini) {
    const [bossWithLevel, mUnitId] = targetKey.split('__');
    const sepIdx = bossWithLevel.indexOf('_');
    levelId = parseInt(bossWithLevel.substring(0, sepIdx));
    apiType = bossWithLevel.substring(sepIdx + 1);
    miniUnitId = mUnitId;
  } else {
    const sepIdx = targetKey.indexOf('_');
    levelId = parseInt(targetKey.substring(0, sepIdx));
    apiType = targetKey.substring(sepIdx + 1);
  }

  const bossData = stats.bosses.find(b => b.apiType === apiType && b.levelId === levelId);
  const miniData = isMini && bossData ? bossData.minis.find(m => m.unitId === miniUnitId) : null;
  const rawPlayerStats = (miniData ? miniData.playerStats : bossData?.playerStats) || [];
  const knownIds = new Set(rawPlayerStats.map(ps => ps.userId));
  const extraRows = extraPlayers
    .filter(p => !knownIds.has(p.userId))
    .map(p => ({ userId: p.userId, playerName: p.playerName, average: null, delta: null, attackCount: null }));
  const playerStats = [...rawPlayerStats, ...extraRows].sort((a, b) => a.playerName.localeCompare(b.playerName));
  const guildAvg = miniData ? miniData.guildAverage : (bossData ? bossData.guildAverage : 0);

  return (
    <div className="detail-overlay" onClick={onClose}>
      <div className="detail-modal" onClick={e => e.stopPropagation()}>
        <div className="detail-modal__header">
          <span className="detail-modal__title">{label}</span>
          <button className="detail-modal__close" onClick={onClose}>✕</button>
        </div>
        <div className="detail-modal__guild">
          Media gilda: <strong>{(guildAvg / 1000).toFixed(1)}K</strong>
        </div>
        <div className="detail-table-wrap">
          <table className="detail-table">
            <thead>
              <tr>
                <th>Player</th>
                <th>Media</th>
                <th>Δ Gilda</th>
                <th>Attacchi</th>
                <th>Stato</th>
              </tr>
            </thead>
            <tbody>
              {playerStats.map(ps => {
                const current = assignments[ps.userId]?.[targetKey] || 'sconsigliato';
                const hasStats = ps.average !== null;
                return (
                  <tr key={ps.userId} className={`detail-tr detail-tr--${current}`}>
                    <td className="detail-td">{ps.playerName}</td>
                    <td className="detail-td">{hasStats ? (ps.average / 1000).toFixed(1) + 'K' : '—'}</td>
                    <td className={`detail-td ${hasStats ? `detail-delta${ps.delta >= 0 ? '--pos' : '--neg'}` : ''}`}>
                      {hasStats ? `${ps.delta >= 0 ? '+' : ''}${(ps.delta / 1000).toFixed(1)}K` : '—'}
                    </td>
                    <td className="detail-td">{hasStats ? ps.attackCount : '—'}</td>
                    <td className="detail-td">
                      <select
                        className={`detail-select detail-select--${current}`}
                        value={current}
                        onChange={e => setPlayerAssignment(ps.userId, targetKey, e.target.value)}
                      >
                        {ASSIGNMENT_TYPES.map(t => (
                          <option key={t} value={t}>{ASSIGNMENT_LABELS[t]}</option>
                        ))}
                      </select>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

// ── Player detail popup component ─────────────────────────────────────────────

function PlayerDetailPopup({ userId, playerName, stats, assignments, setPlayerAssignment, onClose }) {
  return (
    <div className="detail-overlay" onClick={onClose}>
      <div className="detail-modal detail-modal--player" onClick={e => e.stopPropagation()}>
        <div className="detail-modal__header">
          <span className="detail-modal__title">{playerName} — assegnazioni</span>
          <button className="detail-modal__close" onClick={onClose}>✕</button>
        </div>

        <div className="detail-table-wrap">
          <table className="detail-table">
            <thead>
              <tr>
                <th>Boss / Mini</th>
                <th>Assegnazione</th>
              </tr>
            </thead>
            <tbody>
              {stats.bosses.map(boss => {
                const bossKey = `${boss.levelId}_${boss.apiType}`;
                const bossVal = assignments[userId]?.[bossKey] || 'sconsigliato';

                return (
                  <React.Fragment key={bossKey}>
                    {/* Boss row */}
                    <tr className={`detail-tr detail-tr--${bossVal} detail-tr--boss`}>
                      <td className="detail-td detail-td--boss">
                        <span className="assign-level-badge">{boss.levelDesc}</span>
                        {boss.bossDesc}
                      </td>
                      <td className="detail-td">
                        <select
                          className={`detail-select detail-select--${bossVal}`}
                          value={bossVal}
                          onChange={e => setPlayerAssignment(userId, bossKey, e.target.value)}
                        >
                          {ASSIGNMENT_TYPES.map(t => (
                            <option key={t} value={t}>{ASSIGNMENT_LABELS[t]}</option>
                          ))}
                        </select>
                      </td>
                    </tr>

                    {/* Mini rows */}
                    {boss.minis.map(mini => {
                      const miniKey = `${bossKey}__${mini.unitId}`;
                      const miniVal = assignments[userId]?.[miniKey] || 'sconsigliato';
                      return (
                        <tr key={miniKey} className={`detail-tr detail-tr--${miniVal}`}>
                          <td className="detail-td detail-td--mini">└ {mini.name}</td>
                          <td className="detail-td">
                            <select
                              className={`detail-select detail-select--${miniVal}`}
                              value={miniVal}
                              onChange={e => setPlayerAssignment(userId, miniKey, e.target.value)}
                            >
                              {ASSIGNMENT_TYPES.map(t => (
                                <option key={t} value={t}>{ASSIGNMENT_LABELS[t]}</option>
                              ))}
                            </select>
                          </td>
                        </tr>
                      );
                    })}
                  </React.Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

// ── Filtered detail popup (only entries matching one assignment type) ─────────

function targetKeysOf(stats) {
  if (!stats) return [];
  const keys = [];
  for (const b of stats.bosses) {
    const bossKey = `${b.levelId}_${b.apiType}`;
    keys.push({ key: bossKey, label: `[${b.levelDesc}] ${b.bossDesc}` });
    for (const m of b.minis) {
      keys.push({ key: `${bossKey}__${m.unitId}`, label: `[${b.levelDesc}] ${b.bossDesc} → ${m.name}` });
    }
  }
  return keys;
}

function FilteredDetailPopup({ mode, filterKey, type, label, stats, assignments, extraPlayers = [], onClose }) {
  const title = `${label} — ${ASSIGNMENT_LABELS[type]}`;

  let playerRows = [];
  let targetRows = [];

  if (mode === 'target') {
    const isMini = filterKey.includes('__');
    let levelId, apiType, miniUnitId;
    if (isMini) {
      const [bossWithLevel, mUnitId] = filterKey.split('__');
      const sepIdx = bossWithLevel.indexOf('_');
      levelId = parseInt(bossWithLevel.substring(0, sepIdx));
      apiType = bossWithLevel.substring(sepIdx + 1);
      miniUnitId = mUnitId;
    } else {
      const sepIdx = filterKey.indexOf('_');
      levelId = parseInt(filterKey.substring(0, sepIdx));
      apiType = filterKey.substring(sepIdx + 1);
    }
    const bossData = stats.bosses.find(b => b.apiType === apiType && b.levelId === levelId);
    const miniData = isMini && bossData ? bossData.minis.find(m => m.unitId === miniUnitId) : null;
    const rawPlayerStats = (miniData ? miniData.playerStats : bossData?.playerStats) || [];
    const knownIds = new Set(rawPlayerStats.map(ps => ps.userId));
    const extraRows = extraPlayers
      .filter(p => !knownIds.has(p.userId))
      .map(p => ({ userId: p.userId, playerName: p.playerName }));
    playerRows = [...rawPlayerStats, ...extraRows]
      .filter(ps => (assignments[ps.userId]?.[filterKey] || 'sconsigliato') === type)
      .sort((a, b) => a.playerName.localeCompare(b.playerName));
  } else {
    targetRows = targetKeysOf(stats)
      .filter(t => (assignments[filterKey]?.[t.key] || 'sconsigliato') === type);
  }

  return (
    <div className="detail-overlay" onClick={onClose}>
      <div className="detail-modal" onClick={e => e.stopPropagation()}>
        <div className="detail-modal__header">
          <span className="detail-modal__title">{title}</span>
          <button className="detail-modal__close" onClick={onClose}>✕</button>
        </div>

        <div className="detail-table-wrap">
          <table className="detail-table">
            {mode === 'target' ? (
              <>
                <thead>
                  <tr><th>Player</th></tr>
                </thead>
                <tbody>
                  {playerRows.map(ps => (
                    <tr key={ps.userId} className={`detail-tr detail-tr--${type}`}>
                      <td className="detail-td">{ps.playerName}</td>
                    </tr>
                  ))}
                  {playerRows.length === 0 && (
                    <tr><td className="detail-td">Nessun player.</td></tr>
                  )}
                </tbody>
              </>
            ) : (
              <>
                <thead>
                  <tr><th>Boss / Mini</th></tr>
                </thead>
                <tbody>
                  {targetRows.map(t => (
                    <tr key={t.key} className={`detail-tr detail-tr--${type}`}>
                      <td className="detail-td">{t.label}</td>
                    </tr>
                  ))}
                  {targetRows.length === 0 && (
                    <tr><td className="detail-td">Nessun boss/mini.</td></tr>
                  )}
                </tbody>
              </>
            )}
          </table>
        </div>
      </div>
    </div>
  );
}

// ── Add player modal ──────────────────────────────────────────────────────────

function AddPlayerModal({ players, loading, onAdd, onClose }) {
  return (
    <div className="detail-overlay" onClick={onClose}>
      <div className="detail-modal detail-modal--add-player" onClick={e => e.stopPropagation()}>
        <div className="detail-modal__header">
          <span className="detail-modal__title">Aggiungi Player</span>
          <button className="detail-modal__close" onClick={onClose}>✕</button>
        </div>
        <div className="detail-table-wrap">
          {loading ? (
            <p className="add-player-empty">Caricamento...</p>
          ) : players.length === 0 ? (
            <p className="add-player-empty">Nessun player disponibile da aggiungere.</p>
          ) : (
            <table className="detail-table">
              <thead>
                <tr>
                  <th>Player</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {players.map(p => (
                  <tr key={p.userId} className="detail-tr">
                    <td className="detail-td">{p.userGameName}</td>
                    <td className="detail-td detail-td--action">
                      <button className="assign-add-confirm-btn" onClick={() => onAdd(p)}>
                        Conferma
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>
  );
}
