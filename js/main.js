// main.js
// エントリ。UI 配線・各モジュールの統括のみ。

import { store } from './store.js';
import * as M from './model.js';
import * as SITE from './sitePolygon.js';
import * as ORI from './siteOrientation.js';
import { ROOF_TYPES, normalizeRoofSettings, pitchDeg } from './roofSettings.js';
import { computeRoofRegions } from './roofModel.js';
import { ROOM_TYPES, FURNITURE, STAIR_TYPES, OPENING_TYPES, PLUMBING_TYPES, EXTERIOR_TYPES, FLOORING_TYPES, getRoomType, getFurniture, getStairType, stairCanMirror, getOpeningType, getPlumbingFurnitureId, isWallMountedFurniture, isFreeRotateFurniture, flooringForRoom } from './catalog.js';
import { Editor2D } from './editor2d.js';
import { ParkingSimController } from './parkingSimMode.js';
import { HeightLimitController } from './heightLimitMode.js';
import { Viewer3D } from './viewer3d.js';
import { findEntranceFloorId } from './interiorNav.js';
import { getSunPosition, dateFromDayOfYear, formatMonthDay, SEASON_MARKERS } from './sun.js';
import { PlanList } from './planList.js';
import { showAlert, showConfirm } from './dialog.js';

// ---- 共有 UI 状態（永続化しない一時状態） ----------------------------------
const ui = {
  view: '2d',            // '2d' | '3d'
  floorId: '1F',
  tool: 'select',        // 'select' | 'room' | 'furniture' | 'stair' | 'pan'
  roomType: ROOM_TYPES.find((r) => r.id === 'LDK')?.id || ROOM_TYPES[0].id,
  furnitureId: FURNITURE[0].id,
  stairType: STAIR_TYPES[0].id,
  openingId: OPENING_TYPES[0].id,  // 'window' | 'sliding' | 'door'
  plumbingId: PLUMBING_TYPES[0].id,
  exteriorId: EXTERIOR_TYPES[0].id,
  selection: null,       // { kind:'room'|'furniture'|'stair'|'opening'|'wall'|'partition', ... }
  showGrid: true,
  showDimensions: false,
  showRoomArea: true,    // 2D: 部屋ラベルに畳数（面積）を出すか
  showRoomDaylight: true, // 2D: 部屋ラベルに日照時間を出すか
  showFurnitureNames: true, // 2D: 家具の名前を出すか
  roomLabelsOnTop: false, // 2D: 部屋名・畳数を家具より手前に描くか
  showLowerFloorRef: true,
  showGuide: true,       // 図面の操作説明（左下）と高さ制限の凡例（左上）を出すか
  furnitureWallMagnet: true,
  view3dAllFloors: false, // 3D: true=全階積み上げ表示, false=選択階のみ
  interiorMode: false,    // 3D: 内観（一人称）モード
  showRoof: true,         // 3D: 寄棟屋根を表示するか（隠しても影・日射は変わらない）
  // 日射シミュレーション（フェーズB）
  sun: { doy: 172, hour: 12, playing: false },
  daylight: {},          // { [roomId]: 直射時間 }
  bgCalib: false,        // 敷地写真：基準線モード中
  bgPick: null,          // 下絵：'align'（線で水平合わせ）| 'north'（北の指定）中
};
let sunTimer = null;

// ---- DOM 取得 ---------------------------------------------------------------
const $ = (sel) => document.querySelector(sel);
const canvas = $('#canvas2d');
const viewer3dEl = $('#viewer3d');

let parking = null; // 駐車シミュレーター（editor の後に作る）
let heightLimit = null; // 高さ制限パネル（editor の後に作る）
const editor = new Editor2D(canvas, store, ui, refreshPanels);
const viewer = new Viewer3D(viewer3dEl, store, ui);
parking = new ParkingSimController({ editor, store, ui, setTool, updateHint });
editor.parkingSim = parking;
// 高さ制限（北側斜線）。setFloor は関数宣言なので巻き上げで参照できる
heightLimit = new HeightLimitController({ editor, store, ui, setFloor });
editor.heightLimit = heightLimit;

let planList = null;
let screen = 'list'; // 'list' | 'editor'

// ---- 画面切替 ---------------------------------------------------------------
function syncEditorPlanName() {
  const el = $('#editor-plan-name');
  if (el) el.textContent = store.current()?.meta?.name || '無題';
}

function showPlanList() {
  screen = 'list';
  stopSunAnimation();
  editor.setActive(false);
  viewer.setActive(false);
  $('#editor-screen')?.setAttribute('hidden', '');
  planList?.show();
}

function openPlanEditor(id) {
  if (id && store.plans[id]) store.select(id);
  screen = 'editor';
  planList?.hide();
  $('#editor-screen')?.removeAttribute('hidden');
  syncEditorPlanName();
  afterPlanChange();
  scheduleEditorLayout();
}

/** 編集画面表示後にレイアウト確定してから 2D/3D を有効化（非表示中の resize 回避） */
function scheduleEditorLayout() {
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      setView(ui.view);
      if (ui.view === '2d') editor.zoomFit();
    });
  });
}

/**
 * ページを読み込み直して最新の版にする。編集中なら、読み込み直した後に同じプラン・階・2D/3D を開き直す
 * （ホーム画面に追加したアプリ表示など、ブラウザの再読み込みボタンが無い時のため）
 */
const RELOAD_REOPEN_KEY = 'myhome-clone-reopen';
function reloadApp() {
  store.save();
  try {
    if (screen === 'editor') {
      sessionStorage.setItem(RELOAD_REOPEN_KEY, JSON.stringify({
        planId: store.currentId, floorId: ui.floorId, view: ui.view,
      }));
    } else {
      sessionStorage.removeItem(RELOAD_REOPEN_KEY);
    }
  } catch { /* 保存できなくても再読み込みはする（一覧に戻るだけ） */ }
  location.reload();
}

/** reloadApp で覚えておいたプランを開き直す。開き直したら true */
function reopenAfterReload() {
  let saved = null;
  try {
    saved = JSON.parse(sessionStorage.getItem(RELOAD_REOPEN_KEY) || 'null');
    sessionStorage.removeItem(RELOAD_REOPEN_KEY);
  } catch { return false; }
  if (!saved?.planId || !store.plans[saved.planId]) return false;
  openPlanEditor(saved.planId);
  const plan = store.current();
  if (plan.floors.some((f) => f.id === saved.floorId)) setFloor(saved.floorId);
  if (saved.view === '3d') ui.view = '3d'; // scheduleEditorLayout が次のフレームでこの表示にする
  return true;
}

function returnToPlanList() {
  store.save();
  showPlanList();
}

// ---- ビュー切替 -------------------------------------------------------------
function setView(view) {
  if (view !== '3d' && ui.interiorMode) {
    ui.interiorMode = false;
    interiorFromAllFloors = false;
    viewer.setInteriorMode(false);
  }
  ui.view = view;
  const is3d = view === '3d';
  canvas.hidden = is3d;
  viewer3dEl.hidden = !is3d;
  $('#sun-panel').hidden = !is3d;
  // 一覧画面にいる間は 2D/3D とも動かさない（編集画面を開いたときに scheduleEditorLayout から呼び直される）
  const onEditor = screen === 'editor';
  editor.setActive(onEditor && !is3d);
  viewer.setActive(onEditor && is3d);
  parking?.onViewChange(view);
  document.querySelectorAll('#view-toggle .seg-btn').forEach((b) =>
    b.classList.toggle('active', b.dataset.view === view));
  if (is3d) {
    viewer.updateSun(ui.sun.doy, ui.sun.hour);
    updateSunInfo();
    syncInteriorUIButton();
  } else {
    stopSunAnimation();
    if (onEditor) { editor.resize(); editor.draw(); }
  }
  syncView3dAllFloorsButton();
  syncInteriorUIButton();
  syncRoofToggle();
  syncDisplayBar();
  updateHint();
}

function syncInteriorUIButton() {
  const btn = $('#interior-mode-toggle');
  const zoomBtn = $('#zoom-fit');
  const sunPanel = $('#sun-panel');
  if (!btn) return;
  const is3d = ui.view === '3d';
  const canInterior = is3d;
  btn.hidden = !canInterior;
  if (zoomBtn) zoomBtn.hidden = is3d && ui.interiorMode;
  if (sunPanel && is3d) sunPanel.hidden = ui.interiorMode;
  btn.classList.toggle('active', !!ui.interiorMode);
  btn.textContent = ui.interiorMode ? '内観終了' : '内観モード';
  const hint = $('#hint');
  if (hint) hint.hidden = is3d && ui.interiorMode;
  syncView3dAllFloorsButton();
}

/** 全階表示から内観に入ったか。内観を終えたら全階表示に戻す */
let interiorFromAllFloors = false;

function setInteriorMode(on) {
  if (ui.view !== '3d') return;
  if (on) interiorFromAllFloors = false;
  if (on && ui.view3dAllFloors) {
    // 全階表示からは、玄関のある階に切り替えて、玄関前から家に入る
    interiorFromAllFloors = true;
    ui.view3dAllFloors = false;
    const entryId = findEntranceFloorId(store.current());
    if (entryId) {
      ui.floorId = entryId;
      ui.selection = null;
      document.querySelectorAll('#floor-tabs .seg-btn').forEach((b) =>
        b.classList.toggle('active', b.dataset.floor === entryId));
      refreshPanels();
    }
    viewer.rebuild({ fitCamera: true });
  }
  ui.interiorMode = !!on;
  viewer.setInteriorMode(ui.interiorMode);
  if (on) {
    requestAnimationFrame(() => viewer.interior?.focusView?.());
  } else if (interiorFromAllFloors) {
    interiorFromAllFloors = false;
    ui.view3dAllFloors = true;
    viewer.rebuild({ fitCamera: true });
  }
  syncView3dAllFloorsButton();
  syncInteriorUIButton();
  updateHint();
}

function syncDisplayBar() {
  const bar = $('#display-bar');
  if (!bar) return;
  const is2d = ui.view === '2d';
  bar.hidden = !is2d;
  const stageTools = $('#stage-tools');
  if (stageTools) stageTools.hidden = !is2d;
  if (!is2d) closeFloatingPanels();
}

function closeFloatingPanels() {
  const floorPop = $('#floor-info-popover');
  const floorBtn = $('#floor-info-toggle');
  if (floorPop && !floorPop.hidden) {
    floorPop.hidden = true;
    floorBtn?.setAttribute('aria-expanded', 'false');
  }
  for (const id of ['bg', 'label']) {
    const menu = $(`#${id}-menu`);
    const btn = $(`#${id}-menu-btn`);
    if (menu && !menu.hidden) {
      menu.hidden = true;
      btn?.setAttribute('aria-expanded', 'false');
    }
  }
}

// 右上の独立パネル（駐車・高さ制限）。図面をクリックしながら使うので、外側のクリックでは閉じない
const DRAWERS = ['parking', 'heightlimit'];

function openDrawer(name) {
  for (const id of DRAWERS) {
    $(`#${id}-pane`).hidden = id !== name;
    $(`#${id}-toggle`).setAttribute('aria-expanded', String(id === name));
  }
}

function wireDrawers() {
  for (const id of DRAWERS) {
    $(`#${id}-toggle`).addEventListener('click', (e) => {
      e.stopPropagation();
      const open = $(`#${id}-pane`).hidden;
      closeFloatingPanels();
      openDrawer(open ? id : null);
    });
    $(`#${id}-pane .stage-drawer-close`).addEventListener('click', () => openDrawer(null));
  }
  // 運転を始めたら、図面が見えるようにパネルを閉じる
  $('#parking-start').addEventListener('click', (e) => {
    if (e.currentTarget.classList.contains('active')) openDrawer(null);
  });
}

function wireFloatingPanels() {
  wireDrawers();
  const floorBtn = $('#floor-info-toggle');
  const floorPop = $('#floor-info-popover');
  floorBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    const open = floorPop.hidden;
    closeFloatingPanels();
    openDrawer(null);
    floorPop.hidden = !open;
    floorBtn.setAttribute('aria-expanded', String(open));
  });

  // ポップオーバー内の操作で閉じないようにする
  floorPop?.addEventListener('click', (e) => e.stopPropagation());
  $('#floor-copy')?.addEventListener('click', copyFloor);
  $('#floor-paste')?.addEventListener('click', pasteFloor);

  const bgBtn = $('#bg-menu-btn');
  const bgMenu = $('#bg-menu');
  bgBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    const open = bgMenu.hidden;
    closeFloatingPanels();
    bgMenu.hidden = !open;
    bgBtn.setAttribute('aria-expanded', String(open));
  });

  const labelBtn = $('#label-menu-btn');
  const labelMenu = $('#label-menu');
  labelBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    const open = labelMenu.hidden;
    closeFloatingPanels();
    labelMenu.hidden = !open;
    labelBtn.setAttribute('aria-expanded', String(open));
  });
  labelMenu?.addEventListener('click', (e) => e.stopPropagation());

  document.addEventListener('click', () => closeFloatingPanels());
  floorPop?.addEventListener('click', (e) => e.stopPropagation());
  bgMenu?.addEventListener('click', (e) => e.stopPropagation());
}

function syncRoofToggle() {
  const btn = $('#roof-toggle');
  if (!btn) return;
  btn.hidden = ui.view !== '3d';
  btn.classList.toggle('active', !ui.showRoof);
  btn.textContent = ui.showRoof ? '屋根: 表示中' : '屋根: 非表示';
}

function syncView3dAllFloorsButton() {
  const btn = $('#view3d-all-floors');
  if (!btn) return;
  const is3d = ui.view === '3d';
  btn.hidden = !is3d || !!ui.interiorMode;
  btn.classList.toggle('active', is3d && ui.view3dAllFloors);
  btn.textContent = ui.view3dAllFloors ? '全階表示中' : '全階表示';
}

function setView3dAllFloors(on) {
  if (on && ui.interiorMode) setInteriorMode(false);
  ui.view3dAllFloors = !!on;
  syncView3dAllFloorsButton();
  syncInteriorUIButton();
  if (ui.view === '3d') {
    viewer.rebuild({ fitCamera: true });
    updateHint();
  }
}

function setFloor(floorId) {
  if (ui.interiorMode && ui.view === '3d') {
    viewer.interior.warpToFloor(floorId);
    document.querySelectorAll('#floor-tabs .seg-btn').forEach((b) =>
      b.classList.toggle('active', b.dataset.floor === floorId));
    syncView3dAllFloorsButton();
    syncInteriorUIButton();
    refreshPanels();
    return;
  }
  ui.floorId = floorId;
  ui.selection = null;
  ui.view3dAllFloors = false;
  document.querySelectorAll('#floor-tabs .seg-btn').forEach((b) =>
    b.classList.toggle('active', b.dataset.floor === floorId));
  syncView3dAllFloorsButton();
  syncInteriorUIButton();
  if (ui.view === '2d') editor.draw();
  else updateHint();
  refreshPanels();
}

function setTool(tool) {
  ui.tool = tool;
  document.querySelectorAll('#tool-group .seg-btn').forEach((b) =>
    b.classList.toggle('active', b.dataset.tool === tool));
  $('#site-pane').classList.toggle('hl', tool === 'site');
  $('#site-draw').classList.toggle('active', tool === 'site');
  $('#room-pane').classList.toggle('hl', tool === 'room');
  $('#stair-pane').classList.toggle('hl', tool === 'stair');
  $('#opening-pane').classList.toggle('hl', tool === 'opening');
  $('#furniture-pane').classList.toggle('hl', tool === 'furniture');
  $('#plumbing-pane').classList.toggle('hl', tool === 'furniture' && !!getPlumbingFurnitureId(ui.plumbingId)
    && ui.furnitureId === getPlumbingFurnitureId(ui.plumbingId));
  $('#parking-toggle').classList.toggle('on', tool === 'parking');
  parking?.onToolChange(tool);
  updateHint();
}

ui.setTool = (tool) => setTool(tool);

// ---- パネル構築 -------------------------------------------------------------
function buildRoomChips() {
  const wrap = $('#room-types');
  wrap.innerHTML = '';
  for (const t of ROOM_TYPES) {
    const b = document.createElement('button');
    b.className = 'chip';
    b.dataset.id = t.id;
    b.innerHTML = `<span class="dot" style="background:${t.color}"></span>${t.name}`;
    b.addEventListener('click', () => {
      ui.roomType = t.id;
      ui.tool = 'room';
      setTool('room');
      markChips();
    });
    wrap.appendChild(b);
  }
}

function buildFurnitureChips() {
  fillFurnitureChips($('#furniture-types'), FURNITURE.filter((f) => !f.category));
  fillFurnitureChips($('#yard-types'), FURNITURE.filter((f) => f.category === 'yard'));
  fillFurnitureChips($('#planting-types'), FURNITURE.filter((f) => f.category === 'planting'));
}

function fillFurnitureChips(wrap, items) {
  wrap.innerHTML = '';
  for (const f of items) {
    const b = document.createElement('button');
    b.className = 'chip';
    b.dataset.id = f.id;
    b.innerHTML = `<span class="dot" style="background:${f.color}"></span>${f.name}`;
    b.addEventListener('click', () => {
      ui.furnitureId = f.id;
      ui.tool = 'furniture';
      setTool('furniture');
      markChips();
    });
    wrap.appendChild(b);
  }
}

function markChips() {
  document.querySelectorAll('#room-types .chip').forEach((b) =>
    b.classList.toggle('active', b.dataset.id === ui.roomType));
  document.querySelectorAll('#stair-types .chip').forEach((b) =>
    b.classList.toggle('active', b.dataset.id === ui.stairType));
  document.querySelectorAll('#opening-types .chip').forEach((b) =>
    b.classList.toggle('active', b.dataset.id === ui.openingId));
  document.querySelectorAll('#plumbing-types .chip').forEach((b) =>
    b.classList.toggle('active', b.dataset.id === ui.plumbingId));
  document.querySelectorAll('#furniture-types .chip, #planting-types .chip, #yard-types .chip').forEach((b) =>
    b.classList.toggle('active', b.dataset.id === ui.furnitureId));
  document.querySelectorAll('#exterior-types .chip').forEach((b) =>
    b.classList.toggle('active', b.dataset.id === ui.exteriorId));
}

function buildOpeningChips() {
  const wrap = $('#opening-types');
  wrap.innerHTML = '';
  for (const t of OPENING_TYPES) {
    const b = document.createElement('button');
    b.className = 'chip';
    b.dataset.id = t.id;
    b.textContent = t.name;
    b.addEventListener('click', () => {
      ui.openingId = t.id;
      ui.tool = 'opening';
      setTool('opening');
      markChips();
    });
    wrap.appendChild(b);
  }
}

function buildStairChips() {
  const wrap = $('#stair-types');
  wrap.innerHTML = '';
  for (const t of STAIR_TYPES) {
    const b = document.createElement('button');
    b.className = 'chip';
    b.dataset.id = t.id;
    b.innerHTML = `<span class="stair-icon">${t.icon}</span>${t.name}`;
    b.addEventListener('click', () => {
      ui.stairType = t.id;
      ui.tool = 'stair';
      setTool('stair');
      markChips();
    });
    wrap.appendChild(b);
  }
}

function buildPlumbingChips() {
  const wrap = $('#plumbing-types');
  wrap.innerHTML = '';
  for (const t of PLUMBING_TYPES) {
    const b = document.createElement('button');
    b.className = 'chip';
    b.dataset.id = t.id;
    b.innerHTML = `<span class="dot" style="background:${t.color}"></span>${t.name}`;
    b.addEventListener('click', () => {
      ui.plumbingId = t.id;
      const furnId = getPlumbingFurnitureId(t.id);
      if (furnId && getFurniture(furnId)) {
        ui.furnitureId = furnId;
        ui.tool = 'furniture';
        setTool('furniture');
      }
      markChips();
    });
    wrap.appendChild(b);
  }
}

function buildExteriorChips() {
  const wrap = $('#exterior-types');
  wrap.innerHTML = '';
  for (const t of EXTERIOR_TYPES) {
    const b = document.createElement('button');
    b.className = 'chip';
    b.dataset.id = t.id;
    b.innerHTML = `<span class="dot" style="background:${t.color}"></span>${t.name}`;
    b.addEventListener('click', () => {
      ui.exteriorId = t.id;
      markChips();
    });
    wrap.appendChild(b);
  }
}

function wireCollapsiblePanes() {
  document.querySelectorAll('.pane-fold').forEach((pane) => {
    const head = pane.querySelector('.pane-fold-head');
    if (!head || head.dataset.wired) return;
    head.dataset.wired = '1';
    head.addEventListener('click', () => {
      const collapsed = pane.classList.toggle('collapsed');
      head.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
    });
  });
}

// ---- プロパティ & 情報 ------------------------------------------------------
function refreshPanels() {
  syncEditorPlanName();
  markChips();
  buildProps();
  buildFloorInfo();
  syncSnapButtons();
  syncConstructionButtons();
  syncLowerFloorRefToggle();
  syncBgPanel();
  syncSitePanel();
  parking?.syncPanel();
  heightLimit?.syncPanel();
  $('#heightlimit-toggle').classList.toggle('on', $('#hl-enabled').checked);
  syncRoofPanel();
  if (ui.view === '2d') editor.draw();
  if (ui.view === '3d') viewer.rebuild();
}

// ---- 屋根（表示中の階） -------------------------------------------------------
function buildRoofTypeOptions() {
  const sel = $('#roof-type');
  if (!sel || sel.options.length) return;
  for (const t of ROOF_TYPES) {
    const o = document.createElement('option');
    o.value = t.id;
    o.textContent = t.name;
    sel.appendChild(o);
  }
}

/** 1 つの階の屋根の状況（寄棟にならない事情も含む）を短い文にする */
function floorRoofStatus(floor, plan, settings) {
  if (settings.type !== 'hip') return '陸屋根';
  const res = computeRoofRegions(M.floorWithStairCaps(plan, floor), M.getUpperFloor(plan, floor.id));
  const excluded = res.excludedCount ? `（斜めの壁の部屋 ${res.excludedCount} 件は平ら）` : '';
  if (!res.supported) {
    return res.reason === 'non-rectilinear-upper'
      ? '上の階に斜めの壁があるため、この階は寄棟にできない（平ら）'
      : `寄棟にできる部屋がない（すべて斜めの壁）ため平ら${excluded}`;
  }
  const visible = res.regions.filter((r) => r.visibleCells > 0).length;
  if (!visible) return (res.regions.length ? '上の階にすべて覆われている' : '屋根の対象の部屋がない') + excluded;
  return `寄棟 ${visible} か所${excluded}`;
}

/** 屋根パネルの説明: 建物全体の設定と、階ごとの状況一覧（屋根は上が空いた部分にだけ付くため、階により結果が違う） */
function roofStatusText(plan, settings) {
  const head = settings.type === 'hip'
    ? '寄棟は、階の部屋全体の形で作り、上の階がある部分はくり抜きます（上に何もない部分に屋根が付きます）。'
    : '陸屋根は、上に何もない部屋に平らな屋根板を作ります（半透明で、日射の影と遮蔽に使います）。';
  const lines = plan.floors
    .filter((f) => f.rooms?.length)
    .map((f) => `${f.id}: ${floorRoofStatus(f, plan, settings)}`);
  return `${head}\n${lines.join(' ／ ')}`;
}

function syncRoofPanel() {
  const typeSel = $('#roof-type');
  if (!typeSel) return;
  buildRoofTypeOptions();
  const plan = store.current();
  const s = normalizeRoofSettings(plan.roofSettings);
  typeSel.value = s.type;
  $('#roof-pitch').value = s.pitchSun;
  $('#roof-overhang').value = s.overhangMM;
  $('#roof-detail').hidden = s.type !== 'hip';
  $('#roof-floor-label').textContent = '屋根の設定（建物全体で共通）';
  $('#roof-note').textContent = roofStatusText(plan, s)
    + (s.type === 'hip' ? ` 勾配 ${s.pitchSun} 寸 ≒ ${pitchDeg(s.pitchSun).toFixed(1)}°` : '');
}

/** 屋根の設定は建物全体で 1 つ（plan.roofSettings）。階ごとに設定できるようにはしていない
 * （以前は階ごとに持たせていたが、変更した階にしか反映されず、他の階が古い設定のまま残る不具合があった）。 */
function updateRoofSetting(key, value) {
  store.update((plan) => {
    plan.roofSettings = normalizeRoofSettings({ ...normalizeRoofSettings(plan.roofSettings), [key]: value });
  });
}

// ---- 敷地 -------------------------------------------------------------------
function syncSitePanel() {
  const summary = $('#site-summary');
  if (!summary) return;
  const b = store.current()?.site?.boundary || [];
  const has = SITE.isValidSite(b);
  summary.textContent = has
    ? `敷地面積 ${SITE.siteAreaLabel(b)} ／ 周長 ${SITE.perimeterM(b).toFixed(2)}m ／ ${b.length}頂点`
    : '未設定';
  $('#site-actions').hidden = !has;
  $('#site-draw').textContent = has ? '敷地を描き直す' : '敷地を描く';
}

function startSiteDrawing() {
  if (ui.view !== '2d') setView('2d');
  ui.selection = null;
  setTool('site');
  refreshPanels();
}

// ---- 敷地写真（下絵） -------------------------------------------------------
let _bgPendingPxDist = 0;

function syncBgPanel() {
  const bg = store.current()?.site?.backgroundImage;
  const hasBg = !!(bg?.dataUrl);
  $('#bg-recalib').hidden = !hasBg;
  $('#bg-position').hidden = !hasBg || !M.isBackgroundImageScaled(bg);
  $('#bg-delete').hidden = !hasBg;
  $('#bg-orient').hidden = !hasBg || !M.isBackgroundImageScaled(bg);
  const azimuth = store.current()?.site?.azimuth || 0;
  $('#bg-north-status').textContent = ORI.azimuthLabel(azimuth);
  $('#sun-azimuth').value = Math.round(azimuth);
  if (hasBg && document.activeElement !== $('#bg-rotation')) {
    const r = ORI.normalizeDeg(bg.rotationDeg || 0);
    $('#bg-rotation').value = String(Math.round((r > 180 ? r - 360 : r) * 10) / 10);
  }
  updateHint();
  $('#bg-visible').closest('.row.check').hidden = !hasBg;
  $('#bg-opacity').closest('.row').hidden = !hasBg;
  if (hasBg) {
    $('#bg-visible').checked = bg.visible !== false;
    const opPct = Math.round((bg.opacity ?? 0.5) * 100);
    $('#bg-opacity').value = String(opPct);
    $('#bg-opacity-label').textContent = `${opPct}%`;
    const status = M.isBackgroundImageScaled(bg)
      ? `スケール ${bg.scaleMMperPx.toFixed(2)} mm/px · ${bg.naturalWidthPx}×${bg.naturalHeightPx}px`
      : '基準線を設定して実寸合わせしてください';
    $('#bg-status').textContent = status;
    editor._ensureBgImage(bg);
  } else {
    $('#bg-status').textContent = 'JPEG/PNG を読み込んで実寸合わせ';
  }
}

function readImageFileAsDataUrl(file, maxPx = 1600) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        let { width, height } = img;
        const scale = Math.min(1, maxPx / Math.max(width, height));
        if (scale < 1) {
          width = Math.round(width * scale);
          height = Math.round(height * scale);
          const c = document.createElement('canvas');
          c.width = width;
          c.height = height;
          const ctx = c.getContext('2d');
          ctx.drawImage(img, 0, 0, width, height);
          resolve({ dataUrl: c.toDataURL('image/jpeg', 0.88), width, height });
        } else {
          resolve({ dataUrl: reader.result, width, height });
        }
      };
      img.onerror = () => reject(new Error('画像の読み込みに失敗しました'));
      img.src = reader.result;
    };
    reader.onerror = () => reject(new Error('ファイルの読み込みに失敗しました'));
    reader.readAsDataURL(file);
  });
}

function showBgScaleModal(pxDist) {
  _bgPendingPxDist = pxDist;
  $('#bg-scale-px-info').textContent = `画面上の距離: ${pxDist.toFixed(1)} px`;
  $('#bg-scale-mm').value = '';
  $('#bg-scale-modal').hidden = false;
  $('#bg-scale-mm').focus();
}

function hideBgScaleModal() {
  $('#bg-scale-modal').hidden = true;
  _bgPendingPxDist = 0;
}

function showBgPosModal() {
  syncBgPosLabel();
  $('#bg-pos-modal').hidden = false;
  editor.draw();
}

function hideBgPosModal() {
  $('#bg-pos-modal').hidden = true;
  syncBgPanel();
  updateHint();
  editor.draw();
}

function syncBgPosLabel() {
  const bg = store.current()?.site?.backgroundImage;
  if (!bg) return;
  $('#bg-pos-offset').textContent =
    `X: ${Math.round(bg.offsetX ?? 0)} / Z: ${Math.round(bg.offsetZ ?? 0)} mm`;
}

ui.onBgCalibDone = async (pxDist) => {
  if (pxDist < 2) {
    await showAlert({ title: '基準線', message: '2点が近すぎます。もう一度設定してください。' });
    editor.startBgCalibration();
    updateHint();
    return;
  }
  showBgScaleModal(pxDist);
  updateHint();
};

function wireBgPanel() {
  $('#bg-load').addEventListener('click', () => $('#bg-file').click());

  $('#bg-file').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    try {
      const { dataUrl, width, height } = await readImageFileAsDataUrl(file);
      store.update((plan) => {
        plan.site.backgroundImage = {
          dataUrl,
          naturalWidthPx: width,
          naturalHeightPx: height,
          scaleMMperPx: null,
          offsetX: 0,
          offsetZ: 0,
          rotationDeg: 0,
          opacity: 0.5,
          visible: true,
        };
      });
      editor.invalidateBgImage();
      editor.startBgCalibration();
      editor.zoomFit();
      syncBgPanel();
      updateHint();
    } catch (err) {
      await showAlert({ title: '画像読込', message: err.message || '画像の読み込みに失敗しました' });
    }
  });

  $('#bg-recalib').addEventListener('click', () => {
    editor.startBgCalibration();
    updateHint();
  });

  $('#bg-position').addEventListener('click', () => showBgPosModal());

  $('#bg-align').addEventListener('click', () => {
    editor.startBgPick('align');
    updateHint();
  });
  $('#bg-north').addEventListener('click', () => {
    editor.startBgPick('north');
    updateHint();
  });
  // 回転角の直接入力（下絵の中心まわり。敷地と方位も一緒に回る）
  $('#bg-rotation').addEventListener('change', (e) => {
    const bg = store.current()?.site?.backgroundImage;
    const v = Number(e.target.value);
    if (!bg || Number.isNaN(v)) return;
    let delta = ORI.normalizeDeg(v - (bg.rotationDeg || 0));
    if (delta > 180) delta -= 360;
    editor.rotateSite(delta);
    e.target.blur();
  });

  $('#bg-delete').addEventListener('click', async () => {
    if (!store.current()?.site?.backgroundImage?.dataUrl) return;
    const ok = await showConfirm({
      title: '下絵を削除',
      message: '下絵を削除しますか？',
      okText: '削除',
      danger: true,
    });
    if (!ok) return;
    store.update((plan) => {
      plan.site.backgroundImage = null;
    });
    editor.cancelBgCalibration();
    editor.cancelBgPick();
    editor.invalidateBgImage();
    hideBgScaleModal();
    hideBgPosModal();
    syncBgPanel();
    updateHint();
    editor.draw();
  });

  $('#bg-visible').addEventListener('change', (e) => {
    store.update((plan) => {
      const bg = plan.site.backgroundImage;
      if (bg) bg.visible = e.target.checked;
    });
    editor.draw();
  });

  $('#bg-opacity').addEventListener('input', (e) => {
    const pct = Number(e.target.value);
    $('#bg-opacity-label').textContent = `${pct}%`;
    store.update((plan) => {
      const bg = plan.site.backgroundImage;
      if (bg) bg.opacity = pct / 100;
    });
    editor.draw();
  });

  $('#bg-scale-cancel').addEventListener('click', () => {
    hideBgScaleModal();
    editor.startBgCalibration();
    updateHint();
  });

  $('#bg-scale-ok').addEventListener('click', async () => {
    const mm = Number($('#bg-scale-mm').value);
    if (!mm || mm <= 0) {
      await showAlert({ title: '実寸入力', message: '0より大きい mm 数値を入力してください' });
      return;
    }
    const pxDist = _bgPendingPxDist;
    if (pxDist < 2) return;
    store.update((plan) => {
      const bg = plan.site.backgroundImage;
      if (!bg) return;
      bg.scaleMMperPx = mm / pxDist;
      bg.offsetX = 0;
      bg.offsetZ = 0;
    });
    editor.cancelBgCalibration();
    hideBgScaleModal();
    showBgPosModal();
    syncBgPanel();
  });

  $('#bg-scale-mm').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') $('#bg-scale-ok').click();
  });

  wireBgPosNudge();

  $('#bg-pos-ok').addEventListener('click', () => hideBgPosModal());
}

// ---- 下絵の位置調整：クリックで 1 歩、押しっぱなし／矢印キーで滑らかに移動 ----
const BG_NUDGE_STEP_MM = 100;        // クリック・キー 1 回の移動量
const BG_NUDGE_FINE_STEP_MM = 10;    // Alt/Option を押しながらの 1 回の移動量
const BG_NUDGE_HOLD_DELAY_MS = 300;  // これより長く押すと連続移動に切り替える
const BG_NUDGE_SPEED_START = 400;    // 連続移動の初速 (mm/s)
const BG_NUDGE_SPEED_MAX = 4000;     // 連続移動の最高速 (mm/s)
const BG_NUDGE_ACCEL_MS = 1500;      // 最高速に達するまでの時間
const BG_NUDGE_KEYS = {
  ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0],
};

function wireBgPosNudge() {
  // 押されている方向（ボタンとキーの両方）。key -> { dir, startedAt }
  const active = new Map();
  let raf = 0;
  let lastFrame = 0;
  let undoPushed = false; // 一度の押下（連続移動を含む）で取り消し履歴は 1 つだけ
  let dirty = false;      // 連続移動中は保存を止め、離したときにまとめて保存する
  let carry = [0, 0];     // 1mm 未満の端数
  let shift = false;
  let alt = false;

  const modalOpen = () => !$('#bg-pos-modal').hidden;

  const moveBy = (dx, dz) => {
    const bg = store.current()?.site?.backgroundImage;
    if (!bg || (!dx && !dz)) return;
    if (!undoPushed) {
      store.update(() => {}); // 押し始めの状態を取り消し履歴に積む
      undoPushed = true;
    }
    const cur = store.current()?.site?.backgroundImage;
    if (!cur) return;
    cur.offsetX = Math.round((cur.offsetX ?? 0) + dx);
    cur.offsetZ = Math.round((cur.offsetZ ?? 0) + dz);
    dirty = true;
    syncBgPosLabel();
    editor.draw();
  };

  const commit = () => {
    if (dirty) store.update(() => {}, { skipHistory: true }); // 保存＋各パネル更新
    dirty = false;
    undoPushed = false;
    carry = [0, 0];
  };

  const tick = (now) => {
    raf = 0;
    if (!active.size) return;
    const dt = Math.min(0.05, (now - lastFrame) / 1000);
    lastFrame = now;
    let vx = 0;
    let vz = 0;
    for (const { dir, startedAt } of active.values()) {
      const held = now - startedAt - BG_NUDGE_HOLD_DELAY_MS;
      if (held < 0) continue;
      const t = Math.min(1, held / BG_NUDGE_ACCEL_MS);
      let speed = BG_NUDGE_SPEED_START + (BG_NUDGE_SPEED_MAX - BG_NUDGE_SPEED_START) * t * t;
      if (shift) speed *= 3;
      if (alt) speed /= 10;
      vx += dir[0] * speed;
      vz += dir[1] * speed;
    }
    carry[0] += vx * dt;
    carry[1] += vz * dt;
    const dx = Math.trunc(carry[0]);
    const dz = Math.trunc(carry[1]);
    carry[0] -= dx;
    carry[1] -= dz;
    moveBy(dx, dz);
    raf = requestAnimationFrame(tick);
  };

  const press = (key, dir, e) => {
    if (active.has(key)) return;
    shift = !!e.shiftKey;
    alt = !!e.altKey;
    const step = alt ? BG_NUDGE_FINE_STEP_MM : BG_NUDGE_STEP_MM * (shift ? 10 : 1);
    moveBy(dir[0] * step, dir[1] * step); // 押した瞬間に 1 歩（従来のクリックと同じ）
    active.set(key, { dir, startedAt: performance.now() });
    if (!raf) {
      lastFrame = performance.now();
      raf = requestAnimationFrame(tick);
    }
  };

  const release = (key) => {
    if (!active.delete(key)) return;
    if (!active.size) {
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
      commit();
    }
  };

  const releaseAll = () => {
    for (const key of [...active.keys()]) release(key);
  };

  document.querySelectorAll('.bg-pos-btn').forEach((btn, i) => {
    const key = `btn${i}`;
    const dir = [Math.sign(Number(btn.dataset.dx)), Math.sign(Number(btn.dataset.dz))];
    btn.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      press(key, dir, e);
    });
    // キーボード操作（Tab で選んで Enter/Space）でも 1 歩動かす
    btn.addEventListener('click', (e) => {
      if (e.detail !== 0) return; // マウス・タッチは pointerdown で処理済み
      moveBy(dir[0] * BG_NUDGE_STEP_MM, dir[1] * BG_NUDGE_STEP_MM);
      commit();
    });
    btn.addEventListener('contextmenu', (e) => e.preventDefault());
  });

  window.addEventListener('keydown', (e) => {
    if (!modalOpen()) return;
    shift = e.shiftKey;
    alt = e.altKey;
    const dir = BG_NUDGE_KEYS[e.key];
    if (!dir) {
      if (e.key === 'Enter' || e.key === 'Escape') {
        e.preventDefault();
        releaseAll();
        hideBgPosModal();
      }
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    if (e.repeat) return; // OS のキーリピートは使わず、自前で滑らかに動かす
    press(e.key, dir, e);
  }, true);
  window.addEventListener('keyup', (e) => {
    shift = e.shiftKey;
    alt = e.altKey;
    if (BG_NUDGE_KEYS[e.key]) release(e.key);
  }, true);
  // ボタンの外で離しても止まるよう、離したのは window で拾う
  const releaseButtons = () => {
    for (const key of [...active.keys()]) if (key.startsWith('btn')) release(key);
  };
  window.addEventListener('pointerup', releaseButtons);
  window.addEventListener('pointercancel', releaseButtons);
  window.addEventListener('blur', releaseAll);
  $('#bg-pos-ok').addEventListener('pointerdown', releaseAll);
}

function updateFurnitureDimension(key, value) {
  const sel = ui.selection;
  if (!sel || sel.kind !== 'furniture') return;
  const min = key === 'dMM' ? 200 : 100;
  store.update((plan) => {
    const f = M.getFloor(plan, ui.floorId).furniture.find((x) => x.id === sel.id);
    if (f) f[key] = Math.max(min, Math.round(value));
  });
  editor.draw();
  if (ui.view === '3d') viewer.rebuild();
}

function updateFurnitureMountY(value) {
  const sel = ui.selection;
  if (!sel || sel.kind !== 'furniture') return;
  store.update((plan) => {
    const f = M.getFloor(plan, ui.floorId).furniture.find((x) => x.id === sel.id);
    if (f) f.y = Math.max(0, Math.round(value));
  });
  editor.draw();
  if (ui.view === '3d') viewer.rebuild();
}

/**
 * プロパティ欄を作り直す。入力欄に打ち込み中なら、作り直した後も同じ欄にフォーカスと打ち込み途中の文字を戻す
 * （数値の即時反映で欄が作り直されても、続けて入力できるように）
 */
function buildProps() {
  const body = $('#props-body');
  const active = document.activeElement;
  let restore = null;
  if (active?.tagName === 'INPUT' && body.contains(active)) {
    const row = active.closest('.prop-row');
    const label = row?.querySelector('label')?.textContent;
    if (label != null) restore = { label, value: active.value };
  }
  buildPropsContent();
  if (!restore) return;
  for (const row of body.querySelectorAll('.prop-row')) {
    if (row.querySelector('label')?.textContent !== restore.label) continue;
    const input = row.querySelector('input');
    if (input) { input.value = restore.value; input.focus(); }
    break;
  }
}

function buildPropsContent() {
  const body = $('#props-body');
  const sel = ui.selection;
  const floor = M.getFloor(store.current(), ui.floorId);
  body.innerHTML = '';

  if (!sel) {
    body.className = 'props-empty';
    body.textContent = '未選択（選択ツールで部屋・壁・家具・階段・追加壁をクリック）';
    return;
  }
  body.className = '';

  if (sel.kind === 'room') {
    const r = floor.rooms.find((x) => x.id === sel.id);
    if (!r) { body.textContent = '—'; return; }
    const areaM2 = M.polygonAreaM2(r.polygon);
    const tatami = store.current().meta.tatamiM2 || 1.62;

    // 名前
    body.appendChild(field('名前', inputText(r.name || '', (v) => {
      editor.applyToSelection((room) => { room.name = v; });
    })));

    // 種別
    const typeSel = document.createElement('select');
    for (const t of ROOM_TYPES) {
      const o = document.createElement('option');
      o.value = t.id; o.textContent = t.name;
      if (t.id === r.type) o.selected = true;
      typeSel.appendChild(o);
    }
    typeSel.addEventListener('change', () => {
      const t = getRoomType(typeSel.value);
      editor.applyToSelection((room) => { room.type = t.id; });
    });
    body.appendChild(field('種別', typeSel));

    // バルコニー：屋外側の手すり壁の高さ
    if (r.type === 'balcony') {
      const ceiling = M.floorCeilingMM(floor);
      const parapetInput = inputNumber(M.balconyParapetMM(r, ceiling), (v) => {
        editor.applyToSelection((room) => { room.parapetHeightMM = M.balconyParapetMM({ parapetHeightMM: v }, ceiling); });
      });
      parapetInput.min = String(M.MIN_BALCONY_PARAPET_MM);
      parapetInput.max = String(ceiling);
      parapetInput.step = '50';
      body.appendChild(field('手すりの高さ (mm)', parapetInput));
      body.appendChild(propNote('屋外側の壁の高さです。居室と共有する壁は天井高のままです。'));
    }

    // 床材
    const floorSel = document.createElement('select');
    const currentFlooring = flooringForRoom(r);
    for (const ft of FLOORING_TYPES) {
      const o = document.createElement('option');
      o.value = ft.id;
      o.textContent = ft.name;
      if (ft.id === currentFlooring.id) o.selected = true;
      floorSel.appendChild(o);
    }
    floorSel.addEventListener('change', () => {
      const id = floorSel.value;
      editor.applyToSelection((room) => { room.flooringId = id; });
    });
    body.appendChild(field('床材', floorSel));

    // ラベル表示
    body.appendChild(checkRow('ラベルを表示', r.labelVisible !== false, (on) => {
      editor.applyToSelection((room) => { room.labelVisible = on; });
    }));

    body.appendChild(readonlyRow('面積', M.formatAreaLabel(areaM2, tatami)));

    body.appendChild(deleteButton('この部屋を削除'));
  } else if (sel.kind === 'furniture') {
    const f = floor.furniture.find((x) => x.id === sel.id);
    if (!f) { body.textContent = '—'; return; }
    const cat = getFurniture(f.catalogId);

    body.appendChild(readonlyRow('種類', cat.name));
    body.appendChild(field('幅 (mm)', inputNumberLive(f.wMM, (v) => {
      updateFurnitureDimension('wMM', v);
    })));
    body.appendChild(field('奥行 (mm)', inputNumberLive(f.dMM, (v) => {
      updateFurnitureDimension('dMM', v);
    }, { min: 200 })));
    if (cat.fullHeight) {
      body.appendChild(readonlyRow('高さ', '床〜天井（天井高に追従）'));
    } else {
      body.appendChild(field('高さ (mm)', inputNumberLive(f.hMM, (v) => {
        updateFurnitureDimension('hMM', v);
      })));
    }

    if (isWallMountedFurniture(f)) {
      const mountY = f.y ?? cat?.yMM ?? 0;
      body.appendChild(field('取付高さ (mm)', inputNumberLive(mountY, (v) => {
        updateFurnitureMountY(v);
      }, { min: 0, max: 3500 })));
      body.appendChild(readonlyRow('備考', '床面から上吊り棚の下端までの高さ'));
    }

    // 回転
    const rotWrap = document.createElement('div');
    rotWrap.className = 'btn-row';
    const rl = document.createElement('button');
    rl.className = 'btn'; rl.textContent = '⟲ -90°';
    rl.addEventListener('click', () => editor.rotateSelectedFurniture(-90));
    const rr = document.createElement('button');
    rr.className = 'btn'; rr.textContent = '+90° ⟳';
    rr.addEventListener('click', () => editor.rotateSelectedFurniture(90));
    rotWrap.append(rl, rr);
    body.appendChild(field(`向き（${f.rotationDeg || 0}°）`, rotWrap));
    if (isFreeRotateFurniture(f)) {
      // 車・自転車・植栽・プールは好きな角度に置ける（緑の回転ハンドルのドラッグでも 1° 単位で回る）
      const fine = document.createElement('div');
      fine.className = 'btn-row';
      const fl = document.createElement('button');
      fl.className = 'btn'; fl.textContent = '⟲ -15°';
      fl.addEventListener('click', () => editor.rotateSelectedFurniture(-15));
      const fr = document.createElement('button');
      fr.className = 'btn'; fr.textContent = '+15° ⟳';
      fr.addEventListener('click', () => editor.rotateSelectedFurniture(15));
      fine.append(fl, fr);
      body.appendChild(field('細かく回す', fine));
      const deg = inputNumber(Math.round(f.rotationDeg || 0), (v) => editor.setSelectedFurnitureRotation(v));
      deg.step = '1'; deg.min = '0'; deg.max = '359';
      body.appendChild(field('角度 (°)', deg));
      body.appendChild(readonlyRow('ヒント', '緑の丸をドラッグで 1° 単位（直角に吸着、Shift で 15° 刻み）'));
    }

    // 色
    body.appendChild(field('色', inputColor(f.color || '#888888', (v) => {
      editor.applyToSelection((fr) => { fr.color = v; });
    })));

    body.appendChild(deleteButton('この家具を削除'));

  } else if (sel.kind === 'stair') {
    const s = (floor.stairs || []).find((x) => x.id === sel.id);
    if (!s) { body.textContent = '—'; return; }
    const def = getStairType(s.type);

    body.appendChild(readonlyRow('種類', def.name));
    body.appendChild(readonlyRow('サイズ', `W${s.widthMM}×D${s.depthMM}mm`));

    // 種別変更
    const typeSel = document.createElement('select');
    for (const t of STAIR_TYPES) {
      const o = document.createElement('option');
      o.value = t.id; o.textContent = `${t.icon} ${t.name}`;
      if (t.id === s.type) o.selected = true;
      typeSel.appendChild(o);
    }
    typeSel.addEventListener('change', () => {
      const newDef = getStairType(typeSel.value);
      editor.applyToSelection((stair) => {
        stair.type = newDef.id;
        stair.widthMM = newDef.defaultW;
        stair.depthMM = newDef.defaultD;
        Object.assign(stair, M.snapStairCenter(stair, stair, store.current().meta.snapDivisions || 2));
      });
    });
    body.appendChild(field('種別変更', typeSel));

    // 回転
    const rotWrap = document.createElement('div');
    rotWrap.className = 'btn-row';
    const rl = document.createElement('button');
    rl.className = 'btn'; rl.textContent = '⟲ -90°';
    rl.addEventListener('click', () => editor.rotateSelectedStair(-90));
    const rr = document.createElement('button');
    rr.className = 'btn'; rr.textContent = '+90° ⟳';
    rr.addEventListener('click', () => editor.rotateSelectedStair(90));
    rotWrap.append(rl, rr);
    body.appendChild(field(`向き（${s.rotationDeg || 0}°）`, rotWrap));

    if (stairCanMirror(s.type)) {
      const flip = document.createElement('button');
      flip.className = 'btn';
      flip.textContent = '左右反転';
      flip.addEventListener('click', () => editor.flipSelectedStair());
      const flipLabel = s.type === 'u_shape'
        ? `登り口（${s.mirror ? '右' : '左'}）`
        : s.type === 'u_winder' || s.type === 'u_open'
          ? `出入り口の側（${s.mirror ? '左' : '右'}）`
          : `曲がる向き（${!!s.mirror === (s.type === 'l_shape') ? '右' : '左'}）`; // L字階段は反転なしで左へ曲がる
      body.appendChild(field(flipLabel, flip));
    }

    body.appendChild(deleteButton('この階段を削除'));

  } else if (sel.kind === 'opening') {
    const op = (floor.openings || []).find((x) => x.id === sel.id);
    if (!op) { body.textContent = '—'; return; }
    const def = getOpeningType(op.type);
    const wall = M.findWall(floor, op.wallId);
    const wallLen = wall ? Math.round(Math.hypot(
      wall.end.x - wall.start.x, wall.end.z - wall.start.z,
    )) : 0;

    body.appendChild(readonlyRow('種類', def.name));
    if (wallLen > 0) body.appendChild(readonlyRow('壁長さ', `${wallLen}mm`));

    if (wall) {
      const ext = M.isExteriorWall(wall, floor, store.current());
      body.appendChild(readonlyRow('壁区分', ext ? '外壁' : '内壁（間仕切り）'));
      if (wall.partition) {
        const pick = document.createElement('button');
        pick.type = 'button';
        pick.className = 'btn wide';
        pick.textContent = 'この追加壁を選択';
        pick.addEventListener('click', () => editor.selectPartition(wall.id));
        body.appendChild(pick);
      }
      body.appendChild(field('壁厚 (mm)', inputNumber(wall.thicknessMM ?? 120, (v) => {
        store.update((plan) => {
          const fl = M.getFloor(plan, ui.floorId);
          const w = [...fl.walls, ...(fl.partitions || [])].find((x) => x.id === wall.id);
          if (w) w.thicknessMM = Math.max(50, Math.round(v));
        });
        editor.draw();
        if (ui.view === '3d') viewer.rebuild();
      })));
    }

    if (op.type === 'door') {
      // ドア：幅と開き方反転
      body.appendChild(field('幅 (mm)', inputNumber(op.widthMM, (v) => {
        editor.applyToSelection((o) => {
          o.widthMM = Math.max(100, v);
          if (wall) {
            const halfW = o.widthMM / 2;
            o.offsetMM = Math.max(halfW, Math.min(wallLen - halfW, o.offsetMM));
          }
        });
      })));
      const flipWrap = document.createElement('div');
      flipWrap.className = 'btn-row';
      const lr = document.createElement('button');
      lr.className = 'btn';
      lr.textContent = '左右反転';
      lr.addEventListener('click', () => editor.toggleDoorFlip('flipLR'));
      const ud = document.createElement('button');
      ud.className = 'btn';
      ud.textContent = '上下反転';
      ud.addEventListener('click', () => editor.toggleDoorFlip('flipUD'));
      flipWrap.append(lr, ud);
      body.appendChild(field('開き方', flipWrap));
    } else if (op.type === 'maguchi') {
      body.appendChild(field('幅 (mm)', inputNumber(op.widthMM, (v) => {
        editor.applyToSelection((o) => {
          o.widthMM = Math.max(100, v);
          if (wall) {
            const halfW = o.widthMM / 2;
            o.offsetMM = Math.max(halfW, Math.min(wallLen - halfW, o.offsetMM));
          }
        });
      })));
      body.appendChild(readonlyRow('高さ', '床〜天井（壁高さに追従）'));
    } else {
      // 窓・掃き出し窓：幅・腰高・開口高
      body.appendChild(field('幅 (mm)', inputNumber(op.widthMM, (v) => {
        editor.applyToSelection((o) => {
          o.widthMM = Math.max(100, v);
          if (wall) {
            const halfW = o.widthMM / 2;
            o.offsetMM = Math.max(halfW, Math.min(wallLen - halfW, o.offsetMM));
          }
        });
      })));
      body.appendChild(field('腰高 (mm)', inputNumber(op.sillMM, (v) => {
        editor.applyToSelection((o) => { o.sillMM = Math.max(0, v); });
      })));
      body.appendChild(field('開口高 (mm)', inputNumber(op.heightMM, (v) => {
        editor.applyToSelection((o) => { o.heightMM = Math.max(100, v); });
      })));
      if (op.type === 'hikite') {
        const flip = document.createElement('button');
        flip.className = 'btn';
        flip.textContent = '左右反転';
        flip.addEventListener('click', () => editor.flipSelectedHikite());
        body.appendChild(field(`戸の位置（${op.mirror ? '右' : '左'}）`, flip));
      }
      if (op.type === 'oreto1') {
        const flip = document.createElement('button');
        flip.className = 'btn';
        flip.textContent = '左右反転';
        flip.addEventListener('click', () => editor.flipSelectedHikite());
        body.appendChild(field(`吊り元（${op.mirror ? '右' : '左'}）`, flip));
      }
      if (op.type === 'oreto' || op.type === 'oreto1') {
        const flip = document.createElement('button');
        flip.className = 'btn';
        flip.textContent = '反転';
        flip.addEventListener('click', () => editor.flipSelectedFoldingSide());
        body.appendChild(field('開く向き', flip));
      }
    }
    body.appendChild(readonlyRow('壁中心からの距離', `${Math.round(op.offsetMM)}mm`));

    body.appendChild(deleteButton('この建具を削除'));
  } else if (sel.kind === 'partition') {
    const p = (floor.partitions || []).find((x) => x.id === sel.id);
    if (!p) { body.textContent = '—'; return; }
    const plan = store.current();
    const ceil = floor.ceilingHeightMM || 2400;

    body.appendChild(readonlyRow('種類', '壁（追加）'));
    body.appendChild(readonlyRow('高さ', `${ceil}mm（階の天井高に追従）`));

    body.appendChild(field('長さ (mm)', inputNumber(p.lengthMM, (v) => {
      editor.applyToSelection((pt, fl) => {
        M.setPartitionLength(fl, pt, Math.max(M.P_MM / 2, M.snap(v, plan.meta.snapDivisions || 2)));
      });
    })));

    body.appendChild(field('壁厚 (mm)', inputNumber(p.thicknessMM ?? 120, (v) => {
      editor.applyToSelection((pt) => {
        pt.thicknessMM = Math.max(50, Math.round(v));
      });
    })));

    const rotWrap = document.createElement('div');
    rotWrap.className = 'btn-row';
    const rl = document.createElement('button');
    rl.className = 'btn'; rl.textContent = '⟲ -45°';
    rl.addEventListener('click', () => editor.rotateSelectedPartition(-45));
    const rr = document.createElement('button');
    rr.className = 'btn'; rr.textContent = '+45° ⟳';
    rr.addEventListener('click', () => editor.rotateSelectedPartition(45));
    rotWrap.append(rl, rr);
    body.appendChild(field(`向き（${p.rotationDeg || 0}°）`, rotWrap));

    body.appendChild(deleteButton('この壁を削除'));
  } else if (sel.kind === 'site') {
    const b = store.current().site?.boundary || [];
    if (!SITE.isValidSite(b)) { body.textContent = '—'; return; }
    body.appendChild(readonlyRow('種類', '敷地'));
    body.appendChild(readonlyRow('面積', SITE.siteAreaLabel(b)));
    body.appendChild(readonlyRow('周長', `${SITE.perimeterM(b).toFixed(2)}m`));
    if (SITE.hasSelfIntersection(b)) body.appendChild(readonlyRow('注意', '辺が交差しています'));
    b.forEach((_, i) => {
      const j = (i + 1) % b.length;
      body.appendChild(field(`辺${i + 1}（頂点${i + 1}→${j + 1}） mm`,
        inputNumber(Math.round(SITE.edgeLengthMM(b, i)), (v) => editor.setSiteEdgeLength(i, v))));
    });
    body.appendChild(propNote(`内角: ${b.map((_, i) => `${i + 1}: ${SITE.interiorAngleDeg(b, i).toFixed(1)}°`).join(' / ')}`));
    body.appendChild(propNote('辺の長さを変えると、その辺の終点の頂点が辺に沿って動きます（次の辺の長さ・角度が変わります）。頂点は図上でドラッグ、右クリックで追加・削除できます。'));
    body.appendChild(deleteButton('敷地を削除'));
  } else if (sel.kind === 'group') {
    body.appendChild(readonlyRow('選択', `${sel.items.length} 個選択中`));
    const labels = { room: '部屋', furniture: '家具', stair: '階段', partition: '追加壁' };
    for (const [kind, label] of Object.entries(labels)) {
      const n = sel.items.filter((it) => it.kind === kind).length;
      if (n) body.appendChild(readonlyRow(label, `${n} 個`));
    }
    body.appendChild(readonlyRow('移動', '選択したものをドラッグ'));
    body.appendChild(deleteButton('選択したものを削除'));

  } else if (sel.kind === 'wall') {
    const keys = sel.edgeKeys || [];
    const walls = floor.walls.filter((w) => keys.includes(M.wallEdgeKeyFromWall(w)));
    if (!walls.length) { body.textContent = '—'; return; }

    const countLabel = keys.length > 1 ? `${keys.length} 本選択中` : '1 本選択中';
    body.appendChild(readonlyRow('選択', countLabel));

    const sample = walls[0];
    const lenMM = Math.round(Math.hypot(
      sample.end.x - sample.start.x, sample.end.z - sample.start.z,
    ));
    body.appendChild(readonlyRow('長さ', `${lenMM}mm`));

    const plan = store.current();
    const ext = M.isExteriorWall(sample, floor, plan);
    body.appendChild(readonlyRow('壁区分', ext ? '外壁' : '内壁（間仕切り）'));

    const shared = keys.some((key) =>
      floor.walls.filter((w) => M.wallEdgeKeyFromWall(w) === key).length > 1,
    );
    if (shared) body.appendChild(readonlyRow('備考', '両側の部屋に共有する壁'));

    body.appendChild(field('壁厚 (mm)', inputNumber(sample.thicknessMM ?? 120, (v) => {
      const t = Math.max(50, Math.round(v));
      store.update((draft) => {
        const fl = M.getFloor(draft, ui.floorId);
        for (const key of keys) {
          for (const w of fl.walls) {
            if (M.wallEdgeKeyFromWall(w) === key) w.thicknessMM = t;
          }
        }
      });
      editor.draw();
      if (ui.view === '3d') viewer.rebuild();
    })));

    body.appendChild(deleteButton(keys.length > 1 ? '選択した壁を削除' : 'この壁を削除'));
  }
}

function field(label, el) {
  const row = document.createElement('div');
  row.className = 'prop-row';
  const l = document.createElement('label');
  l.textContent = label;
  row.append(l, el);
  return row;
}
function readonlyRow(label, value) {
  const row = document.createElement('div');
  row.className = 'prop-row';
  const l = document.createElement('label'); l.textContent = label;
  const v = document.createElement('span'); v.className = 'prop-val'; v.textContent = value;
  row.append(l, v);
  return row;
}
function inputText(value, onChange) {
  const i = document.createElement('input');
  i.type = 'text'; i.value = value;
  i.addEventListener('change', () => onChange(i.value));
  return i;
}
function inputNumber(value, onChange) {
  const i = document.createElement('input');
  i.type = 'number'; i.value = value; i.step = '10'; i.min = '0';
  i.addEventListener('change', () => { const v = Number(i.value); if (!Number.isNaN(v)) onChange(v); });
  return i;
}
function inputNumberLive(value, onChange, { min = 100, max = null } = {}) {
  const i = document.createElement('input');
  i.type = 'number'; i.value = value; i.step = '10'; i.min = String(min);
  if (max != null) i.max = String(max);
  const inRange = (v) => v >= min && (max == null || v <= max);
  // 打ち込み途中（空欄や「7」「75」など最小値未満）は反映せず、範囲内になった時だけ即時反映する
  i.addEventListener('input', () => {
    if (i.value === '') return;
    const v = Number(i.value);
    if (!Number.isNaN(v) && inRange(v)) onChange(v);
  });
  // 確定時（Enter・フォーカスを外した時）は範囲に収めて反映。空欄なら元の値に戻す
  i.addEventListener('change', () => {
    const v = Number(i.value);
    if (i.value === '' || Number.isNaN(v)) { i.value = value; return; }
    onChange(Math.min(max ?? Infinity, Math.max(min, v)));
  });
  return i;
}
function inputColor(value, onChange) {
  const i = document.createElement('input');
  i.type = 'color'; i.value = value;
  i.addEventListener('input', () => onChange(i.value));
  return i;
}
function checkRow(label, checked, onChange) {
  const row = document.createElement('label');
  row.className = 'row check';
  const i = document.createElement('input');
  i.type = 'checkbox'; i.checked = checked;
  i.addEventListener('change', () => onChange(i.checked));
  const s = document.createElement('span'); s.textContent = label;
  row.append(i, s);
  return row;
}
/** プロパティ欄の補足文（長文でも読みやすいよう小さく表示） */
function propNote(text) {
  const p = document.createElement('p');
  p.className = 'pane-hint';
  p.textContent = text;
  return p;
}
function deleteButton(label) {
  const b = document.createElement('button');
  b.className = 'btn danger wide';
  b.textContent = label;
  b.addEventListener('click', () => editor.deleteSelection());
  return b;
}

// 階のコピー。プランを切り替えても残す（ページを読み込み直すと消える）
let floorClip = null;

function copyFloor() {
  const plan = store.current();
  const floor = M.getFloor(plan, ui.floorId);
  if (!M.hasFloorContents(floor)) {
    showAlert({ message: `${floor.id} には、コピーするものがありません。` });
    return;
  }
  floorClip = { label: `「${plan.meta.name}」の ${floor.id}`, data: M.copyFloorContents(floor) };
  buildFloorInfo();
}

async function pasteFloor() {
  if (!floorClip) return;
  const floor = M.getFloor(store.current(), ui.floorId);
  if (M.hasFloorContents(floor)) {
    const ok = await showConfirm({
      title: 'この階に貼り付け',
      message: `${floor.id} の今の内容を、${floorClip.label} で置き換えます。「元に戻す」（⌘Z / Ctrl+Z）で戻せます。`,
      okText: '置き換える',
      danger: true,
    });
    if (!ok) return;
  }
  let items = [];
  setTool('select');
  ui.selection = null;
  store.update((plan) => { items = M.pasteFloorContents(plan, ui.floorId, floorClip.data); });
  // まとめて選んだ状態にして、そのままドラッグで位置を合わせられるようにする
  closeFloatingPanels();
  ui.selection = items.length > 1 ? { kind: 'group', items } : items[0] || null;
  refreshPanels();
  editor.draw();
}

function buildFloorInfo() {
  const el = $('#floor-info');
  $('#floor-paste').disabled = !floorClip;
  $('#floor-clip-note').textContent = floorClip
    ? `コピー中：${floorClip.label}。貼り付け先のプランと階を開いて「この階に貼り付け」を押してください。`
    : 'コピーした階は、別のプランを開いて貼り付けられます。敷地と下絵は変わりません。';
  const plan = store.current();
  const floor = M.getFloor(plan, ui.floorId);
  const tatami = plan.meta.tatamiM2 || 1.62;
  let total = 0;
  for (const r of floor.rooms) total += M.polygonAreaM2(r.polygon);
  el.innerHTML = `
    <div><span>フロア</span><b>${floor.id}（天井 ${floor.ceilingHeightMM}mm）</b></div>
    <div><span>部屋数</span><b>${floor.rooms.length}</b></div>
    <div><span>家具数</span><b>${floor.furniture.length}</b></div>
    <div><span>階段数</span><b>${(floor.stairs || []).length}</b></div>
    <div><span>建具数</span><b>${(floor.openings || []).length}</b></div>
    <div><span>追加壁</span><b>${(floor.partitions || []).length}</b></div>
    <div><span>床面積合計</span><b>${M.formatAreaLabel(total, tatami)}</b></div>
    ${SITE.isValidSite(plan.site?.boundary) ? `<div><span>敷地面積</span><b>${SITE.siteAreaLabel(plan.site.boundary)}</b></div>` : ''}
  `;
}

function syncLowerFloorRefToggle() {
  const row = $('#lower-floor-ref-row');
  const el = $('#lower-floor-ref-toggle');
  if (!row || !el) return;
  const plan = store.current();
  const cur = M.getFloor(plan, ui.floorId);
  const hasLower = plan.floors.some((f) => f.level === cur.level - 1);
  row.hidden = !hasLower;
  el.checked = !!ui.showLowerFloorRef;
}

function syncSnapButtons() {
  const div = store.current().meta.snapDivisions || 2;
  document.querySelectorAll('#snap-group .seg-btn').forEach((b) =>
    b.classList.toggle('active', Number(b.dataset.snap) === div));
  const dimEl = $('#dim-toggle');
  if (dimEl) dimEl.checked = !!ui.showDimensions;
  const magnetEl = $('#furniture-magnet-toggle');
  if (magnetEl) magnetEl.checked = ui.furnitureWallMagnet !== false;
}

function syncConstructionButtons() {
  const method = M.getConstructionMethod(store.current());
  document.querySelectorAll('#construction-group .seg-btn').forEach((b) =>
    b.classList.toggle('active', b.dataset.method === method));
}

function reconcileSelection(sel) {
  if (!sel) return null;
  const floor = M.getFloor(store.current(), ui.floorId);
  if (sel.kind === 'group') {
    const exists = (it) => (it.kind === 'room' ? floor.rooms
      : it.kind === 'furniture' ? floor.furniture
        : it.kind === 'stair' ? (floor.stairs || [])
          : (floor.partitions || [])).some((o) => o.id === it.id);
    const items = sel.items.filter(exists);
    return items.length ? { ...sel, items } : null;
  }
  if (sel.kind === 'room') {
    return floor.rooms.some((r) => r.id === sel.id) ? sel : null;
  }
  if (sel.kind === 'furniture') {
    return floor.furniture.some((f) => f.id === sel.id) ? sel : null;
  }
  if (sel.kind === 'stair') {
    return (floor.stairs || []).some((s) => s.id === sel.id) ? sel : null;
  }
  if (sel.kind === 'opening') {
    return (floor.openings || []).some((o) => o.id === sel.id) ? sel : null;
  }
  if (sel.kind === 'partition') {
    return (floor.partitions || []).some((p) => p.id === sel.id) ? sel : null;
  }
  if (sel.kind === 'site') {
    return SITE.isValidSite(store.current()?.site?.boundary) ? sel : null;
  }
  if (sel.kind === 'wall') {
    const valid = (sel.edgeKeys || []).filter((key) =>
      (floor.walls || []).some((w) =>
        M.wallEdgeKeyFromWall(w) === key && !M.isWallEdgeRemoved(floor, w),
      ),
    );
    return valid.length ? { kind: 'wall', edgeKeys: valid } : null;
  }
  return null;
}

function afterHistoryChange() {
  ui.selection = reconcileSelection(ui.selection);
  refreshPanels();
  recomputeDaylight();
  if (ui.view === '2d') editor.draw();
  if (ui.view === '3d') viewer.rebuild();
}

function isEditorTypingTarget(e) {
  const tag = e.target?.tagName || '';
  return /^(INPUT|SELECT|TEXTAREA)$/.test(tag) || e.target?.isContentEditable;
}

function updateHint() {
  const hint = $('#hint');
  // 「説明」を外していても、下絵の点を指定している間は手順を出す
  hint.classList.toggle('off', !ui.showGuide && !ui.bgCalib && !ui.bgPick);
  if (ui.view === '3d') {
    hint.textContent = ui.interiorMode
      ? '内観: 左ドラッグで視点 · W S・↑↓で前後 · A Dで横歩き · ← →で向きを変える · 右上間取りクリックでワープ · 左下で階切替'
      : ui.view3dAllFloors
        ? '全階表示中。フロア切替または全階表示ボタンで現在階のみに戻せます。内観モードで玄関前から家に入れます。ドラッグで回転 / ホイールでズーム'
        : `${ui.floorId} のみ表示中。全階表示ボタンですべての階を積み上げ表示。内観モードで室内を歩けます。ドラッグで回転 / ホイールでズーム`;
    return;
  }
  if (ui.tool === 'parking' && parking) {
    hint.textContent = parking.hintText();
    return;
  }
  if (ui.bgCalib) {
    hint.textContent = '基準線モード：寸法のわかる2点を下絵上でクリックしてください';
    return;
  }
  if (ui.bgPick === 'align') {
    hint.textContent = '水平合わせ：水平（または垂直）にしたい線を2点でクリック → 下絵・敷地・方位が一緒に回ります。右クリック/Esc で中止';
    return;
  }
  if (ui.bgPick === 'north') {
    hint.textContent = '北の指定：下絵の方位記号を 根元 → 先端（北）の順にクリック。右クリック/Esc で中止';
    return;
  }
  const map = {
    select: '選択：Shift+クリックか、部屋を丸ごと囲む範囲ドラッグで部屋・家具などを複数選択し、ドラッグでまとめて移動。壁クリックで壁選択（Shift+クリックで複数 / ドラッグで範囲選択）。Delete で削除。部屋：辺ドラッグでサイズ変更、辺右クリック→頂点追加、橙頂点右クリック→削除。Shift+壁クリックで部屋選択中も壁選択可。階段・ドアは緑丸で90°回転。追加壁は両端の四角で長さを伸縮 / 緑丸で45°刻みの回転 / ドラッグで移動 / R で45°回転。敷地は枠線をクリックで選択（中央の丸ドラッグで全体を移動・頂点ドラッグ・右クリックで頂点の追加/削除）',
    site: '敷地作図：下絵に沿って頂点を順にクリック → Enter または始点クリック（ダブルクリックでも可）で確定。Shift で 45° 刻み・右クリック/Backspace で直前の点を取り消し・Esc で中止。確定後は右のプロパティで辺の長さを数値で修正できます',
    room: 'ドラッグで部屋を矩形作成（スナップ適用）。完了後は自動で選択モードへ',
    furniture: 'クリックで家具を配置。完了後は自動で選択モードへ',
    stair: 'クリックで階段を配置。完了後は自動で選択モードへ。辺ドラッグでサイズ変更 / 緑丸ドラッグで90°回転',
    opening: '壁をクリックで建具を配置。「壁」選択時はクリックで1Pの追加壁を配置（間口上クリックで壁を復元）。ドア選択時は緑丸ドラッグで90°刻みの開き方向変更。右クリック→操作メニュー',
    pan: 'ドラッグで画面操作。ホイールでズーム',
  };
  hint.textContent = map[ui.tool] || '';
}

// ---- 日射シミュレーション（フェーズB） -------------------------------------
function buildSunStatics() {
  const seasons = $('#sun-seasons');
  seasons.innerHTML = '';
  for (const m of SEASON_MARKERS) {
    const b = document.createElement('button');
    b.textContent = m.label;
    b.title = `${m.label} に移動`;
    b.addEventListener('click', () => {
      ui.sun.doy = m.doy;
      $('#sun-date').value = m.doy;
      onSunDateChange();
    });
    seasons.appendChild(b);
  }
  const ticks = $('#sun-date-ticks');
  ticks.innerHTML = '';
  for (const m of SEASON_MARKERS) {
    const o = document.createElement('option');
    o.value = String(m.doy);
    o.label = m.label;
    ticks.appendChild(o);
  }
}

function updateSunLabels() {
  $('#sun-date-label').textContent = formatMonthDay(ui.sun.doy);
  $('#sun-hour-label').textContent = `${ui.sun.hour}:00`;
}

function updateSunInfo() {
  const plan = store.current();
  const pos = getSunPosition(dateFromDayOfYear(ui.sun.doy), ui.sun.hour, plan.meta.lat, plan.meta.lng);
  const el = $('#sun-info');
  if (pos.altitudeDeg <= 0) {
    el.classList.add('night');
    el.textContent = `日没（太陽は地平線下） ${ui.sun.hour}:00`;
  } else {
    el.classList.remove('night');
    el.textContent = `方位 ${Math.round(pos.azimuthDeg)}° / 高度 ${Math.round(pos.altitudeDeg)}°`;
  }
}

function syncSunPanel() {
  const plan = store.current();
  $('#sun-date').value = ui.sun.doy;
  $('#sun-hour').value = ui.sun.hour;
  updateSunLabels();
  $('#sun-azimuth').value = Math.round(plan.site.azimuth || 0);
  $('#sun-lat').value = plan.meta.lat ?? '';
  $('#sun-lng').value = plan.meta.lng ?? '';
}

// 各部屋の直射日照時間を再計算（部屋ラベルに反映）
function recomputeDaylight() {
  try {
    ui.daylight = viewer.computeDaylight(ui.sun.doy);
  } catch (err) {
    console.warn('日照計算に失敗', err);
    ui.daylight = {};
  }
  if (ui.view === '2d') editor.draw();
}

function onSunDateChange() {
  updateSunLabels();
  if (ui.view === '3d') viewer.updateSun(ui.sun.doy, ui.sun.hour);
  updateSunInfo();
  recomputeDaylight();
}
function onSunHourChange() {
  updateSunLabels();
  if (ui.view === '3d') viewer.updateSun(ui.sun.doy, ui.sun.hour);
  updateSunInfo();
}

function startSunAnimation() {
  ui.sun.playing = true;
  const btn = $('#sun-play');
  btn.classList.add('playing');
  btn.textContent = '⏸ 停止';
  // 1秒で1時間進む
  sunTimer = setInterval(() => {
    ui.sun.hour = (ui.sun.hour + 1) % 24;
    $('#sun-hour').value = ui.sun.hour;
    onSunHourChange();
  }, 1000);
}
function stopSunAnimation() {
  ui.sun.playing = false;
  if (sunTimer) { clearInterval(sunTimer); sunTimer = null; }
  const btn = $('#sun-play');
  if (btn) { btn.classList.remove('playing'); btn.textContent = '▶ 再生'; }
}

function wireSunPanel() {
  $('#sun-date').addEventListener('input', (e) => { ui.sun.doy = Number(e.target.value); onSunDateChange(); });
  $('#sun-hour').addEventListener('input', (e) => { ui.sun.hour = Number(e.target.value); onSunHourChange(); });
  $('#sun-play').addEventListener('click', () => { ui.sun.playing ? stopSunAnimation() : startSunAnimation(); });
  $('#sun-azimuth').addEventListener('change', (e) => {
    const v = ((Number(e.target.value) % 360) + 360) % 360;
    store.update((plan) => { plan.site.azimuth = v; });
  });
  $('#sun-lat').addEventListener('change', (e) => {
    const v = Number(e.target.value);
    if (!Number.isNaN(v)) store.update((plan) => { plan.meta.lat = v; });
  });
  $('#sun-lng').addEventListener('change', (e) => {
    const v = Number(e.target.value);
    if (!Number.isNaN(v)) store.update((plan) => { plan.meta.lng = v; });
  });
}

// ---- イベント配線 -----------------------------------------------------------
function wireEvents() {
  document.querySelectorAll('#view-toggle .seg-btn').forEach((b) =>
    b.addEventListener('click', () => {
      // 2D から 3D に切り替えたときは、見ていた階にかかわらず、まず全階表示から始める
      if (b.dataset.view === '3d' && ui.view !== '3d') ui.view3dAllFloors = true;
      setView(b.dataset.view);
    }));
  document.querySelectorAll('#floor-tabs .seg-btn').forEach((b) =>
    b.addEventListener('click', () => setFloor(b.dataset.floor)));
  $('#view3d-all-floors').addEventListener('click', () => {
    setView3dAllFloors(!ui.view3dAllFloors);
  });
  $('#interior-mode-toggle').addEventListener('click', () => {
    setInteriorMode(!ui.interiorMode);
  });
  $('#site-draw').addEventListener('click', () => startSiteDrawing());
  buildRoofTypeOptions();
  $('#roof-type').addEventListener('change', (e) => updateRoofSetting('type', e.target.value));
  $('#roof-pitch').addEventListener('change', (e) => updateRoofSetting('pitchSun', e.target.value));
  $('#roof-overhang').addEventListener('change', (e) => updateRoofSetting('overhangMM', e.target.value));
  $('#roof-toggle').addEventListener('click', () => {
    ui.showRoof = !ui.showRoof;
    syncRoofToggle();
    if (ui.view === '3d') viewer.rebuild();
  });
  $('#site-select').addEventListener('click', () => {
    setTool('select');
    editor.selectSite();
  });
  $('#site-clear').addEventListener('click', () => editor.deleteSite());
  document.querySelectorAll('#tool-group .seg-btn').forEach((b) =>
    b.addEventListener('click', () => setTool(b.dataset.tool)));

  document.querySelectorAll('#snap-group .seg-btn').forEach((b) =>
    b.addEventListener('click', () => {
      const div = Number(b.dataset.snap);
      store.update((plan) => { plan.meta.snapDivisions = div; });
    }));

  document.querySelectorAll('#construction-group .seg-btn').forEach((b) =>
    b.addEventListener('click', async () => {
      const method = b.dataset.method;
      const current = M.getConstructionMethod(store.current());
      if (method === current) return;

      const applyAll = await showConfirm({
        title: '構造モードの変更',
        message: '構造モードを変更します。すべての壁の厚みに新しいプリセット値を適用しますか？',
        okText: 'はい、適用する',
        cancelText: 'いいえ、モードのみ変更',
      });

      store.update((plan) => {
        plan.meta.constructionMethod = method;
        if (applyAll) M.applyConstructionWallThickness(plan);
      });
      syncConstructionButtons();
      editor.draw();
      if (ui.view === '3d') viewer.rebuild();
      refreshPanels();
    }));

  $('#grid-toggle').addEventListener('change', (e) => {
    ui.showGrid = e.target.checked;
    editor.draw();
  });

  $('#dim-toggle').addEventListener('change', (e) => {
    ui.showDimensions = e.target.checked;
    editor.draw();
  });

  // ラベルの表示設定（この端末に覚えておく）
  const LABEL_PREFS_KEY = 'myhome-clone:labelPrefs';
  const labelToggles = [
    ['#room-area-toggle', 'showRoomArea'],
    ['#room-daylight-toggle', 'showRoomDaylight'],
    ['#furniture-name-toggle', 'showFurnitureNames'],
    ['#room-label-front-toggle', 'roomLabelsOnTop'],
    ['#guide-toggle', 'showGuide'],
  ];
  try {
    const saved = JSON.parse(localStorage.getItem(LABEL_PREFS_KEY) || '{}');
    for (const [, key] of labelToggles) if (typeof saved[key] === 'boolean') ui[key] = saved[key];
  } catch { /* 読めなければ既定値のまま */ }
  for (const [sel, key] of labelToggles) {
    const el = $(sel);
    el.checked = ui[key];
    el.addEventListener('change', (e) => {
      ui[key] = e.target.checked;
      try {
        localStorage.setItem(LABEL_PREFS_KEY, JSON.stringify(Object.fromEntries(labelToggles.map(([, k]) => [k, ui[k]]))));
      } catch { /* 保存できなくても表示は切り替える */ }
      updateHint();
      editor.draw();
    });
  }

  $('#furniture-magnet-toggle').addEventListener('change', (e) => {
    ui.furnitureWallMagnet = e.target.checked;
    editor.draw();
  });

  $('#lower-floor-ref-toggle').addEventListener('change', (e) => {
    ui.showLowerFloorRef = e.target.checked;
    editor.draw();
  });

  $('#zoom-fit').addEventListener('click', () => {
    if (ui.view === '2d') editor.zoomFit();
    else if (!ui.interiorMode) viewer.resetView();
  });

  $('#back-to-list').addEventListener('click', () => returnToPlanList());

  // JSON 入出力
  $('#reload-app').addEventListener('click', reloadApp);
  $('#reload-app-list').addEventListener('click', reloadApp);
  $('#json-export').addEventListener('click', () => store.exportCurrentJSON());
  $('#json-import').addEventListener('click', () => $('#json-file').click());
  $('#json-file').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    try {
      const text = await file.text();
      const obj = JSON.parse(text);
      store.importJSON(obj);
      openPlanEditor(store.currentId);
    } catch (err) {
      await showAlert({ title: 'JSON読込', message: 'JSON の読み込みに失敗しました: ' + err.message });
    }
    e.target.value = '';
  });

  // リサイズ（編集画面が非表示のときはスキップ — 0px で上書きされるのを防ぐ）
  window.addEventListener('resize', () => {
    if (screen !== 'editor' || ui.view !== '2d') return;
    editor.resize();
  });

  // 編集ショートカット（⌘/Ctrl+C V Z）
  window.addEventListener('keydown', (e) => {
    if (screen !== 'editor' || isEditorTypingTarget(e)) return;
    const mod = e.metaKey || e.ctrlKey;
    if (!mod) return;

    const key = e.key.toLowerCase();
    if (key === 'z') {
      e.preventDefault();
      if (e.shiftKey) {
        if (store.redo()) afterHistoryChange();
      } else if (store.undo()) {
        afterHistoryChange();
      }
      return;
    }
    if (key === 'y') {
      e.preventDefault();
      if (store.redo()) afterHistoryChange();
      return;
    }
    if (ui.view !== '2d' || !editor.active) return;
    if (key === 'c') {
      if (editor.copySelection()) e.preventDefault();
    } else if (key === 'v') {
      if (editor.pasteSelection()) e.preventDefault();
    }
  });
}

function afterPlanChange() {
  store.loadPlanImages(); // 下絵は一覧では使わないので、編集画面で開くときに読む
  ui.selection = null;
  ui.floorId = '1F';
  ui.bgCalib = false;
  openDrawer(null);
  editor.cancelBgPick();
  editor.invalidateBgImage();
  setFloor('1F');
  viewer._fitted = false;
  refreshPanels();
  syncSunPanel();
  recomputeDaylight();
}

// ---- store 購読: データ変更時に各所を更新 ----------------------------------
store.subscribe(() => {
  if (screen === 'editor') {
    refreshPanels();
    recomputeDaylight();
    if (ui.view === '3d') updateSunInfo();
  }
});

// ---- 起動 -------------------------------------------------------------------
function boot() {
  buildRoomChips();
  buildStairChips();
  buildOpeningChips();
  buildPlumbingChips();
  buildFurnitureChips();
  buildExteriorChips();
  wireCollapsiblePanes();
  buildSunStatics();
  wireEvents();
  wireSunPanel();
  wireBgPanel();
  wireFloatingPanels();

  planList = new PlanList(store, {
    onOpen: (id) => openPlanEditor(id),
  });

  store.isEditingCurrent = () => screen === 'editor';

  const saveErrorBanner = $('#save-error-banner');
  saveErrorBanner.hidden = !store.saveError;
  store.onSaveErrorChange = (err) => { saveErrorBanner.hidden = !err; };
  $('#save-error-export').addEventListener('click', () => store.exportCurrentJSON());

  setTool('select');
  setFloor('1F');
  setView('2d');
  markChips();
  if (!reopenAfterReload()) showPlanList();
}

boot();
