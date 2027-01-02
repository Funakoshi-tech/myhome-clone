// viewer3d.js
// Three.js の 3D 描画。壁の立ち上げ・床・家具・カメラ。
// store の同じデータを読むだけ。内部単位 mm → Three.js は m（÷1000）で扱う。

import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { OBJLoader } from 'three/addons/loaders/OBJLoader.js';
import { MTLLoader } from 'three/addons/loaders/MTLLoader.js';
import * as M from './model.js';
import * as SITE from './sitePolygon.js';
import { computeHipRoof, faceVertices3D } from './roofModel.js';
import { normalizeRoofSettings } from './roofSettings.js';
import { getRoomType, getFurniture, openingHasGlass, openingMullionCount, isFoldingDoor, flooringForRoom, STAIR_TREADS, lShapeTreadSplit } from './catalog.js';
import { tintVehicleBody, vehicleBodyColor } from './vehicleTint.js';
import { buildBicycle3d } from './bicycleModel3d.js';
import { buildTrike3d } from './trikeModel3d.js';
import { buildPlant3d } from './plantModel3d.js';
import { buildChest3d } from './chestModel3d.js';
import { buildColorBox3d } from './colorBoxModel3d.js';
import { buildVacuum3d } from './vacuumModel3d.js';
import { buildPiano3d } from './pianoModel3d.js';
import { buildPool3d } from './poolModel3d.js';
import { applyFloorUvs, preloadFlooringMaterials, getCachedFlooringMaterial } from './floorTexture.js';
import { getSunPosition, sunDirection, dateFromDayOfYear, DEFAULT_LAT, DEFAULT_LNG } from './sun.js';
import { InteriorMode } from './interiorMode.js';

const MM = 0.001; // mm → m
const Y_AXIS = new THREE.Vector3(0, 1, 0);
const CEILING_SLAB_M = 0.05; // 天井板厚（レイキャスト安定用）
const FLOOR_SLAB_M = 0.05; // 影用の床板厚（上階の床がバルコニー等に落とす影の用）
const ROOF_LIFT_M = 0.02; // 寄棟屋根を壁の上端よりわずかに持ち上げる量（壁の上面との Z ファイティング回避）
const ROOF_SLAB_M = 0.08; // 平板屋根の板厚
const OCCLUDER_MAT = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });
// 壁・屋根の輪郭線（形を読みやすくする表示専用。影は落とさない）
const OUTLINE_MAT = new THREE.LineBasicMaterial({ color: 0x3c4452, transparent: true, opacity: 0.6 });
const OUTLINE_ANGLE_DEG = 30; // これより緩い折れ目には線を引かない（寄棟の面の継ぎ目などは引く）

// 床板なし（上下貫通）: 吹抜け
const NO_FLOOR_TYPES = new Set(['fukinuke']);
// 天井なし: バルコニー・吹抜け・階段部屋
const NO_CEILING_TYPES = new Set(['balcony', 'fukinuke', 'stair']);

export class Viewer3D {
  constructor(container, store, ui) {
    this.container = container;
    this.store = store;
    this.ui = ui;
    this.active = false;
    this._inited = false;
    this._raf = null;
  }

  _init() {
    if (this._inited) return;
    this._inited = true;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0xeef1f4);

    const w = this.container.clientWidth || 800;
    const h = this.container.clientHeight || 600;

    this.camera = new THREE.PerspectiveCamera(55, w / h, 0.1, 1000);
    this.camera.position.set(8, 9, 12);

    this.renderer = new THREE.WebGLRenderer({ antialias: true });
    this.renderer.setPixelRatio(window.devicePixelRatio || 1);
    this.renderer.setSize(w, h);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.container.appendChild(this.renderer.domElement);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.enableZoom = false; // トラックパッドの wheel は自前処理
    this.controls.target.set(4, 0, 4);

    this._onWheel = (e) => this._handleWheel(e);
    this.renderer.domElement.addEventListener('wheel', this._onWheel, { passive: false, capture: true });

    // 環境光（夜でも残す）。弱めにして、面の向きによる明暗が出るようにする
    this.ambient = new THREE.AmbientLight(0xffffff, 0.3);
    this.scene.add(this.ambient);
    this.hemi = new THREE.HemisphereLight(0xbfd4ff, 0x33302c, 0.4);
    this.scene.add(this.hemi);

    // 見やすさ用の補助光：カメラの左上から常に当て、日陰の面でも向きごとに明暗を付ける。
    // 影は落とさないので、日射（影・日照時間）には影響しない
    this.fill = new THREE.DirectionalLight(0xffffff, 0.75);
    this.fill.position.set(-4, 6, 2); // カメラ座標系（左・上・やや手前）
    this.fill.target.position.set(0, 0, -10);
    this.camera.add(this.fill);
    this.camera.add(this.fill.target);
    this.scene.add(this.camera);

    // 太陽光（DirectionalLight + 影）
    this.sun = new THREE.DirectionalLight(0xfff4e0, 1.0);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    const sc = this.sun.shadow.camera;
    sc.near = 0.5; sc.far = 120;
    sc.left = -25; sc.right = 25; sc.top = 25; sc.bottom = -25;
    this.scene.add(this.sun);
    this.scene.add(this.sun.target);

    // グリッド & 影を受ける地面
    this.grid = new THREE.GridHelper(60, 60, 0xb7c0cc, 0xd5dbe3);
    this.scene.add(this.grid);
    const ground = new THREE.Mesh(
      new THREE.PlaneGeometry(120, 120),
      new THREE.ShadowMaterial({ opacity: 0.22 }),
    );
    ground.rotation.x = -Math.PI / 2;
    ground.position.y = 0;
    ground.receiveShadow = true;
    this.scene.add(ground);

    // 3D 内容を入れるグループ（site.azimuth で回転）
    this.root = new THREE.Group();
    this.scene.add(this.root);
    // 単階表示のとき、描かない上階の構造物が落とす影だけを担うグループ（root と同じ回転。表示範囲の計算には含めない）
    this.shadowRoot = new THREE.Group();
    this.scene.add(this.shadowRoot);

    // 日射の現在状態
    this._center = new THREE.Vector3(0, 0, 0);
    this._lastDisplayKey = null;

    this._materials = {
      floor: new Map(),
      // polygonOffset: 面を少し奥へずらし、同じ位置に重なる輪郭線が面に隠れないようにする
      wall: new THREE.MeshStandardMaterial({
        color: 0xdfe3e8, roughness: 0.9, metalness: 0.0,
        polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1,
      }),
      ceiling: new THREE.MeshStandardMaterial({
        color: 0xd8e4ef,
        transparent: true,
        opacity: 0.14,
        roughness: 0.92,
        metalness: 0.0,
        side: THREE.DoubleSide,
        depthWrite: false,
      }),
      // 3D 表示専用：影のみ落とす不可視天井（日射計算 occluder とは別）
      ceilingShadow: new THREE.MeshStandardMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0,
        roughness: 0.92,
        side: THREE.DoubleSide,
        depthWrite: true,
        colorWrite: false,
      }),
      roof: new THREE.MeshStandardMaterial({
        color: 0x7a828c,
        transparent: true,
        opacity: 0.12,
        roughness: 0.88,
        metalness: 0.04,
        side: THREE.DoubleSide,
        depthWrite: false,
      }),
      // 寄棟屋根の見える面（不透明。表示の切り替えで隠せる。影は別の不可視メッシュが落とす）
      roofSolid: new THREE.MeshStandardMaterial({
        color: 0x6f7480,
        roughness: 0.85,
        metalness: 0.05,
        side: THREE.DoubleSide,
        polygonOffset: true,
        polygonOffsetFactor: 1,
        polygonOffsetUnits: 1,
      }),
      // 3D 表示専用：影だけを落とす不可視メッシュ（他階の構造物・床板用。深度も書かない）
      shadowOnly: new THREE.MeshBasicMaterial({
        transparent: true,
        opacity: 0,
        side: THREE.DoubleSide,
        depthWrite: false,
        colorWrite: false,
      }),
      // 3D 表示専用：影のみ落とす不可視屋根（日射 occluder とは別）
      roofShadow: new THREE.MeshStandardMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0,
        roughness: 0.88,
        side: THREE.DoubleSide,
        depthWrite: true,
        colorWrite: false,
      }),
    };

    this._modelCache = new Map();
    this._gltfLoader = new GLTFLoader();
    this._objLoader = new OBJLoader();
    this._mtlLoader = new MTLLoader();
    this._textureLoader = new THREE.TextureLoader();
    this._flooringReady = false;
    this._furnitureLoadGen = 0;

    preloadFlooringMaterials(this._textureLoader).then(() => {
      this._flooringReady = true;
      if (this.active) this.rebuild();
    }).catch((err) => {
      console.warn('[Viewer3D] flooring preload failed:', err);
    });

    this._onResize = () => this.resize();
    window.addEventListener('resize', this._onResize);
    // 表示バーの出入りなどでコンテナの実サイズが変わったときも追従する（下に余白が出るのを防ぐ）
    if (typeof ResizeObserver !== 'undefined') {
      this._resizeObserver = new ResizeObserver(() => { if (this.active) this.resize(); });
      this._resizeObserver.observe(this.container);
    }

    this.interior = new InteriorMode(this);
  }

  setActive(on) {
    this.active = on;
    if (on) {
      this._init();
      this.resize();
      this.rebuild();
      this._loop();
    } else {
      this.setInteriorMode(false);
      if (this._raf) {
        cancelAnimationFrame(this._raf);
        this._raf = null;
      }
    }
  }

  setInteriorMode(on) {
    if (!this._inited) {
      if (!this.active) return;
      this._init();
    }
    if (on) {
      if (this.interior?.active) return;
      if (this.ui) this.ui.interiorMode = true;
      this.interior.enter();
    } else if (this.interior?.active) {
      this.interior.exit();
      if (this.ui) this.ui.interiorMode = false;
      this._fitCamera();
    }
  }

  resize() {
    // 2D 表示中（非表示）に WebGL の描画バッファを作り直さない。表示に戻すとき setActive で合わせる
    if (!this._inited || !this.active) return;
    const w = this.container.clientWidth || 800;
    const h = this.container.clientHeight || 600;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
  }

  /** Mac トラックパッド: ctrlKey=ピンチズーム、それ以外=二本指パン */
  _handleWheel(e) {
    if (!this.active || this.interior?.active) return;
    e.preventDefault();
    e.stopPropagation();

    let dx = e.deltaX;
    let dy = e.deltaY;
    if (e.deltaMode === WheelEvent.DOM_DELTA_LINE) {
      dx *= 16;
      dy *= 16;
    } else if (e.deltaMode === WheelEvent.DOM_DELTA_PAGE) {
      dx *= this.container.clientWidth || 800;
      dy *= this.container.clientHeight || 600;
    }

    if (e.ctrlKey) {
      const offset = new THREE.Vector3().subVectors(this.camera.position, this.controls.target);
      const factor = Math.exp(-dy * 0.01);
      offset.multiplyScalar(factor);
      const dist = offset.length();
      if (dist < 1.5) offset.setLength(1.5);
      else if (dist > 400) offset.setLength(400);
      this.camera.position.copy(this.controls.target).add(offset);
    } else {
      const dist = this.camera.position.distanceTo(this.controls.target);
      const scale = dist * 0.001;
      const right = new THREE.Vector3();
      right.setFromMatrixColumn(this.camera.matrix, 0);
      const up = new THREE.Vector3();
      up.setFromMatrixColumn(this.camera.matrix, 1);
      right.multiplyScalar(-dx * scale);
      up.multiplyScalar(dy * scale);
      this.camera.position.add(right).add(up);
      this.controls.target.add(right).add(up);
    }
  }

  _loop() {
    if (!this.active) return;
    this._raf = requestAnimationFrame(() => this._loop());
    if (this.interior?.active) {
      this.interior.update();
    } else {
      this.controls.update();
    }
    this.renderer.render(this.scene, this.camera);
  }

  _clearRoot() {
    this._furnitureLoadGen = (this._furnitureLoadGen || 0) + 1;
    for (let i = this.root.children.length - 1; i >= 0; i--) {
      const obj = this.root.children[i];
      obj.traverse((o) => {
        if (o.userData?.fromModelCache) return;
        if (o.geometry) o.geometry.dispose();
        if (o.material && o.material._disposable) o.material.dispose();
      });
      this.root.remove(obj);
    }
    for (let i = this.shadowRoot.children.length - 1; i >= 0; i--) {
      const obj = this.shadowRoot.children[i];
      obj.traverse((o) => { if (o.geometry) o.geometry.dispose(); }); // 材質は共有なので破棄しない
      this.shadowRoot.remove(obj);
    }
  }

  /**
   * 壁（階段まわりの壁を含む）と寄棟屋根に輪郭線を付ける。線はメッシュの子にするので、
   * 位置・回転と表示/非表示（「屋根: 非表示」など）がメッシュと一緒に変わる。
   */
  _addOutlines(group) {
    const targets = [];
    group.traverse((o) => {
      if (!o.isMesh || !o.geometry) return;
      if (o.material === this._materials.wall || o.material === this._materials.roofSolid) targets.push(o);
    });
    for (const mesh of targets) {
      const line = new THREE.LineSegments(new THREE.EdgesGeometry(mesh.geometry, OUTLINE_ANGLE_DEG), OUTLINE_MAT);
      line.userData = { kind: 'outline' };
      line.raycast = () => {};
      mesh.add(line);
    }
  }

  _floorMaterial(hex) {
    if (!this._materials.floor.has(hex)) {
      const m = new THREE.MeshStandardMaterial({
        color: new THREE.Color(hex), roughness: 0.95, metalness: 0.0,
        side: THREE.DoubleSide,
      });
      this._materials.floor.set(hex, m);
    }
    return this._materials.floor.get(hex);
  }

  // 3D 表示。view3dAllFloors=false なら ui.floorId のみ（y=0 に配置）。
  // view3dAllFloors=true なら全フロアを level で積み上げ表示。
  rebuild(opts = {}) {
    if (!this._inited || !this.active) return;
    this._clearRoot();
    const plan = this.store.current();
    if (!plan) return;

    M.ensureWallRoomIds(plan);
    for (const floor of plan.floors) {
      if (floor.rooms?.length) M.rebuildFloorWalls(floor, plan);
    }

    const showAll = !!this.ui?.view3dAllFloors;
    const selectedId = this.ui?.floorId || '1F';
    const displayKey = showAll ? '__all__' : selectedId;
    const fitCamera = opts.fitCamera || displayKey !== this._lastDisplayKey;

    // site.azimuth（真北からの回転角）を建物全体に反映
    this.root.rotation.y = (plan.site?.azimuth || 0) * Math.PI / 180;
    this.shadowRoot.rotation.y = this.root.rotation.y;

    const siteGroup = this._buildSite(plan);
    if (siteGroup) this.root.add(siteGroup);

    for (const floor of plan.floors) {
      if (!showAll && floor.id !== selectedId) continue;
      const hasContent = floor.rooms.length || floor.furniture.length || (floor.stairs || []).length
        || (floor.partitions || []).length;
      const lower = M.getLowerFloor(plan, floor.id);
      const hasLowerStairs = !showAll && floor.id === selectedId && (lower?.stairs?.length || 0) > 0;
      if (!hasContent && !hasLowerStairs) continue;
      const baseY = showAll
        ? (floor.level || 0) * (floor.ceilingHeightMM || 2400) * MM
        : 0;
      const g = new THREE.Group();
      g.position.y = baseY;
      g.userData = { floorId: floor.id };
      this._populateFloorGeometry(g, floor, 'visual', plan);

      // 単階表示: 下階の階段を上階まで突き抜けて表示
      if (!showAll && lower?.stairs?.length) {
        const riseMM = lower.ceilingHeightMM || 2400;
        const riseM = riseMM * MM;
        const plateMat = this._floorMaterial('#c9ad88');
        for (const s of lower.stairs) {
          const plate = this._buildStairFloorPlate(s, plateMat, -riseM + 0.005);
          if (plate) {
            plate.userData = { kind: 'stair-floor' };
            g.add(plate);
          }
          const obj = this._buildStair(s, riseMM, lower);
          if (obj) {
            obj.position.y = -riseM;
            g.add(obj);
          }
        }
      }

      this.root.add(g);
    }

    // 単階表示でも、上階（バルコニーの上に張り出した 3F など）の影は 3D に反映する
    if (!showAll) this._buildUpperFloorShadowCasters(plan, selectedId);

    this._lastDisplayKey = displayKey;

    this._addOutlines(this.root);

    // 建物中心（太陽光ターゲット・影カメラ用）
    const box = new THREE.Box3().setFromObject(this.root);
    this._center = box.isEmpty() ? new THREE.Vector3(0, 1, 0) : box.getCenter(new THREE.Vector3());

    // 太陽光を現在のUI状態で更新
    if (this.ui?.sun) this.updateSun(this.ui.sun.doy, this.ui.sun.hour);

    if ((fitCamera || !this._fitted) && !this.interior?.active) {
      this._fitted = true;
      this._fitCamera();
    }

    if (this.interior?.active) {
      this.interior.onRebuild();
    }
  }

  /**
   * 寄棟屋根の面を 1 つのメッシュにして fg に追加する（壁の上端 = ceilingY を高さ 0 とする）。
   * 日射計算の遮蔽用（isOcc）は不可視の 1 枚。表示用は「見える屋根」と「影だけ落とす不可視メッシュ」の 2 枚にし、
   * 屋根の表示を切り替えても影（日射）が変わらないようにする。
   */
  _addHipRoof(fg, roofPlan, ceilingY, isOcc) {
    const positions = [];
    for (const face of roofPlan.faces) {
      const v = faceVertices3D(face);
      for (let i = 1; i + 1 < v.length; i++) { // 凸多角形を扇状に三角形へ
        for (const p of [v[0], v[i], v[i + 1]]) positions.push(p.x * MM, ceilingY + ROOF_LIFT_M + p.y * MM, p.z * MM);
      }
    }
    if (!positions.length) return;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.computeVertexNormals(); // 頂点を共有しないので、面ごとの法線（平らな面）になる

    if (isOcc) {
      const occ = new THREE.Mesh(geo, OCCLUDER_MAT);
      occ.userData = { roomId: null, kind: 'roof' };
      fg.add(occ);
      return;
    }
    const visual = new THREE.Mesh(geo, this._materials.roofSolid);
    visual.userData = { roomId: null, kind: 'roof-hip' };
    visual.castShadow = false;
    visual.receiveShadow = false; // 影用メッシュが同じ形なので、受けると自己影で全体が暗くなる
    visual.visible = this.ui?.showRoof !== false;
    fg.add(visual);
    const shadow = new THREE.Mesh(geo, this._materials.shadowOnly);
    shadow.userData = { roomId: null, kind: 'roof-shadow' };
    shadow.castShadow = true;
    shadow.receiveShadow = false;
    fg.add(shadow);
  }

  /**
   * 単階表示用：選択階より上の階を「見えないが影だけ落とすメッシュ」として shadowRoot に置く。
   * 選択階は y=0 に表示されるので、上階は階高の差だけ持ち上げる。日射計算の遮蔽物（occluder）と同じ形状を使う。
   */
  _buildUpperFloorShadowCasters(plan, selectedId) {
    const sel = plan.floors.find((f) => f.id === selectedId);
    if (!sel) return;
    const baseOf = (f) => (f.level || 0) * (f.ceilingHeightMM || 2400) * MM;
    for (const floor of plan.floors) {
      if ((floor.level || 0) <= (sel.level || 0) || !floor.rooms?.length) continue;
      const fg = new THREE.Group();
      fg.position.y = baseOf(floor) - baseOf(sel);
      this._populateFloorGeometry(fg, floor, 'occluder', plan);
      fg.traverse((o) => {
        if (!o.isMesh) return;
        o.material = this._materials.shadowOnly;
        o.castShadow = true;
        o.receiveShadow = false;
      });
      this.shadowRoot.add(fg);
    }
  }

  /** 上階の床が下（バルコニー等）へ落とす影用の板。床面のすぐ下に置き、床面自身への自己影を避ける */
  _buildRoomFloorSlab(room, floor, plan) {
    const shape = this._roomFloorShape(room, floor, plan);
    if (!shape) return null;
    const geo = new THREE.ExtrudeGeometry(shape, { depth: FLOOR_SLAB_M, bevelEnabled: false });
    geo.rotateX(Math.PI / 2);
    const mesh = new THREE.Mesh(geo, this._materials.shadowOnly);
    mesh.position.y = -0.01;
    return mesh;
  }

  /** 敷地（site.boundary）の地面（薄い緑）と枠線。未設定なら null */
  _buildSite(plan) {
    const b = plan.site?.boundary;
    if (!SITE.isValidSite(b)) return null;
    const group = new THREE.Group();
    group.userData = { kind: 'site' };

    const shape = new THREE.Shape();
    b.forEach((p, i) => (i ? shape.lineTo(p.x * MM, p.z * MM) : shape.moveTo(p.x * MM, p.z * MM)));
    shape.closePath();
    const fillGeo = new THREE.ShapeGeometry(shape);
    fillGeo.rotateX(Math.PI / 2);
    const fillMat = new THREE.MeshBasicMaterial({
      color: 0x8fbf6a,
      transparent: true,
      opacity: 0.28,
      side: THREE.DoubleSide,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: 1,
      polygonOffsetUnits: 1,
    });
    fillMat._disposable = true;
    const fill = new THREE.Mesh(fillGeo, fillMat);
    fill.position.y = 0.002;
    fill.renderOrder = -1;
    group.add(fill);

    const lineGeo = new THREE.BufferGeometry().setFromPoints(
      b.map((p) => new THREE.Vector3(p.x * MM, 0.012, p.z * MM)),
    );
    const lineMat = new THREE.LineBasicMaterial({ color: 0x4f8a2e });
    lineMat._disposable = true;
    group.add(new THREE.LineLoop(lineGeo, lineMat));
    return group;
  }

  _roomHasFloor(room) {
    return !NO_FLOOR_TYPES.has(room.type);
  }

  _roomHasCeiling(room) {
    return !NO_CEILING_TYPES.has(room.type) && !M.isFloorOnlyRoom(room);
  }

  _roomNeedsRoof(room, floor, plan) {
    return M.roomNeedsAutoRoof(room, floor, plan);
  }

  // 部屋の天井面（箱の上面。日射・3D 共用ジオメトリ）
  _buildRoomCeiling(room, ceilingYM, mat, floor = null) {
    if (!this._roomHasCeiling(room)) return null;
    const shape = floor ? this._roomCeilingShape(room, floor) : this._roomShape(room);
    if (!shape) return null;
    const geo = new THREE.ExtrudeGeometry(shape, { depth: CEILING_SLAB_M, bevelEnabled: false });
    geo.rotateX(Math.PI / 2);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.y = ceilingYM - CEILING_SLAB_M;
    return mesh;
  }

  // 平板屋根（上階に構造がない部屋のみ）
  _buildRoomRoof(room, ceilingYM, mat, floor = null) {
    const shape = floor ? this._roomCeilingShape(room, floor) : this._roomShape(room);
    if (!shape) return null;
    const geo = new THREE.ExtrudeGeometry(shape, { depth: ROOF_SLAB_M, bevelEnabled: false });
    geo.rotateX(Math.PI / 2);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.y = ceilingYM;
    return mesh;
  }

  _buildRoomFloor(room, yM, mat, floor, plan, opts = {}) {
    if (!this._roomHasFloor(room)) return null;
    const shape = (floor && plan)
      ? this._roomFloorShape(room, floor, plan)
      : this._roomShape(room);
    if (!shape) return null;
    const geo = new THREE.ShapeGeometry(shape);
    geo.rotateX(Math.PI / 2);

    let useMat = mat;
    if (!useMat && !opts.isOcc) {
      const flooring = opts.flooring || flooringForRoom(room);
      const texMat = this._flooringReady ? getCachedFlooringMaterial(flooring) : null;
      if (texMat && (flooring.procedural || flooring.texture)) {
        applyFloorUvs(geo, flooring);
        useMat = texMat;
      } else if (texMat) {
        useMat = texMat;
      } else {
        useMat = this._floorMaterial(opts.color || flooring.color || getRoomType(room.type).color);
      }
    } else if (!useMat) {
      useMat = this._floorMaterial(opts.color || '#888');
    }

    const mesh = new THREE.Mesh(geo, useMat);
    mesh.position.y = yM;
    if (opts.receiveShadow) mesh.receiveShadow = true;
    return mesh;
  }

  /** 最下階の階段フットプリント上に置く床板（1F 設置時） */
  _buildStairFloorPlate(stair, mat, yM = 0.005) {
    const corners = M.stairOutlinePolygon(stair);
    if (corners.length < 3) return null;
    const shape = new THREE.Shape();
    corners.forEach((p, i) => {
      const x = p.x * MM;
      const z = p.z * MM;
      if (i === 0) shape.moveTo(x, z);
      else shape.lineTo(x, z);
    });
    shape.closePath();
    const geo = new THREE.ShapeGeometry(shape);
    geo.rotateX(Math.PI / 2);
    const useMat = mat || this._floorMaterial('#c9ad88');
    const mesh = new THREE.Mesh(geo, useMat);
    mesh.position.y = yM;
    mesh.receiveShadow = true;
    return mesh;
  }

  /**
   * 1フロア分の物理構造（床・壁・天井・階段・家具）をグループへ追加。
   * @param {'visual'|'occluder'} mode
   */
  _populateFloorGeometry(fg, floor, mode, plan = null) {
    const planData = plan || this.store.current();
    const ceilingY = (floor.ceilingHeightMM || 2400) * MM;
    const isOcc = mode === 'occluder';
    const upper = planData ? M.getUpperFloor(planData, floor.id) : null;
    const isGroundFloor = planData ? !M.getLowerFloor(planData, floor.id) : (floor.level || 0) === 0;
    // 寄棟を選んだ階: 上に何もない領域だけ寄棟にし、寄棟で覆える部屋は平らな屋根板を作らない
    const roofSettings = normalizeRoofSettings(planData?.roofSettings);
    // 上がってきた階段の上（この階の部屋が覆っていない所）にも天井と屋根を付ける（床は作らない）
    const stairCaps = M.stairTopCapRooms(planData, floor);
    const roofFloor = stairCaps.length ? { ...floor, rooms: [...floor.rooms, ...stairCaps] } : floor;
    const roofPlan = roofSettings.type === 'hip' && planData ? computeHipRoof(roofFloor, upper, roofSettings) : null;

    // 最下階（1F）の階段下に床板
    if (isGroundFloor) {
      for (const s of (floor.stairs || [])) {
        const plate = this._buildStairFloorPlate(
          s,
          isOcc ? OCCLUDER_MAT : this._floorMaterial('#c9ad88'),
          isOcc ? 0 : 0.005,
        );
        if (plate) {
          plate.userData = { kind: 'stair-floor' };
          fg.add(plate);
        }
      }
    }

    for (const room of [...floor.rooms, ...stairCaps]) {
      const floorMesh = room.stairCap ? null : this._buildRoomFloor(
        room,
        isOcc ? 0 : 0.005,
        isOcc ? OCCLUDER_MAT : null,
        floor,
        planData,
        isOcc
          ? { isOcc: true }
          : { flooring: flooringForRoom(room), receiveShadow: true },
      );
      if (floorMesh) {
        floorMesh.userData = { roomId: room.id, kind: 'floor' };
        fg.add(floorMesh);
      }

      // 2 階以上の床は下の階（バルコニー等）に影を落とす。床面は影を受けるだけなので、影用の板を別に置く
      if (!isOcc && !isGroundFloor && !room.stairCap && this._roomHasFloor(room)) {
        const slab = this._buildRoomFloorSlab(room, floor, planData);
        if (slab) {
          slab.userData = { roomId: room.id, kind: 'floor-shadow' };
          slab.castShadow = true;
          slab.receiveShadow = false;
          fg.add(slab);
        }
      }

      const ceilMesh = this._buildRoomCeiling(room, ceilingY, isOcc ? OCCLUDER_MAT : this._materials.ceiling, floor);
      if (ceilMesh) {
        ceilMesh.userData = { roomId: room.id, kind: 'ceiling' };
        if (!isOcc) {
          // 表示用：半透明で室内が見える。「屋根: 非表示」のときは、寄棟と同様にこれも隠す
          // （影を落とす下の shadowCeil は不可視のまま常に残すので、日射・実時間の影は変わらない）
          ceilMesh.castShadow = false;
          ceilMesh.receiveShadow = false;
          ceilMesh.renderOrder = 2;
          ceilMesh.visible = this.ui?.showRoof !== false;
          fg.add(ceilMesh);
          // 影用：不可視だが castShadow で上からの直射を床に遮る
          const shadowCeil = this._buildRoomCeiling(room, ceilingY, this._materials.ceilingShadow, floor);
          if (shadowCeil) {
            shadowCeil.userData = { roomId: room.id, kind: 'ceiling-shadow' };
            shadowCeil.castShadow = true;
            shadowCeil.receiveShadow = false;
            shadowCeil.renderOrder = 0;
            fg.add(shadowCeil);
          }
        } else {
          fg.add(ceilMesh);
        }
      }

      if (this._roomNeedsRoof(room, floor, planData) && !roofPlan?.hipRoomIds.has(room.id)) {
        if (isOcc) {
          const roofMesh = this._buildRoomRoof(room, ceilingY, OCCLUDER_MAT, floor);
          if (roofMesh) {
            roofMesh.userData = { roomId: room.id, kind: 'roof' };
            fg.add(roofMesh);
          }
        } else {
          const roofMesh = this._buildRoomRoof(room, ceilingY, this._materials.roof, floor);
          if (roofMesh) {
            roofMesh.userData = { roomId: room.id, kind: 'roof' };
            roofMesh.castShadow = false;
            roofMesh.receiveShadow = false;
            roofMesh.renderOrder = 3;
            roofMesh.visible = this.ui?.showRoof !== false;
            fg.add(roofMesh);
            const shadowRoof = this._buildRoomRoof(room, ceilingY, this._materials.roofShadow, floor);
            if (shadowRoof) {
              shadowRoof.userData = { roomId: room.id, kind: 'roof-shadow' };
              shadowRoof.castShadow = true;
              shadowRoof.receiveShadow = false;
              shadowRoof.renderOrder = 0;
              fg.add(shadowRoof);
            }
          }
        }
      }
    }

    if (roofPlan) this._addHipRoof(fg, roofPlan, ceilingY, isOcc);

    for (const { wall, ops } of M.wallsAndPartitionsToRender(floor)) {
      const wallGroup = this._buildWallWithOpenings(wall, ops, isOcc ? OCCLUDER_MAT : null, { occluder: isOcc });
      if (!wallGroup) continue;
      const rid = wall.roomId || null;
      const kind = wall.partition ? 'partition' : 'wall';
      wallGroup.traverse((o) => {
        if (o.isMesh) o.userData = { roomId: rid, kind };
      });
      fg.add(wallGroup);
    }

    // 下の階から上がってきた階段の上（この階に階段が無い場所）: この階の高さで外に面する辺を外壁で囲う
    for (const s of M.stairsEndingOnFloor(planData, floor)) {
      const extGroup = new THREE.Group();
      extGroup.position.set(s.x * MM, 0, s.z * MM);
      extGroup.rotation.y = -((s.rotationDeg || 0) * Math.PI) / 180;
      this._addStairExteriorWalls(extGroup, s, ceilingY, floor, isOcc ? OCCLUDER_MAT : this._materials.wall);
      extGroup.traverse((o) => {
        if (o.isMesh) o.userData = { roomId: null, kind: 'wall' };
      });
      if (extGroup.children.length) fg.add(extGroup);
    }

    for (const s of (floor.stairs || [])) {
      const riseMM = M.stairRiseHeightMM(floor, upper);
      if (isOcc) {
        // 階段の外形（L字などの空いている所は遮らない）を高さぶん押し出す
        const shape = new THREE.Shape(M.stairOutlineLocal(s).map((p) => new THREE.Vector2(p.x * MM, p.z * MM)));
        const geo = new THREE.ExtrudeGeometry(shape, { depth: riseMM * MM, bevelEnabled: false });
        geo.rotateX(Math.PI / 2); // 形の (x, y) → (x, z)、厚みは下向き
        const mesh = new THREE.Mesh(geo, OCCLUDER_MAT);
        mesh.position.set(s.x * MM, riseMM * MM, s.z * MM);
        mesh.rotation.y = -((s.rotationDeg || 0) * Math.PI) / 180;
        mesh.userData = { roomId: null, kind: 'stair' };
        fg.add(mesh);
        // 外に面する辺の外壁も日射を遮る
        const extGroup = new THREE.Group();
        extGroup.position.set(s.x * MM, 0, s.z * MM);
        extGroup.rotation.y = -((s.rotationDeg || 0) * Math.PI) / 180;
        this._addStairExteriorWalls(extGroup, s, riseMM * MM, floor, OCCLUDER_MAT);
        extGroup.traverse((o) => {
          if (o.isMesh) o.userData = { roomId: null, kind: 'wall' };
        });
        if (extGroup.children.length) fg.add(extGroup);
      } else {
        const obj = this._buildStair(s, riseMM, floor);
        if (obj) fg.add(obj);
      }
    }

    if (isOcc) {
      for (const item of floor.furniture) {
        const f = this._withFullHeight(item, floor);
        const geo = new THREE.BoxGeometry((f.wMM || 500) * MM, (f.hMM || 500) * MM, (f.dMM || 500) * MM);
        const mesh = new THREE.Mesh(geo, OCCLUDER_MAT);
        mesh.position.set(f.x * MM, (f.y || 0) * MM + (f.hMM || 500) * MM / 2, f.z * MM);
        mesh.rotation.y = -((f.rotationDeg || 0) * Math.PI) / 180;
        mesh.userData = { roomId: null, kind: 'furniture' };
        fg.add(mesh);
      }
    } else {
      for (const f of floor.furniture) {
        const mesh = this._buildFurniture(this._withFullHeight(f, floor));
        if (mesh) fg.add(mesh);
      }
    }
  }

  // 部屋ポリゴンの水平面（床・天井オクルーダー共用）
  _buildRoomPolygonMesh(room, yM, mat, opts = {}) {
    if (!room.polygon || room.polygon.length < 3) return null;
    const shape = this._roomShape(room);
    if (!shape) return null;
    const geo = new THREE.ShapeGeometry(shape);
    geo.rotateX(Math.PI / 2);
    const useMat = mat || this._floorMaterial(opts.color || '#888');
    const mesh = new THREE.Mesh(geo, useMat);
    mesh.position.y = yM;
    if (opts.receiveShadow) mesh.receiveShadow = true;
    return mesh;
  }

  _roomShape(room) {
    if (!room.polygon || room.polygon.length < 3) return null;
    const shape = new THREE.Shape();
    room.polygon.forEach((p, i) => {
      const x = p.x * MM, z = p.z * MM;
      if (i === 0) shape.moveTo(x, z); else shape.lineTo(x, z);
    });
    shape.closePath();
    return shape;
  }

  _appendStairHoles(shape, stairs, room) {
    if (!shape || !stairs?.length || !room?.polygon) return;
    for (const stair of stairs) {
      if (!M.pointInPolygon(M.stairProbePoint(stair), room.polygon)) continue;
      const corners = M.stairOutlinePolygon(stair);
      const hole = new THREE.Path();
      corners.forEach((p, i) => {
        const x = p.x * MM;
        const z = p.z * MM;
        if (i === 0) hole.moveTo(x, z);
        else hole.lineTo(x, z);
      });
      hole.closePath();
      shape.holes.push(hole);
    }
  }

  // 下階階段の位置に穴を開けた床用シェイプ
  _roomFloorShape(room, floor, plan) {
    const shape = this._roomShape(room);
    if (!shape) return null;
    const lower = M.getLowerFloor(plan, floor.id);
    if (lower) this._appendStairHoles(shape, lower.stairs, room);
    return shape;
  }

  // 階段配置箇所に穴を開けた天井用シェイプ
  _roomCeilingShape(room, floor) {
    const shape = this._roomShape(room);
    if (!shape) return null;
    this._appendStairHoles(shape, floor.stairs, room);
    return shape;
  }

  // 日射遮蔽用シーン（3D表示と同じ物理構造・不透明材質）
  _buildOccluder() {
    const grp = new THREE.Group();
    const plan = this.store.current();
    if (!plan) return grp;

    for (const floor of plan.floors) {
      const baseY = (floor.level || 0) * (floor.ceilingHeightMM || 2400) * MM;
      const fg = new THREE.Group();
      fg.position.y = baseY;
      this._populateFloorGeometry(fg, floor, 'occluder');
      grp.add(fg);
    }
    grp.updateMatrixWorld(true);
    return grp;
  }

  /** レイが遮蔽されるか（自室の床のみ除外）— 開口部なし屋外系部屋用 */
  _rayBlockedExceptOwnFloor(room, hits) {
    return hits.some((hit) => {
      const ud = hit.object.userData;
      return !(ud?.kind === 'floor' && ud?.roomId === room.id);
    });
  }

  _openingWorldPoints(wall, opening) {
    const dx = wall.end.x - wall.start.x, dz = wall.end.z - wall.start.z;
    const lenMM = Math.hypot(dx, dz);
    if (lenMM < 1) return null;
    const ux = dx / lenMM, uz = dz / lenMM;
    const oStart = opening.offsetMM - opening.widthMM / 2;
    const oEnd = opening.offsetMM + opening.widthMM / 2;
    return {
      start: { x: wall.start.x + ux * oStart, z: wall.start.z + uz * oStart },
      end: { x: wall.start.x + ux * oEnd, z: wall.start.z + uz * oEnd },
    };
  }

  // 部屋の外側を向く壁法線（XZ）
  _wallExteriorNormal(wall, room) {
    const dx = wall.end.x - wall.start.x, dz = wall.end.z - wall.start.z;
    const len = Math.hypot(dx, dz);
    if (len < 1) return null;
    const ux = dx / len, uz = dz / len;
    let nx = -uz, nz = ux;
    const mid = { x: (wall.start.x + wall.end.x) / 2, z: (wall.start.z + wall.end.z) / 2 };
    const c = M.polygonCentroid(room.polygon);
    if (nx * (mid.x - c.x) + nz * (mid.z - c.z) < 0) { nx = -nx; nz = -nz; }
    return { nx, nz, ux, uz };
  }

  _wallForRoom(floor, op, room) {
    if (M.isPartitionOpening(op)) {
      const pw = M.findWall(floor, op.wallId);
      return pw && M.isWallOnRoomEdge(pw, room) ? pw : null;
    }
    const wall = M.findWall(floor, op.wallId);
    if (!wall) return null;
    if (M.inferWallRoomId(wall) === room.id) return wall;
    const key = M.wallEdgeKeyFromWall(wall);
    return floor.walls.find((w) =>
      w.id !== wall.id
      && M.wallEdgeKeyFromWall(w) === key
      && M.inferWallRoomId(w) === room.id,
    ) || null;
  }

  _roomOpeningPairs(floor, room) {
    const pairs = [];
    const seen = new Set();
    for (const op of (floor.openings || [])) {
      const wall = this._wallForRoom(floor, op, room);
      if (!wall) continue;
      const key = `${op.id}:${room.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      pairs.push({ op, wall });
    }
    return pairs;
  }

  _openingDefaultHeightMM(opening, wall = null) {
    if (opening.type === 'maguchi') return wall?.heightMM || opening.heightMM || 2400;
    if (opening.heightMM) return opening.heightMM;
    if (opening.type === 'sliding' || opening.type === 'door' || opening.type === 'hikite'
      || opening.type === 'hikichigai2' || opening.type === 'hikichigai3' || isFoldingDoor(opening.type)) return 2000;
    return 1100;
  }

  _openingVerticalMetrics(opening, wall) {
    const wallH = wall.heightMM || 2400;
    if (opening.type === 'maguchi') {
      return { sillMM: 0, heightMM: wallH, wallH };
    }
    const sillMM = opening.sillMM || 0;
    const heightMM = Math.min(this._openingDefaultHeightMM(opening, wall), Math.max(0, wallH - sillMM));
    return { sillMM, heightMM, wallH };
  }

  // 自室の箱（床壁天井）以外の遮蔽ヒットか（屋外バルコニーは遮蔽に含めない）
  _isExternalOcclusionHit(hit, room, floor) {
    const ud = hit.object.userData;
    if (!ud) return true;
    if (ud.roomId === room.id) return false;
    if (ud.roomId && floor) {
      const other = floor.rooms?.find((r) => r.id === ud.roomId);
      if (other && M.isOutdoorRoom(other)) return false;
    }
    return true;
  }

  // サンプル点 sy が開口の鉛直範囲内か（高高度の太陽も窓から入るため仰角比較は使わない）
  _sunWithinOpeningVertical(opening, wall, sampleY, dir, baseYM) {
    const { sillMM, heightMM } = this._openingVerticalMetrics(opening, wall);
    const y0 = baseYM + sillMM * MM;
    const y1 = baseYM + (sillMM + heightMM) * MM;
    if (sampleY < y0 - 0.02 || sampleY > y1 + 0.02) return false;
    // 太陽が地平線より十分上（開口から見える前提）
    const horiz = Math.hypot(dir.x, dir.z);
    return dir.y > -0.05 && Math.atan2(dir.y, Math.max(horiz, 1e-4)) > -0.05;
  }

  _openingHeightSampleFracs(opening, wall) {
    const { sillMM, heightMM, wallH } = this._openingVerticalMetrics(opening, wall);
    if (opening.type === 'maguchi') {
      return [0.12, 0.3, 0.5, 0.7, 0.88];
    }
    const fillRatio = heightMM / wallH;
    if (opening.type === 'sliding' || opening.type === 'hikite' || opening.type === 'hikichigai2'
      || opening.type === 'hikichigai3' || (sillMM === 0 && fillRatio > 0.6)) {
      return [0.12, 0.3, 0.5, 0.7, 0.88];
    }
    if (sillMM === 0) return [0.2, 0.45, 0.7];
    return [0.35, 0.55, 0.75];
  }

  // 1つの開口から太陽が見えるか
  _openingAdmitsSun(opening, wall, room, floor, baseYM, dir, ray, occ) {
    const wn = this._wallExteriorNormal(wall, room);
    if (!wn) return false;
    const n3 = new THREE.Vector3(wn.nx, 0, wn.nz);
    if (dir.dot(n3) < 0.05) return false;

    const pts = this._openingWorldPoints(wall, opening);
    if (!pts) return false;
    const { sillMM, heightMM } = this._openingVerticalMetrics(opening, wall);
    if (heightMM < 50) return false;
    const sill = sillMM * MM;
    const h = heightMM * MM;
    // 光線の出発点は壁の外面のすぐ外側（壁厚の半分＋5cm）。遠いと、壁から出た軒の影（先端より内側）を拾えない
    const outDist = (wall.thicknessMM || 120) * MM * 0.5 + 0.05;
    const widthFracs = [0.25, 0.5, 0.75];
    const heightFracs = this._openingHeightSampleFracs(opening, wall);

    for (const wf of widthFracs) {
      const cx = (pts.start.x + (pts.end.x - pts.start.x) * wf) * MM;
      const cz = (pts.start.z + (pts.end.z - pts.start.z) * wf) * MM;
      for (const hf of heightFracs) {
        const sy = baseYM + sill + h * hf;
        if (!this._sunWithinOpeningVertical(opening, wall, sy, dir, baseYM)) continue;

        const exterior = new THREE.Vector3(
          cx + wn.nx * outDist,
          sy,
          cz + wn.nz * outDist,
        );
        ray.set(exterior, dir);
        const hits = ray.intersectObjects(occ.children, true);
        if (!hits.some((hit) => this._isExternalOcclusionHit(hit, room, floor))) return true;
      }
    }
    return false;
  }

  // 天井なし部屋：開口経由のみ（上空直晒しはバルコニー等の室外用途に限定）
  /** バルコニーから見て、建物（屋内の部屋）側を向いている開口か（居室の掃き出し窓など） */
  _openingLooksIntoHouse(opening, wall, room, floor) {
    const wn = this._wallExteriorNormal(wall, room);
    const pts = this._openingWorldPoints(wall, opening);
    if (!wn || !pts) return false;
    const probe = {
      x: (pts.start.x + pts.end.x) / 2 + wn.nx * 300,
      z: (pts.start.z + pts.end.z) / 2 + wn.nz * 300,
    };
    return (floor.rooms || []).some((r) =>
      r.id !== room.id && !M.isOutdoorRoom(r) && r.polygon && M.pointInPolygon(probe, r.polygon));
  }

  _openTopRoomAdmitsSun(room, floor, baseYM, dir, ray, occ) {
    // 屋外の部屋（バルコニー等）の採光に、居室側を向いた窓は数えない。
    // 数えると、居室の内側から出した光線が壁のすき間を抜けて日照に加算されてしまう。
    const pairs = this._roomOpeningPairs(floor, room).filter(({ op, wall }) =>
      !M.isOutdoorRoom(room) || !this._openingLooksIntoHouse(op, wall, room, floor));
    if (pairs.some(({ op, wall }) => this._openingAdmitsSun(op, wall, room, floor, baseYM, dir, ray, occ))) {
      return true;
    }
    // バルコニー・ポーチなど：壁に囲まれず上方からの直射も許可（閾値を上げて過大計測を抑制）
    if (room.type !== 'balcony' && !M.isFloorOnlyRoom(room)) return false;
    if (dir.y < 0.15) return false;
    const c = M.polygonCentroid(room.polygon);
    const origin = new THREE.Vector3(c.x * MM, baseYM + 1.2, c.z * MM);
    ray.set(origin, dir);
    const hits = ray.intersectObjects(occ.children, true);
    return !this._rayBlockedExceptOwnFloor(room, hits);
  }

  // 囲まれた部屋：窓・開口から入る光のみ（デフォルト遮蔽）
  _enclosedRoomAdmitsSun(room, floor, baseYM, dir, ray, occ) {
    const pairs = this._roomOpeningPairs(floor, room);
    if (!pairs.length) return false;
    return pairs.some(({ op, wall }) => this._openingAdmitsSun(op, wall, room, floor, baseYM, dir, ray, occ));
  }

  _roomAdmitsSunHour(room, floor, baseYM, dir, ray, occ) {
    if (this._roomHasCeiling(room)) {
      return this._enclosedRoomAdmitsSun(room, floor, baseYM, dir, ray, occ);
    }
    return this._openTopRoomAdmitsSun(room, floor, baseYM, dir, ray, occ);
  }

  _buildWall(wall) {
    const ax = wall.start.x, az = wall.start.z;
    const bx = wall.end.x, bz = wall.end.z;
    const dx = bx - ax, dz = bz - az;
    const len = Math.hypot(dx, dz);
    if (len < 1) return null;
    const t = (wall.thicknessMM || 120) * MM;
    const hgt = (wall.heightMM || 2400) * MM;
    const geo = new THREE.BoxGeometry(len * MM, hgt, t);
    const mat = this._materials.wall;
    const mesh = new THREE.Mesh(geo, mat);
    const cx = (ax + bx) / 2 * MM;
    const cz = (az + bz) / 2 * MM;
    mesh.position.set(cx, hgt / 2, cz);
    mesh.rotation.y = -Math.atan2(dz, dx);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    return mesh;
  }

  // 建具開口を考慮して壁を分割描画する。
  // openings: この壁に属する建具の配列（offsetMM でソート済みでなくてよい）
  _buildWallWithOpenings(wall, openings = [], mat = null, options = {}) {
    const forOccluder = !!options.occluder;
    const ax = wall.start.x, az = wall.start.z;
    const bx = wall.end.x, bz = wall.end.z;
    const dx = bx - ax, dz = bz - az;
    const lenMM = Math.hypot(dx, dz);
    if (lenMM < 1) return null;

    const L = lenMM * MM;
    const T = (wall.thicknessMM || 120) * MM;
    const H = (wall.heightMM || 2400) * MM;
    const ang = -Math.atan2(dz, dx);
    const useMat = mat || this._materials.wall;

    const group = new THREE.Group();
    group.position.set((ax + bx) / 2 * MM, 0, (az + bz) / 2 * MM);
    group.rotation.y = ang;

    // ローカル X の中心からの距離に変換（壁は -L/2 〜 +L/2）
    const toLocalX = (offMM) => offMM * MM - L / 2;

    const addSeg = (segW, segH, segT, m, cx, cy, cz = 0, renderOrder = 0) => {
      if (segW < 0.0005 || segH < 0.0005) return;
      const geo = new THREE.BoxGeometry(segW, segH, segT);
      const mesh = new THREE.Mesh(geo, m);
      mesh.position.set(cx, cy, cz);
      mesh.castShadow = !m.transparent;
      mesh.receiveShadow = true;
      if (renderOrder) mesh.renderOrder = renderOrder;
      group.add(mesh);
    };

    const ops = (openings || [])
      .slice()
      .sort((a, b) => a.offsetMM - b.offsetMM)
      .filter((o) => o.offsetMM - o.widthMM / 2 < lenMM && o.offsetMM + o.widthMM / 2 > 0);

    if (ops.length === 0) {
      addSeg(L, H, T, useMat, 0, H / 2);
      return group;
    }

    let curMM = 0;
    for (const op of ops) {
      const oStartMM = Math.max(0, op.offsetMM - op.widthMM / 2);
      const oEndMM   = Math.min(lenMM, op.offsetMM + op.widthMM / 2);
      const isMaguchi = op.type === 'maguchi';
      const wallHMM = wall.heightMM || 2400;
      const oSillMM  = isMaguchi ? 0 : Math.min(op.sillMM || 0, wallHMM); // 低い壁（手すり壁）では壁の高さまで
      const oHgtMM   = isMaguchi
        ? wallHMM
        : Math.min(this._openingDefaultHeightMM(op, wall), Math.max(0, wallHMM - oSillMM));
      const oTopMM   = isMaguchi ? wallHMM : oSillMM + oHgtMM;
      const oW       = (oEndMM - oStartMM) * MM;
      const cx       = toLocalX((oStartMM + oEndMM) / 2);

      // 開口前の柱部分
      if (oStartMM > curMM) {
        const w = (oStartMM - curMM) * MM;
        addSeg(w, H, T, useMat, toLocalX((curMM + oStartMM) / 2), H / 2);
      }

      // 間口：床〜天井まで壁なし（枠・ガラスも描かない）
      if (!isMaguchi) {
        // 開口内: 腰壁（sill > 0 の場合）
        if (oSillMM > 0) {
          addSeg(oW, oSillMM * MM, T, useMat, cx, oSillMM * MM / 2);
        }
        // 開口内: まぐさ（上部）
        const lintelMM = Math.max(0, wallHMM - oTopMM);
        if (lintelMM > 0) {
          addSeg(oW, lintelMM * MM, T, useMat, cx, oTopMM * MM + lintelMM * MM / 2);
        }

        // 窓枠・ガラス（日射オクルーダーでは開口を塞がないよう省略）
        if (!forOccluder && oHgtMM > 0) {
          const frameMat = this._getFrameMat();
          const FT = T * 1.05;
          const FW = 0.030;
          addSeg(oW + FW * 2, FW, FT, frameMat, cx, oTopMM * MM + FW / 2, 0, 2);
          addSeg(oW + FW * 2, FW, FT, frameMat, cx, oSillMM * MM - FW / 2, 0, 2);
          addSeg(FW, oHgtMM * MM, FT, frameMat, cx - oW / 2 - FW / 2, (oSillMM + oTopMM) / 2 * MM, 0, 2);
          addSeg(FW, oHgtMM * MM, FT, frameMat, cx + oW / 2 + FW / 2, (oSillMM + oTopMM) / 2 * MM, 0, 2);

          if (openingHasGlass(op.type)) {
            const glassMat = this._getGlassMat();
            const glassT = 0.012;
            addSeg(oW - FW, oHgtMM * MM - FW * 2, glassT, glassMat, cx, (oSillMM + oTopMM) / 2 * MM, 0, 3);
            const mullions = openingMullionCount(op.type);
            const mullionW = 0.025;
            const midY = (oSillMM + oTopMM) / 2 * MM;
            const mullionH = oHgtMM * MM - FW * 2;
            if (mullions === 1) {
              let mx = cx;
              if (op.type === 'hikite') mx = op.mirror ? cx + oW / 6 : cx - oW / 6;
              addSeg(mullionW, mullionH, FT * 0.95, frameMat, mx, midY, 0, 2);
            } else if (mullions === 2) {
              addSeg(mullionW, mullionH, FT * 0.95, frameMat, cx - oW / 3, midY, 0, 2);
              addSeg(mullionW, mullionH, FT * 0.95, frameMat, cx + oW / 3, midY, 0, 2);
            }
          }

          if (isFoldingDoor(op.type)) {
            // クローゼット折れ戸（両開き 4 枚／片開き 2 枚）を閉じた状態で描く
            const doorMat = this._getClosetDoorMat();
            const single = op.type === 'oreto1';
            const leaves = single ? 2 : 4;
            const leafW = oW / leaves;
            const leafH = oHgtMM * MM - FW;
            const leafT = 0.022;
            const midY = oSillMM * MM + leafH / 2;
            for (let i = 0; i < leaves; i++) {
              addSeg(leafW - 0.004, leafH, leafT, doorMat, cx - oW / 2 + leafW * (i + 0.5), midY, 0, 2);
            }
            // 取っ手（両開きは中央の合わせ目の両側、片開きは吊り元と反対の端）
            const handleY = (oSillMM + Math.min(900, oHgtMM * 0.45)) * MM;
            const handleXs = single
              ? [op.mirror ? cx - oW / 2 + 0.05 : cx + oW / 2 - 0.05]
              : [cx - 0.04, cx + 0.04];
            for (const hx of handleXs) {
              addSeg(0.012, 0.16, leafT + 0.03, frameMat, hx, handleY, 0, 2);
            }
          }
        }
      }

      curMM = oEndMM;
    }

    // 最終セグメント
    if (curMM < lenMM) {
      const w = (lenMM - curMM) * MM;
      addSeg(w, H, T, useMat, toLocalX((curMM + lenMM) / 2), H / 2);
    }

    return group;
  }

  _getFrameMat() {
    if (!this._materials.frame) {
      this._materials.frame = new THREE.MeshStandardMaterial({
        color: 0xd8e4ec, roughness: 0.7, metalness: 0.05,
      });
    }
    return this._materials.frame;
  }

  _getClosetDoorMat() {
    if (!this._materials.closetDoor) {
      this._materials.closetDoor = new THREE.MeshStandardMaterial({
        color: 0xece4d6, roughness: 0.75, metalness: 0.0,
      });
    }
    return this._materials.closetDoor;
  }

  _getGlassMat() {
    if (!this._materials.glass) {
      this._materials.glass = new THREE.MeshStandardMaterial({
        color: 0x9fd4f0,
        roughness: 0.05,
        metalness: 0.08,
        transparent: true,
        opacity: 0.45,
        side: THREE.DoubleSide,
        depthWrite: true,
      });
    }
    return this._materials.glass;
  }

  /** 柱など床〜天井の家具は、高さをその階の天井高にする（天井高を変えても追従する） */
  _withFullHeight(f, floor) {
    return getFurniture(f.catalogId)?.fullHeight ? { ...f, hMM: floor.ceilingHeightMM || 2400 } : f;
  }

  _buildFurnitureBox(f) {
    const w = (f.wMM || 500) * MM;
    const d = (f.dMM || 500) * MM;
    const h = (f.hMM || 500) * MM;
    const geo = new THREE.BoxGeometry(w, h, d);
    const mat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(f.color || '#888888'), roughness: 0.7, metalness: 0.05,
    });
    mat._disposable = true;
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.y = h / 2;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    return mesh;
  }

  _modelUrl(path) {
    return encodeURI(path);
  }

  _prepareLoadedModel(root) {
    root.traverse((o) => {
      if (!o.isMesh) return;
      o.castShadow = true;
      o.receiveShadow = true;
      if (Array.isArray(o.material)) {
        o.material.forEach((m) => { m.side = THREE.DoubleSide; });
      } else if (o.material) {
        o.material.side = THREE.DoubleSide;
      }
    });
    return root;
  }

  async _loadModelTemplate(path) {
    if (this._modelCache.has(path)) return this._modelCache.get(path);
    const task = this._loadModelTemplateOnce(path);
    this._modelCache.set(path, task);
    return task;
  }

  async _loadModelTemplateOnce(path) {
    const url = this._modelUrl(path);
    const lower = path.toLowerCase();
    if (lower.endsWith('.glb') || lower.endsWith('.gltf')) {
      const gltf = await this._gltfLoader.loadAsync(url);
      return this._prepareLoadedModel(gltf.scene);
    }
    if (lower.endsWith('.obj')) {
      const mtlPath = path.replace(/\.obj$/i, '.mtl');
      try {
        const materials = await this._mtlLoader.loadAsync(this._modelUrl(mtlPath));
        materials.preload();
        const obj = await this._objLoader.setMaterials(materials).loadAsync(url);
        return this._prepareLoadedModel(obj);
      } catch {
        const obj = await this._objLoader.loadAsync(url);
        return this._prepareLoadedModel(obj);
      }
    }
    throw new Error(`Unsupported model format: ${path}`);
  }

  _fitModelToFootprint(template, f) {
    const model = template.clone(true);
    model.traverse((o) => {
      if (o.isMesh) o.userData.fromModelCache = true;
    });

    const targetW = (f.wMM || 500) * MM;
    const targetH = (f.hMM || 500) * MM;
    const targetD = (f.dMM || 500) * MM;

    const box = new THREE.Box3().setFromObject(model);
    const size = box.getSize(new THREE.Vector3());
    model.scale.set(
      size.x > 1e-6 ? targetW / size.x : 1,
      size.y > 1e-6 ? targetH / size.y : 1,
      size.z > 1e-6 ? targetD / size.z : 1,
    );
    model.updateMatrixWorld(true);

    const fitted = new THREE.Box3().setFromObject(model);
    model.position.x -= (fitted.min.x + fitted.max.x) / 2;
    model.position.y -= fitted.min.y;
    model.position.z -= (fitted.min.z + fitted.max.z) / 2;

    const cat = getFurniture(f.catalogId);
    if (cat?.kind === 'vehicle') tintVehicleBody(model, vehicleBodyColor(cat, f));
    return model;
  }

  _attachFurnitureModel(group, f, modelPath) {
    const gen = this._furnitureLoadGen;
    const placeholder = this._buildFurnitureBox(f);
    group.add(placeholder);

    this._loadModelTemplate(modelPath)
      .then((template) => {
        if (gen !== this._furnitureLoadGen || !group.parent) return;
        group.remove(placeholder);
        placeholder.geometry?.dispose();
        if (placeholder.material?._disposable) placeholder.material.dispose();
        const model = this._fitModelToFootprint(template, f);
        group.add(model);
      })
      .catch((err) => {
        console.warn('[Viewer3D] model load failed:', modelPath, err);
      });
  }

  _buildFurniture(f) {
    const cat = getFurniture(f.catalogId);
    const modelPath = cat?.model3d;
    const group = new THREE.Group();
    group.position.set(f.x * MM, (f.y || 0) * MM, f.z * MM);
    group.rotation.y = -((f.rotationDeg || 0) * Math.PI) / 180;
    group.scale.set(f.flipLR ? -1 : 1, 1, f.flipUD ? -1 : 1); // 反転は家具自身の向きが基準（回転より先に適用される）
    group.userData = { kind: 'furniture', roomId: null };

    if (cat?.procedural === 'bicycle') {
      group.add(buildBicycle3d(f));
      return group;
    }
    if (cat?.procedural?.startsWith('trike:')) {
      group.add(buildTrike3d(cat.procedural.slice(6), f));
      return group;
    }
    if (cat?.procedural === 'chest') {
      group.add(buildChest3d(f));
      return group;
    }
    if (cat?.procedural === 'colorbox') {
      group.add(buildColorBox3d(f));
      return group;
    }
    if (cat?.procedural === 'vacuum') {
      group.add(buildVacuum3d(f));
      return group;
    }
    if (cat?.procedural === 'piano') {
      group.add(buildPiano3d(f));
      return group;
    }
    if (cat?.procedural === 'pool') {
      group.add(buildPool3d(f));
      return group;
    }
    if (cat?.procedural?.startsWith('plant:')) {
      group.add(buildPlant3d(cat.procedural.slice(6), f));
      return group;
    }

    if (modelPath) {
      this._attachFurnitureModel(group, f, modelPath);
      return group;
    }

    group.add(this._buildFurnitureBox(f));
    return group;
  }

  // 階段の3D表示（1階分の高さまで上階へ突き抜け）
  _addWallPanel(group, cx, cy, cz, w, h, d, mat) {
    const geo = new THREE.BoxGeometry(w, h, d);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(cx, cy, cz);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    group.add(mesh);
  }

  _addStairTread(group, x, y, z, w, d, mat, treadThick = 0.04) {
    const geo = new THREE.BoxGeometry(w, treadThick, d);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(x, y, z);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    group.add(mesh);
  }

  _addStairRiser(group, x, y, z, w, h, d, mat) {
    if (h < 0.008) return;
    const geo = new THREE.BoxGeometry(w, h, d);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(x, y, z);
    mesh.castShadow = true;
    group.add(mesh);
  }

  /** 多角形の段（回り段用）。pts は階段ローカルの {x, z}、topY は段の上面の高さ */
  _addStairPolyTread(group, pts, topY, mat, treadThick = 0.04) {
    const cx = pts.reduce((a, p) => a + p.x, 0) / pts.length;
    const cz = pts.reduce((a, p) => a + p.z, 0) / pts.length;
    const k = 0.96; // 隣の段とのすき間
    const shape = new THREE.Shape(pts.map((p) => new THREE.Vector2(cx + (p.x - cx) * k, cz + (p.z - cz) * k)));
    const geo = new THREE.ExtrudeGeometry(shape, { depth: treadThick, bevelEnabled: false });
    geo.rotateX(Math.PI / 2); // 形の (x, y) → (x, z)、厚みは下向き
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.y = topY;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    group.add(mesh);
  }

  /**
   * L字（回り段）: +Z から直進し、最上部の正方形（一辺 = 短辺）を回り段 3 段で +X へ曲がる。
   * 最後の回り段が上階の床と同じ高さ。mirror なら −X へ曲がる（左右反転）。
   */
  _buildLWinderStair3D(group, w, d, h, mat, riserMat, mirror) {
    const s = Math.min(w, d);
    const straightLen = d - s;
    const nStraight = straightLen > 0.05 ? STAIR_TREADS.lWinder : 0;
    const nSteps = nStraight + 4; // 蹴上の数（最後は上階の床へ）
    const stepH = h / nSteps;
    const stepD = nStraight ? straightLen / nStraight : 0;
    const treadThick = 0.04;
    const treadW = w * 0.96;

    for (let i = 0; i < nStraight; i++) {
      const y = stepH * (i + 1) - treadThick / 2;
      const z = d / 2 - stepD * (i + 0.5);
      this._addStairTread(group, 0, y, z, treadW, stepD * 0.92, mat, treadThick);
      if (i > 0) this._addStairRiser(group, 0, stepH * i + stepH / 2, d / 2 - stepD * i, treadW, stepH, 0.012, riserMat);
    }

    const sx = mirror ? -1 : 1;
    const p = (x, z) => ({ x: x * sx, z });
    const yW = -d / 2 + s; // 直進部と回り段の境
    const pivot = p(w / 2, yW); // 内側の角（出口側の辺の、回り段の下端）
    const winders = [
      [pivot, p(-w / 2, yW), p(-w / 2, -d / 2 + s / 2)],
      [pivot, p(-w / 2, -d / 2 + s / 2), p(-w / 2, -d / 2), p(0, -d / 2)],
      [pivot, p(0, -d / 2), p(w / 2, -d / 2)],
    ];
    winders.forEach((pts, j) => this._addStairPolyTread(group, pts, stepH * (nStraight + 1 + j), mat, treadThick));
    this._addStairRiser(group, sx * w / 2, h - stepH / 2, -d / 2 + s / 2, 0.012, stepH, s * 0.96, riserMat);
  }

  /**
   * L字（下で回る）: +X 辺の下端から入り、最下部の正方形（一辺 = 短辺）を回り段 3 段で曲がって −Z へ直進する。
   * 最後の直進の段が上階の床と同じ高さ。mirror なら −X 辺から入る（左右反転）。
   */
  _buildLWinderBottomStair3D(group, w, d, h, mat, riserMat, mirror) {
    const s = Math.min(w, d);
    const straightLen = d - s;
    const nStraight = straightLen > 0.05 ? STAIR_TREADS.lWinder : 0;
    const nSteps = nStraight + 4; // 蹴上の数（最後は上階の床へ）
    const stepH = h / nSteps;
    const stepD = nStraight ? straightLen / nStraight : 0;
    const treadThick = 0.04;
    const treadW = w * 0.96;

    const sx = mirror ? -1 : 1;
    const p = (x, z) => ({ x: x * sx, z });
    const yW = d / 2 - s; // 直進部と回り段の境
    const pivot = p(w / 2, yW); // 内側の角（登り口側の辺の、回り段の上端）
    const winders = [
      [pivot, p(w / 2, d / 2), p(0, d / 2)],
      [pivot, p(0, d / 2), p(-w / 2, d / 2), p(-w / 2, d / 2 - s / 2)],
      [pivot, p(-w / 2, d / 2 - s / 2), p(-w / 2, yW)],
    ];
    winders.forEach((pts, j) => this._addStairPolyTread(group, pts, stepH * (j + 1), mat, treadThick));

    for (let i = 0; i < nStraight; i++) {
      const y = stepH * (4 + i) - treadThick / 2;
      const z = yW - stepD * (i + 0.5);
      this._addStairTread(group, 0, y, z, treadW, stepD * 0.92, mat, treadThick);
      this._addStairRiser(group, 0, stepH * (3 + i) + stepH / 2, yW - stepD * i, treadW, stepH, 0.012, riserMat);
    }
    this._addStairRiser(group, 0, h - stepH / 2, -d / 2, treadW, stepH, 0.012, riserMat);
  }

  /**
   * コの字（上下で回る）: +X 辺の下端から入り、回り段 3 段 → 直進 → 回り段 3 段で折り返して +X 辺の上端から抜ける。
   * 最後の回り段が上階の床と同じ高さ。mirror なら −X 辺から出入りする（左右反転）。
   */
  _buildUWinderStair3D(group, w, d, h, mat, riserMat, mirror) {
    const s = Math.min(w, d / 2);
    const straightLen = d - s * 2;
    const nStraight = straightLen > 0.05 ? STAIR_TREADS.uWinder : 0;
    const nSteps = nStraight + 7; // 蹴上の数（最後は上階の床へ）
    const stepH = h / nSteps;
    const stepD = nStraight ? straightLen / nStraight : 0;
    const treadThick = 0.04;
    const treadW = w * 0.96;

    const sx = mirror ? -1 : 1;
    const p = (x, z) => ({ x: x * sx, z });
    const yB = d / 2 - s; // 下の回り段と直進部の境
    const yT = -d / 2 + s; // 直進部と上の回り段の境
    const pivotB = p(w / 2, yB);
    const lower = [
      [pivotB, p(w / 2, d / 2), p(0, d / 2)],
      [pivotB, p(0, d / 2), p(-w / 2, d / 2), p(-w / 2, d / 2 - s / 2)],
      [pivotB, p(-w / 2, d / 2 - s / 2), p(-w / 2, yB)],
    ];
    lower.forEach((pts, j) => this._addStairPolyTread(group, pts, stepH * (j + 1), mat, treadThick));

    for (let i = 0; i < nStraight; i++) {
      const y = stepH * (4 + i) - treadThick / 2;
      const z = yB - stepD * (i + 0.5);
      this._addStairTread(group, 0, y, z, treadW, stepD * 0.92, mat, treadThick);
      this._addStairRiser(group, 0, stepH * (3 + i) + stepH / 2, yB - stepD * i, treadW, stepH, 0.012, riserMat);
    }

    const pivotT = p(w / 2, yT);
    const upper = [
      [pivotT, p(-w / 2, yT), p(-w / 2, -d / 2 + s / 2)],
      [pivotT, p(-w / 2, -d / 2 + s / 2), p(-w / 2, -d / 2), p(0, -d / 2)],
      [pivotT, p(0, -d / 2), p(w / 2, -d / 2)],
    ];
    upper.forEach((pts, j) => this._addStairPolyTread(group, pts, stepH * (nStraight + 4 + j), mat, treadThick));
    this._addStairRiser(group, sx * w / 2, h - stepH / 2, -d / 2 + s / 2, 0.012, stepH, s * 0.96, riserMat);
  }

  /**
   * コの字（中央が空く）: +X 辺の下端から −X へ直進 → 回り段 3 段 → −Z へ直進 → 回り段 3 段 → +X へ直進して +X 辺の上端から抜ける。
   * 最後の段が上階の床と同じ高さ。mirror なら −X 辺から出入りする（左右反転）。
   */
  _buildUOpenStair3D(group, w, d, h, mat, riserMat, mirror) {
    const nRun = STAIR_TREADS.uOpenLeg;
    const nMid = STAIR_TREADS.uOpenLeg;
    const nSteps = nRun + 3 + nMid + 3 + nRun + 1; // 蹴上の数（最後は上階の床へ）
    const stepH = h / nSteps;
    const stepX = (w / 2) / nRun;
    const stepZ = (d / 3) / nMid;
    const treadThick = 0.04;
    const bandD = d / 3;
    const colW = w / 2;

    const sx = mirror ? -1 : 1;
    const p = (x, z) => ({ x: x * sx, z });
    const yB = d / 6; // 下の帯と中央の境
    const yT = -d / 6; // 中央と上の帯の境

    // 下の帯（登り口から −X へ）
    for (let i = 0; i < nRun; i++) {
      const x = sx * (w / 2 - stepX * (i + 0.5));
      this._addStairTread(group, x, stepH * (i + 1) - treadThick / 2, d / 2 - bandD / 2, stepX * 0.92, bandD * 0.96, mat, treadThick);
      if (i > 0) this._addStairRiser(group, sx * (w / 2 - stepX * i), stepH * i + stepH / 2, d / 2 - bandD / 2, 0.012, stepH, bandD * 0.96, riserMat);
    }

    const pivotB = p(0, yB);
    const lower = [
      [pivotB, p(0, d / 2), p(-w / 4, d / 2)],
      [pivotB, p(-w / 4, d / 2), p(-w / 2, d / 2), p(-w / 2, d / 2 - bandD / 2)],
      [pivotB, p(-w / 2, d / 2 - bandD / 2), p(-w / 2, yB)],
    ];
    lower.forEach((pts, j) => this._addStairPolyTread(group, pts, stepH * (nRun + 1 + j), mat, treadThick));

    // 中央（−Z へ）
    const midBase = nRun + 3;
    for (let i = 0; i < nMid; i++) {
      this._addStairTread(group, sx * -w / 4, stepH * (midBase + i + 1) - treadThick / 2, yB - stepZ * (i + 0.5), colW * 0.96, stepZ * 0.92, mat, treadThick);
      this._addStairRiser(group, sx * -w / 4, stepH * (midBase + i) + stepH / 2, yB - stepZ * i, colW * 0.96, stepH, 0.012, riserMat);
    }

    const upperBase = midBase + nMid;
    const pivotT = p(0, yT);
    const upper = [
      [pivotT, p(-w / 2, yT), p(-w / 2, -d / 2 + bandD / 2)],
      [pivotT, p(-w / 2, -d / 2 + bandD / 2), p(-w / 2, -d / 2), p(-w / 4, -d / 2)],
      [pivotT, p(-w / 4, -d / 2), p(0, -d / 2)],
    ];
    upper.forEach((pts, j) => this._addStairPolyTread(group, pts, stepH * (upperBase + 1 + j), mat, treadThick));

    // 上の帯（+X へ。最後の段が上階の床と同じ高さ）
    const topBase = upperBase + 3;
    for (let i = 0; i < nRun; i++) {
      const x = sx * stepX * (i + 0.5);
      this._addStairTread(group, x, stepH * (topBase + i + 1) - treadThick / 2, -d / 2 + bandD / 2, stepX * 0.92, bandD * 0.96, mat, treadThick);
      this._addStairRiser(group, sx * stepX * i, stepH * (topBase + i) + stepH / 2, -d / 2 + bandD / 2, 0.012, stepH, bandD * 0.96, riserMat);
    }
    this._addStairRiser(group, sx * w / 2, h - stepH / 2, -d / 2 + bandD / 2, 0.012, stepH, bandD * 0.96, riserMat);
  }

  _buildStraightStair3D(group, w, d, h, mat, riserMat) {
    const nTreads = STAIR_TREADS.straight; // 2D の記号と同じ段の数
    const stepH = h / (nTreads + 1); // 最後の 1 段ぶんは上階の床へ上がる
    const stepD = d / nTreads;
    const treadThick = 0.04;
    const treadW = w * 0.96;

    for (let i = 0; i < nTreads; i++) {
      const y = stepH * (i + 1) - treadThick / 2;
      const z = d / 2 - stepD * (i + 0.5);
      this._addStairTread(group, 0, y, z, treadW, stepD * 0.92, mat, treadThick);
      if (i > 0) {
        const ry = stepH * i + stepH / 2;
        const rz = d / 2 - stepD * i;
        this._addStairRiser(group, 0, ry, rz, treadW, stepH, 0.012, riserMat);
      }
    }
    // 最上段から上階の床への蹴上
    this._addStairRiser(group, 0, h - stepH / 2, -d / 2, treadW, stepH, 0.012, riserMat);
  }

  /**
   * L字: +X 側の通路を +Z から直進し、角の正方形（通路の幅）を 45° の回り段 2 段で曲がって −X へ直進する。
   * 最後の 1 段ぶんは上階の床へ上がる。mirror なら右に曲がる（左右反転）。
   */
  _buildLStair3D(group, w, d, h, mat, riserMat, s, { nV, nH }, mirror) {
    const sx = mirror ? -1 : 1;
    const p = (x, z) => ({ x: x * sx, z });
    const xC = w / 2 - s; // 上の通路と角の境
    const zC = -d / 2 + s; // 下の通路と角の境
    const lenV = d - s;
    const lenH = w - s;
    const stepH = h / (STAIR_TREADS.lShape + 3); // 回り段 2 段と、上階の床へ上がる 1 段
    const stepV = nV ? lenV / nV : 0;
    const stepW = nH ? lenH / nH : 0;
    const treadThick = 0.04;
    const runW = s * 0.96;

    for (let i = 0; i < nV; i++) {
      this._addStairTread(group, sx * (w / 2 - s / 2), stepH * (i + 1) - treadThick / 2, d / 2 - stepV * (i + 0.5), runW, stepV * 0.92, mat, treadThick);
      if (i > 0) this._addStairRiser(group, sx * (w / 2 - s / 2), stepH * i + stepH / 2, d / 2 - stepV * i, runW, stepH, 0.012, riserMat);
    }
    const pivot = p(xC, zC); // 内側の角
    const winders = [
      [pivot, p(w / 2, zC), p(w / 2, -d / 2)],
      [pivot, p(w / 2, -d / 2), p(xC, -d / 2)],
    ];
    winders.forEach((pts, j) => this._addStairPolyTread(group, pts, stepH * (nV + 1 + j), mat, treadThick));
    for (let i = 0; i < nH; i++) {
      this._addStairTread(group, sx * (xC - stepW * (i + 0.5)), stepH * (nV + 3 + i) - treadThick / 2, -d / 2 + s / 2, stepW * 0.92, runW, mat, treadThick);
      this._addStairRiser(group, sx * (xC - stepW * i), stepH * (nV + 2 + i) + stepH / 2, -d / 2 + s / 2, 0.012, stepH, runW, riserMat);
    }
    this._addStairRiser(group, -sx * w / 2, h - stepH / 2, -d / 2 + s / 2, 0.012, stepH, runW, riserMat);
  }

  /** U字折返し: 向かって左側から登り、踊り場で折り返して右側を登る。mirror なら右側から登る（左右反転） */
  _buildUStair3D(group, w, d, h, mat, mirror) {
    const sx = mirror ? -1 : 1;
    const nSteps = Math.max(6, Math.min(18, Math.round(d * 2 / 0.23)));
    const nHalf = Math.max(3, Math.round(nSteps / 2));
    const stepH = h / nSteps;
    const treadThick = 0.04;
    const runW = w * 0.46;
    const landZ = -d * 0.325;
    const runDepth = (d / 2 - landZ) / nHalf;

    for (let i = 0; i < nHalf; i++) {
      const y = stepH * (i + 1) - treadThick / 2;
      const z = d / 2 - runDepth * (i + 0.5);
      this._addStairTread(group, -sx * w / 4, y, z, runW, runDepth * 0.92, mat, treadThick);
    }

    const landY = stepH * nHalf - treadThick / 2;
    this._addStairTread(group, 0, landY, landZ, w * 0.92, w * 0.35, mat, treadThick);

    for (let i = 0; i < nHalf; i++) {
      const stepIdx = nHalf + i + 1;
      const y = stepH * stepIdx - treadThick / 2;
      const z = landZ + runDepth * (i + 0.5);
      this._addStairTread(group, sx * w / 4, y, z, runW, runDepth * 0.92, mat, treadThick);
    }
    this._addStairTread(group, sx * w / 4, h - treadThick / 2, -d / 2 + runDepth * 0.46, runW, runDepth * 0.88, mat, treadThick);
  }

  /**
   * 階段の辺のうち外に面する区間へ外壁（外壁の厚さ・階段の高さ）を立てる（階段ローカル座標）。
   * @returns {Set<number>} 辺の全長が外壁になった辺の番号（0 = −Z, 1 = +X, 2 = +Z, 3 = −X）
   */
  _addStairExteriorWalls(group, stair, h, floor, mat) {
    const full = new Set();
    if (!floor) return full;
    const spans = M.stairExteriorWallSpans(stair, floor);
    if (!spans.length) return full;
    const w = stair.widthMM * MM;
    const d = stair.depthMM * MM;
    const t = M.wallThicknessPreset(this.store.current(), true) * MM;
    const corners = [[-w / 2, -d / 2], [w / 2, -d / 2], [w / 2, d / 2], [-w / 2, d / 2]];
    const normals = [[0, -1], [1, 0], [0, 1], [-1, 0]];
    const eps = 1e-6;
    // 角で隣の辺も外壁なら、角のすき間（t × t）を埋めるよう延ばす
    const reachesStart = (edge) => spans.some((s) => s.edge === edge && s.t0 < eps);
    const reachesEnd = (edge) => spans.some((s) => s.edge === edge && s.t1 > 1 - eps);
    for (const { edge, t0, t1 } of spans) {
      if (t0 < eps && t1 > 1 - eps) full.add(edge);
      const [ax, az] = corners[edge];
      const [bx, bz] = corners[(edge + 1) % 4];
      const [nx, nz] = normals[edge];
      const len = Math.hypot(bx - ax, bz - az);
      const extStart = t0 < eps && reachesEnd((edge + 3) % 4) ? t : 0;
      const extEnd = t1 > 1 - eps && reachesStart((edge + 1) % 4) ? t : 0;
      const ux = (bx - ax) / len;
      const uz = (bz - az) / len;
      const s0 = t0 * len - extStart;
      const s1 = t1 * len + extEnd;
      const cx = ax + ux * (s0 + s1) / 2 + nx * t / 2;
      const cz = az + uz * (s0 + s1) / 2 + nz * t / 2;
      const along = s1 - s0;
      if (nx !== 0) this._addWallPanel(group, cx, h / 2, cz, t, h, along, mat);
      else this._addWallPanel(group, cx, h / 2, cz, along, h, t, mat);
    }
    return full;
  }

  /**
   * 登り口・降り口以外を壁で囲む。
   * @param {Set<number>} [skipEdges] 外壁を立てた辺（内側の囲い壁は省く）
   * @param {boolean} [mirror] L字（回り段）を左右反転しているか
   */
  _addStairEnclosureWalls(group, w, d, h, stairType, wallMat, skipEdges = new Set(), mirror = false, legW = 0) {
    const t = 0.12;
    const wh = h;
    // edge: この囲い壁が沿う階段の辺（0 = −Z, 1 = +X, 2 = +Z, 3 = −X）
    const panel = (edge, cx, cz, pw, pd) => {
      if (skipEdges.has(edge)) return;
      this._addWallPanel(group, cx, wh / 2, cz, pw, wh, pd, wallMat);
    };

    if (stairType === 'straight') {
      panel(3, -w / 2 - t / 2, 0, t, d);
      panel(1, w / 2 + t / 2, 0, t, d);
      return;
    }

    if (stairType === 'l_winder') {
      // 登り口 +Z と、出口側の辺の上端（回り段の正方形）は開口。反対側の辺・上の辺・出口側の辺の下側を囲う
      const s = Math.min(w, d);
      const sx = mirror ? -1 : 1;
      const [outerEdge, exitEdge] = mirror ? [1, 3] : [3, 1];
      panel(outerEdge, -sx * (w / 2 + t / 2), 0, t, d);
      panel(0, 0, -d / 2 - t / 2, w, t);
      if (d - s > 0.01) panel(exitEdge, sx * (w / 2 + t / 2), s / 2, t, d - s);
      return;
    }

    if (stairType === 'l_winder_bottom') {
      // 登り口（横の辺の下端）と上の辺は開口。反対側の辺・下の辺・登り口側の辺の上側を囲う
      const s = Math.min(w, d);
      const sx = mirror ? -1 : 1;
      const [outerEdge, entryEdge] = mirror ? [1, 3] : [3, 1];
      panel(outerEdge, -sx * (w / 2 + t / 2), 0, t, d);
      panel(2, 0, d / 2 + t / 2, w, t);
      if (d - s > 0.01) panel(entryEdge, sx * (w / 2 + t / 2), -s / 2, t, d - s);
      return;
    }

    if (stairType === 'u_winder') {
      // 出入り口の辺の上端と下端は開口。反対側の辺・上の辺・下の辺・出入り口の辺の中ほどを囲う
      const s = Math.min(w, d / 2);
      const sx = mirror ? -1 : 1;
      const [outerEdge, openEdge] = mirror ? [1, 3] : [3, 1];
      panel(outerEdge, -sx * (w / 2 + t / 2), 0, t, d);
      panel(0, 0, -d / 2 - t / 2, w, t);
      panel(2, 0, d / 2 + t / 2, w, t);
      if (d - s * 2 > 0.01) panel(openEdge, sx * (w / 2 + t / 2), 0, t, d - s * 2);
      return;
    }

    if (stairType === 'u_open') {
      // 出入り口の辺の上端と下端は開口。反対側の辺・上の辺・下の辺と、空いている所の 3 方を囲う
      const sx = mirror ? -1 : 1;
      panel(mirror ? 1 : 3, -sx * (w / 2 + t / 2), 0, t, d);
      panel(0, 0, -d / 2 - t / 2, w, t);
      panel(2, 0, d / 2 + t / 2, w, t);
      // 空いている所の壁は外壁の有無によらず立てる（辺番号なし）
      panel(-1, sx * t / 2, 0, t, d / 3);
      panel(-1, sx * w / 4, -d / 6 + t / 2, w / 2, t);
      panel(-1, sx * w / 4, d / 6 - t / 2, w / 2, t);
      return;
    }

    if (stairType === 'l_shape') {
      // 登り口（下の通路の端）と出口（上の通路の端）は開口。外側の 2 辺と、空いている角の 2 辺を囲う
      const sx = mirror ? -1 : 1;
      panel(mirror ? 3 : 1, sx * (w / 2 + t / 2), 0, t, d);
      panel(0, 0, -d / 2 - t / 2, w, t);
      // 空いている角の壁は外壁の有無によらず立てる（辺番号なし）
      panel(-1, sx * (w / 2 - legW - t / 2), legW / 2, t, d - legW);
      panel(-1, -sx * legW / 2, -d / 2 + legW + t / 2, w - legW, t);
      return;
    }

    if (stairType === 'u_shape') {
      panel(3, -w / 2 - t / 2, 0, t, d);
      panel(1, w / 2 + t / 2, 0, t, d);
      panel(0, 0, -d / 2 - t / 2, w, t);
      return;
    }

  }

  _buildStair(stair, riseMM, sourceFloor) {
    const w = stair.widthMM * MM;
    const d = stair.depthMM * MM;
    const h = riseMM * MM;
    const rot = -(stair.rotationDeg || 0) * Math.PI / 180;
    const stairType = stair.type || 'straight';

    const group = new THREE.Group();
    group.position.set(stair.x * MM, 0, stair.z * MM);
    group.rotation.y = rot;
    group.userData = { kind: 'stair', floorId: sourceFloor?.id || null };

    const mat = new THREE.MeshStandardMaterial({
      color: 0xd4b896, roughness: 0.82, metalness: 0.0,
    });
    const riserMat = new THREE.MeshStandardMaterial({
      color: 0xc9ad88, roughness: 0.88, metalness: 0.0,
    });
    const wallMat = this._materials?.wall || new THREE.MeshStandardMaterial({
      color: 0xd8dce2, roughness: 0.92, metalness: 0.0,
    });

    switch (stairType) {
      case 'l_winder':
        this._buildLWinderStair3D(group, w, d, h, mat, riserMat, !!stair.mirror);
        break;
      case 'l_winder_bottom':
        this._buildLWinderBottomStair3D(group, w, d, h, mat, riserMat, !!stair.mirror);
        break;
      case 'u_winder':
        this._buildUWinderStair3D(group, w, d, h, mat, riserMat, !!stair.mirror);
        break;
      case 'u_open':
        this._buildUOpenStair3D(group, w, d, h, mat, riserMat, !!stair.mirror);
        break;
      case 'l_shape':
        this._buildLStair3D(group, w, d, h, mat, riserMat, M.stairLegWidthMM(stair) * MM,
          lShapeTreadSplit(stair.widthMM, stair.depthMM, M.stairLegWidthMM(stair)), !!stair.mirror); // 振り分けは 2D と同じく mm で計算
        break;
      case 'u_shape':
        this._buildUStair3D(group, w, d, h, mat, !!stair.mirror);
        break;
      default:
        this._buildStraightStair3D(group, w, d, h, mat, riserMat);
        break;
    }

    const exteriorEdges = this._addStairExteriorWalls(group, stair, h, sourceFloor, this._materials.wall);
    this._addStairEnclosureWalls(group, w, d, h, stairType, wallMat, exteriorEdges, !!stair.mirror, M.stairLegWidthMM(stair) * MM);
    return group;
  }

  // ---- 太陽光の更新（フェーズB） -------------------------------------------
  // @param doy 通日(1-365) @param hour 時刻(0-23)
  updateSun(doy, hour) {
    if (!this._inited) return;
    const plan = this.store.current();
    const lat = plan?.meta?.lat ?? DEFAULT_LAT;
    const lng = plan?.meta?.lng ?? DEFAULT_LNG;
    const date = dateFromDayOfYear(doy);
    const pos = getSunPosition(date, hour, lat, lng);

    if (pos.altitudeDeg <= 0) {
      // 夜間: 太陽光を消灯（環境光は残す）
      this.sun.visible = false;
      this.scene.background = new THREE.Color(0xcdd6e3);
      return;
    }
    this.sun.visible = true;
    this.scene.background = new THREE.Color(0xeef1f4);

    const dir = sunDirection(pos.azimuthDeg, pos.altitudeDeg); // 世界座標（X=東,Z=南）
    const dist = 45;
    const c = this._center || new THREE.Vector3();
    this.sun.target.position.copy(c);
    this.sun.target.updateMatrixWorld();
    this.sun.position.set(
      c.x + dir.x * dist,
      c.y + dir.y * dist,
      c.z + dir.z * dist,
    );
    // 高度が低いほど弱める
    const t = Math.min(1, pos.altitudeDeg / 40);
    this.sun.intensity = 0.4 + 0.9 * t;
  }

  /**
   * 各部屋の本日（指定通日）の直射日照時間を集計する。
   *
   * デフォルト遮蔽型：室内は原則ふさがれ、窓・開口から見える太陽のみカウント。
   * 天井なし部屋（バルコニー・吹抜け等）は開口または上空への直射も許可。
   *
   * @returns {{ [roomId:string]: number }} 直射時間（時間/日）
   */
  computeDaylight(doy) {
    const plan = this.store.current();
    const result = {};
    if (!plan) return result;
    M.ensureWallRoomIds(plan);
    const lat = plan.meta?.lat ?? DEFAULT_LAT;
    const lng = plan.meta?.lng ?? DEFAULT_LNG;
    const azRad = (plan.site?.azimuth || 0) * Math.PI / 180;
    const date = dateFromDayOfYear(doy);

    const dirs = [];
    for (let h = 0; h < 24; h++) {
      const pos = getSunPosition(date, h, lat, lng);
      if (pos.altitudeDeg <= 0) { dirs.push(null); continue; }
      const dw = sunDirection(pos.azimuthDeg, pos.altitudeDeg);
      dirs.push(new THREE.Vector3(dw.x, dw.y, dw.z).applyAxisAngle(Y_AXIS, -azRad).normalize());
    }

    const occ = this._buildOccluder();
    const ray = new THREE.Raycaster();
    ray.far = 500;
    const origin = new THREE.Vector3();

    for (const floor of plan.floors) {
      const baseY = (floor.level || 0) * (floor.ceilingHeightMM || 2400) * MM;
      for (const room of floor.rooms) {
        if (!room.polygon || room.polygon.length < 3) { result[room.id] = 0; continue; }
        const c = M.polygonCentroid(room.polygon);
        origin.set(c.x * MM, baseY + 1.2, c.z * MM);
        let hours = 0;
        for (let h = 0; h < 24; h++) {
          const dir = dirs[h];
          if (!dir) continue;
          if (this._roomAdmitsSunHour(room, floor, baseY, dir, ray, occ)) hours++;
        }
        result[room.id] = hours;
      }
    }

    occ.traverse((o) => { if (o.geometry) o.geometry.dispose(); });
    return result;
  }

  _fitCamera() {
    const box = new THREE.Box3().setFromObject(this.root);
    if (box.isEmpty()) {
      this.controls.target.set(4, 0, 4);
      this.camera.position.set(10, 10, 14);
      return;
    }
    const center = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3());
    const radius = Math.max(size.x, size.z, 3);
    this.controls.target.copy(center);
    this.camera.position.set(center.x + radius * 1.1, radius * 1.0 + 4, center.z + radius * 1.3);
    this.controls.update();
  }

  // 外部から「全体表示」要求
  resetView() {
    this._fitCamera();
  }
}
