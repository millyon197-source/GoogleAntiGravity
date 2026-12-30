import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { TransformControls } from 'three/addons/controls/TransformControls.js';
import { ColladaLoader } from 'three/addons/loaders/ColladaLoader.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import {
  MeshLoader,
  X4DDSLoader,
  adaptTransformControls,
  getTransformControlsHelper,
  resolveTextureForModel,
  loadModuleMesh,
  disposeModuleGeometry,
  releaseUnusedTemplates,
  shareModuleMaterials,
  castsShadow,
  applyTexturesToMeshGroup,
  getRaceGlowColor,
  getRaceHullColor,
  loadDdsTexture,
  releaseTextureData,
  applyUvTrack,
  loadBinaryModel,
  loadColladaModel,
  loadCachedScene,
  loadModuleAniClips,
  SceneCacheDecoder,
  computeModuleGroupRotation,
  computeX4RotationFromModuleGroup,
  CameraController,
  TransformGizmoCoordinator
} from '@x4/adapter-three';
import {
  createProceduralModule,
  getModuleCategory,
  getFriendlyName,
  CATEGORY_COLORS,
  MACRO_TO_NAME_DB,
  lookupModuleBounds,
  getInitialModuleSize,
  getInitialModuleDimensions,
  habitatSizeOnGrid,
  getInitialModuleBounds,
  getModuleSnapPoints,
  createDaeAssetIndex,
  isPierHarbor
} from '@x4/catalog';
import DAE_HASH_TABLE from '../dae_hash_table.json' with { type: 'json' };
import {
  getCurrentPlotConfig,
  setPlotConfig,
  DEFAULT_PLOT_CONFIG,
  getPlotBoundingBox,
  isBlueprintModeActive,
  setBlueprintModeActive,
  minimizePlotPill,
  getLayerPlacementCategoryOrder,
  sortModulesByLayerCategoryOrder,
  clampModulePositionToPlot,
  doBoxesOverlap,
  ensureNoBoundingBoxOverlaps,
  moveMovingModuleOutsideOverlap,
  getDocksVerticalOrientation,
  setDocksVerticalOrientation,
  applyDocksVerticalOrientation,
  isDocksVerticalAppliedToCurrentPlan,
  resetDocksVerticalAppliedToCurrentPlan,
  isDocks1Present,
  getDocksPerimeterSelections,
  setDocksPerimeterSelections,
  applyDocksPerimeterPlacement,
  keepModulesInsidePlot,
  clearPierProngCorridors,
  clearSnapGroupsFromPierZones,
  resolveSnapGroupOverlaps,
  piersIgnoreEachOther,
  isPierMount,
  followsPier,
  moveModulesClear,
  getPierProngCorridors,
  separatePierZones,
  placeModulesAroundDocks,
  isDockOrPierModule,
  getPierClampTunnelShapes,
  CROSS_SPINE,
  ADD_STRUCTURES,
  isStructureDecorator,
  orientPierLanesOutward,
  getActiveActionableElements,
  getDecoratorSteps,
  layersSteerPattern,
  getListedLayerCategories,
  renderDisplayPanel,
  isPatternDecorator
} from './module-display-panel.js';
import { PlotBounds } from '../packages/domain/src/value-objects/plot-bounds.js';
import { detectStationPatterns, placeStationPattern } from '../packages/domain/src/services/station-pattern.js';
import { crossAt, straightPieces, placeCrossSpine, sideSpots, placeJoiningCrosses } from '../packages/domain/src/services/joining-crosses.js';
import { placeLayersBlock, splitByLayers } from '../packages/domain/src/services/layers-block.js';

/**
 * A copy of a loaded module (or part) that shares its geometry and materials, for many alike ones: far
 * quicker than loading each. What userData refers to or does (billboard switches, sign meshes) is the
 * original's own and is left out; three's clone() cannot copy it.
 */
function copyModuleSharing(source) {
  const all = source.userData;
  source.userData = {};
  const copy = source.clone(false);
  source.userData = all;
  for (const [k, v] of Object.entries(all)) if (v === null || ['string', 'number', 'boolean'].includes(typeof v)) copy.userData[k] = v;
  for (const hook of ['onBeforeRender', 'onAfterRender']) if (Object.hasOwn(source, hook)) copy[hook] = source[hook];
  for (const child of source.children) copy.add(copyModuleSharing(child));
  return copy;
}

/** A plain copy of a box ({min, max}), to slide without touching the original. */
const v3box = (b) => ({ min: { x: b.min.x, y: b.min.y, z: b.min.z }, max: { x: b.max.x, y: b.max.y, z: b.max.z } });
import PART_MAIN_OFFSETS from './part-main-offsets.json' with { type: 'json' };
import TEXTURE_LOOKUPS from './texture-lookups.json' with { type: 'json' };
import COMPONENT_OFFSETS from './component-offsets.json' with { type: 'json' };
import COMPONENT_PART_PARENTS from './component-part-parents.json' with { type: 'json' };
import PIER_LANE_BOXES from './pier-lane-boxes.json' with { type: 'json' };
import { pairModulesAtSnaps } from './snap-pairing.js';
import SNAP_FACINGS from './snap-facings.json' with { type: 'json' };

/** A snap point's hull normal [x, y, z] in X4 component space (snap-facings.json), or null. */
function getSnapFacing(macro, snapName) {
  const key = (macro || '').toLowerCase().trim();
  const entry = SNAP_FACINGS[key] || SNAP_FACINGS[key.replace(/_macro$/, '') + '_macro'];
  return entry?.[snapName] || null;
}

function sendLogToVSC(msg, type = 'log') {
  if (type === 'warn') {
    console.warn(msg);
  } else if (type === 'error') {
    console.error(msg);
  } else {
    console.log(msg);
  }
  // Only warnings and errors go to the dev-server terminal: a large plan logs thousands of progress
  // lines, and one request each slowed the load.
  if (type === 'warn' || type === 'error') {
    fetch(`/api/log?msg=${encodeURIComponent(msg)}&type=${type}`).catch(() => {});
  }
}

const daeAssetIndex = createDaeAssetIndex(DAE_HASH_TABLE);

/**
 * Most lights the modules of a plan switch on (forcefield and glow parts bring their own point lights).
 * three writes the lighting code out once per light in every lit shader, and compiling grows faster
 * than the light count: on D3D11 one material took 0.07 s with 4 lights, 0.22 s with 16 and 1.2 s
 * with 64. Prod Max brings 146, so the first frame after its load compiled for minutes and the page
 * hung. The rest stay off (flagged userData.offToLimitLights); their glow textures still show.
 */
export const MAX_MODULE_LIGHTS = 16;

/**
 * Up to `max` items spread evenly over `items`, in order.
 * @template T
 * @param {T[]} items
 * @param {number} max
 * @returns {T[]}
 */
export function pickEvenly(items, max) {
  if (items.length <= max) return items.slice();
  const picked = [];
  for (let i = 0; i < max; i++) picked.push(items[Math.floor((i * items.length) / max)]);
  return picked;
}

// Module types drawn as placeholders in the current plan load get " (Procedural)" appended to
// their display name. The original names are kept here so the next load can restore them;
// otherwise one failed load (e.g. a dev-server restart mid-load) labelled the type for the session.
const PROCEDURAL_SUFFIX = ' (Procedural)';
const proceduralLabelOriginals = new Map();

/** Marks a module type as drawn with a placeholder in the current load. */
export function labelModuleAsProcedural(macro, fallbackName) {
  if (proceduralLabelOriginals.has(macro)) return;
  const name = MACRO_TO_NAME_DB[macro] || fallbackName;
  proceduralLabelOriginals.set(macro, MACRO_TO_NAME_DB[macro]);
  if (!name.endsWith(PROCEDURAL_SUFFIX)) MACRO_TO_NAME_DB[macro] = name + PROCEDURAL_SUFFIX;
}

/** Restores the names changed by labelModuleAsProcedural (called when a new plan load starts). */
export function resetProceduralLabels() {
  for (const [macro, original] of proceduralLabelOriginals) {
    if (original === undefined) delete MACRO_TO_NAME_DB[macro];
    else MACRO_TO_NAME_DB[macro] = original;
  }
  proceduralLabelOriginals.clear();
}

/**
 * Main Three.js station viewer and interaction controller.
 */
export class StationViewer {
  /**
   * @param {HTMLElement} containerElement DOM container where the WebGL canvas is mounted.
   * @param {(index: number|null) => void} onModuleSelectedCallback Callback fired when a module is selected.
   */
  constructor(containerElement, onModuleSelectedCallback) {
    this.container = containerElement;
    this.onModuleSelected = onModuleSelectedCallback;

    this.scene = null;
    this.camera = null;
    this.renderer = null;
    this.controls = null;
    this.raycaster = new THREE.Raycaster();
    this.mouse = new THREE.Vector2();

    this.modulesGroup = new THREE.Group();
    this.selectionHelper = null;
    this.dimensionOverlayGroup = null;
    this.selectedModuleIndex = null;
    this.transformControls = null;
    this.transformControlsRotate = null;
    this.onModuleMoved = null;
    this.onModuleRotated = null;
    this.onMoveCommitted = null;
    this.dragStartPosition = null;
    this.dragStartRotation = null;
    this._isGizmoDragging = false;
    this.hasGizmoMoved = false;
    this.gizmoActiveType = null;
    this.isCommittingMove = false;
    this.lastDragAxis = null;
    this.gizmoMode = 'combined';
    this.starfield = null;
    this.gridHelper = null;
    this.majorGridHelper = null;
    this.plotBounds = null;
    this.stationPlotGroup = null;
    this.orientationHelper = null;

    this.animationFrameId = null;
    this.clock = new THREE.Clock();

    // Configuration settings
    this.showGrid = true;
    this.showOrientation = false;
    this.showDimensions = true;
    this.showSnapPoints = true;
    this.showPierExclusionZones = true;
    this.pierExclusionZonesGroup = null;
    this._pierZonesKey = null;
    this.snapDots = [];
    this.snapPointGeometry = new THREE.SphereGeometry(1, 14, 14);
    this.snapPointMaterial = new THREE.MeshBasicMaterial({
      color: 0xFF1744,
      depthTest: true,
      transparent: true,
      opacity: 0.95
    });
    this.wireframeMode = false;
    this.ghostMode = false;
    this.hiddenMacros = new Set();
    // Per-module component (asset file) selections: index -> { macro, files[] }
    this.moduleComponentSelections = new Map();
    this.currentPlan = null;
    this.currentBuildProgressPercentage = 100;
    this.highlightHelpers = [];
    this.isColorized = false;
    this.colladaLoader = new ColladaLoader();
    this.ddsLoader = new X4DDSLoader(); // stock DDS formats + BC4/BC5 (ATI1/ATI2)
    this.composer = null;
    this.bloomPass = null;
    this.bloomEnabled = true;
    this.bloomStrength = 0.35;
    this.bloomRadius = 0.35;
    this.bloomThreshold = 0.85;
    this.glowingEmissiveIntensity = 2.2;
    this.textureCache = new Map();
    this.animatedTextures = [];
    // Textures for what the resolver rules leave untextured (scripts/generate_texture_lookups.mjs)
    this.textureLookups = TEXTURE_LOOKUPS;
    // Pier lane volumes from the pier XML, for piers without a lane model (generate_pier_lanes.js)
    this.pierLaneBoxes = PIER_LANE_BOXES;
    this.animatedParts = [];
    this.haltedModuleAnimations = new Set();
    this.componentsToggledModuleIndex = null;
    this.meshLoader = new MeshLoader();
    this.sceneCacheDecoder = new SceneCacheDecoder(); // .x4scene files decoded off the main thread
    this.colladaCache = new Map();
    this.isGridAtComponentScale = false;
    this.cameraTransitionAnimId = null;
    this.plotCornerHandles = [];
    this.isPlotCornerDragging = false;
    this.plotDragDotData = null;
    this.plotDragStartConfig = null;
    this.plotDragStartWorldPos = null;
    this.plotDragPlane = null;
    this.plotDragHasChanged = false;
    this.hoveredCornerDot = null;
    this.floatingHudTimeout = null;
    this.arePlotCornersVisible = false;
    this.plotDragLockedAxis = null;
    this.gizmoTargetModuleIndex = null;
    this.isMiddleMouseSelecting = false;
    this.selectionBoxStart = null;
    this.selectionBoxEl = null;
    this.middlePointerId = null;
    this.selectedModules = [];
    this.selectedModuleIndices = [];
    this.multiSelectionHelpers = [];
    this.multiSelectPivot = null;
    this.pivotDragStart = null;
    this.pendingCenterAction = null;
    this.onMultiModulesSelected = null;
    this.onUndoHistoryCollapse = null;
    this.isLeftShiftDown = false;
    this.isRightShiftDown = false;
    this.isShiftDown = false;
    this.lastPointerDownEvent = null;
    this.shiftSnapApplied = false;
    this.dragStartCollectiveBox = null;
    this.pendingSingleModule = null;
    this.fefbModuleIndex = null;
    this.gizmoWorldOffset = new THREE.Vector3(0, 0, 0);
    this.gizmoCoordinator = null;
    this.cameraController = null;

    this.init();
  }

  init() {
    if (typeof window !== 'undefined') {
      window.THREE = THREE;
    }
    const width = this.container.clientWidth;
    const height = this.container.clientHeight;

    // 1. Scene setup
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x060814); // Deep space blue/black

    // 2. Camera setup
    this.camera = new THREE.PerspectiveCamera(60, width / height, 1, 30000);
    this.camera.position.set(400, 300, 600);

    // 3. Renderer setup
    // stencil: anim_cross masks anim_arrows (see applyArrowMasks)
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false, stencil: true });
    this.renderer.setSize(width, height, false);
    // The canvas always fills its container; onWindowResize matches the drawing buffer to it
    Object.assign(this.renderer.domElement.style, { display: 'block', width: '100%', height: '100%' });
    this.renderer.setPixelRatio(window.devicePixelRatio);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.0;
    
    // Clear container and append canvas
    this.container.innerHTML = '';
    this.container.appendChild(this.renderer.domElement);

    // Setup Bloom Post-Processing (applies Gaussian blur filter over glowing lights keeping bloom smooth)
    this.initBloomComposer(width, height);

    // 4. Orbit Controls
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.05;
    this.controls.maxDistance = 2000000;
    this.controls.minDistance = 10;
    this.controls.enableZoom = true;
    this.controls.zoomSpeed = 1.0;
    this.controls.zoomToCursor = true;
    this.controls.screenSpacePanning = true;
    this.controls.mouseButtons = {
      LEFT: THREE.MOUSE.ROTATE,
      MIDDLE: null,
      RIGHT: THREE.MOUSE.PAN
    };

    this.controls.addEventListener('change', () => {
      if (this.isGizmoAttached() && this._isZooming) {
        this.ensureActiveGizmoVisible({ isZooming: true });
      }
    });

    // Helper to start tracking a translation move
    const onTranslateStart = () => {
      const target = this.transformControls?.object;
      if (!target) return;
      if (this.transformControls.axis === 'XYZ') {
        this.transformControls.dragging = false;
        this._isGizmoDragging = false;
        this.controls.enabled = true;
        this.showCenterModulesModal();
        return;
      }
      if (this.cameraTransitionAnimId) {
        cancelAnimationFrame(this.cameraTransitionAnimId);
        this.cameraTransitionAnimId = null;
      }
      if (this._isGizmoDragging && this.gizmoActiveType === 'move') {
        return;
      }
      this._isGizmoDragging = true;
      this.gizmoActiveType = 'move';
      this.hasGizmoMoved = false;
      this.lastDragAxis = this.transformControls?.axis || null;

      if (this.gizmoWorldOffset && this.gizmoWorldOffset.lengthSq() > 0.0001) {
        if (this.transformControls?.worldPositionStart) {
          this.transformControls.worldPositionStart.add(this.gizmoWorldOffset);
        }
        if (this.transformControls?.pointStart) {
          this.transformControls.pointStart.sub(this.gizmoWorldOffset);
        }
      }

      // Compute and record the collective bounding box at drag start
      const targetModules = (target === this.multiSelectPivot)
        ? this.selectedModules
        : [target];

      this.dragStartCollectiveBox = new THREE.Box3();
      targetModules.forEach(mod => {
        const b = this.getModuleWorldBoundingBox(mod);
        if (b && !b.isEmpty()) {
          this.dragStartCollectiveBox.union(b);
        } else {
          this.dragStartCollectiveBox.union(new THREE.Box3().setFromObject(mod));
        }
      });

      if (target === this.multiSelectPivot) {
        this.pivotDragStart = this.multiSelectPivot.position.clone();
        this.multiSelectPivot.userData.dragStartPos = this.multiSelectPivot.position.clone();
        this.selectedModules.forEach(mod => {
          mod.userData.multiDragStartPos = mod.position.clone();
        });
      } else {
        target.userData.multiDragStartPos = target.position.clone();
        const mod = this.currentPlan?.modules?.find(m => m.index === target.userData.index);
        this.dragStartPosition = mod && mod.position ? {
          x: Math.round(mod.position.x),
          y: Math.round(mod.position.y),
          z: Math.round(mod.position.z)
        } : {
          x: Math.round(target.position.x),
          y: Math.round(target.position.y),
          z: Math.round(-target.position.z)
        };
      }

      // If Left-Shift is depressed when an axis handle is selected/clicked
      if (this.isLeftShiftActive(this.lastPointerDownEvent)) {
        const dir = this.getGizmoSelectedDirection(this.lastPointerDownEvent);
        if (dir) {
          const delta = this.moveModulesFlushToPlotBBAxis(dir, false);
          if (delta && delta.lengthSq() > 0) {
            this.hasGizmoMoved = true;
            this.shiftSnapApplied = true;
            if (this.transformControls && this.transformControls.object) {
              this.transformControls._positionStart?.copy(this.transformControls.object.position);
              this.transformControls.worldPositionStart?.copy(this.transformControls.object.position);
            }
          }
        }
      }
    };

    // Helper to start tracking a rotation move
    const onRotateStart = () => {
      const target = this.transformControlsRotate?.object;
      if (!target) return;
      if (this.cameraTransitionAnimId) {
        cancelAnimationFrame(this.cameraTransitionAnimId);
        this.cameraTransitionAnimId = null;
      }
      if (this._isGizmoDragging && this.gizmoActiveType === 'rotate') {
        return;
      }
      this._isGizmoDragging = true;
      this.gizmoActiveType = 'rotate';
      this.hasGizmoMoved = false;
      this.lastDragAxis = this.transformControls?.axis || null;

      if (this.gizmoWorldOffset && this.gizmoWorldOffset.lengthSq() > 0.0001) {
        if (this.transformControlsRotate?.worldPositionStart) {
          this.transformControlsRotate.worldPositionStart.add(this.gizmoWorldOffset);
        }
        if (this.transformControlsRotate?.pointStart) {
          this.transformControlsRotate.pointStart.sub(this.gizmoWorldOffset);
        }
      }

      const mod = this.currentPlan?.modules?.find(m => m.index === target.userData.index);
      this.dragStartRotation = mod && mod.rotation ? {
        yaw: mod.rotation.yaw,
        pitch: mod.rotation.pitch,
        roll: mod.rotation.roll
      } : this.getModuleCalculatedRotation(target.userData.index);
    };

    // 4.1 Transform Controls (3D Axis Translation Gizmo)
    this.transformControls = new TransformControls(this.camera, this.renderer.domElement);
    this.transformControls.setMode('translate');
    this.transformControls.size = 0.85;
    this.transformControls.space = 'world';
    this.setupTransformControlsOverride(this.transformControls);

    // Style center transform diamond (XYZ handle)
    const setupCenterDiamond = (tc) => {
      const gizmoTranslate = tc._gizmo?.gizmo?.['translate'];
      const pickerTranslate = tc._gizmo?.picker?.['translate'];
      if (gizmoTranslate && gizmoTranslate['XYZ']) {
        gizmoTranslate['XYZ'].forEach(child => {
          child.name = 'center_diamond_handle';
          if (child.material) {
            child.material.color.setHex(0x00F5FF);
            child.material.opacity = 0.95;
            child.material.transparent = true;
            child.material.depthTest = false;
          }
          child.scale.set(1.5, 1.5, 1.5);
        });
      }
      if (pickerTranslate && pickerTranslate['XYZ']) {
        pickerTranslate['XYZ'].forEach(child => {
          child.name = 'center_diamond_picker';
          child.scale.set(2.0, 2.0, 2.0);
        });
      }
    };
    setupCenterDiamond(this.transformControls);
    this.pointGizmoZForward(this.transformControls);

    this.scene.add(getTransformControlsHelper(this.transformControls));

    this.transformControls.addEventListener('mouseDown', onTranslateStart);
    this.transformControls.addEventListener('mouseUp', () => this.handleModuleDragEnd());
    this.transformControls.addEventListener('dragging-changed', (event) => {
      this.controls.enabled = !event.value;
      if (this.transformControlsRotate) {
        this.transformControlsRotate.enabled = !event.value;
      }
      if (event.value) {
        onTranslateStart();
      } else {
        this.handleModuleDragEnd();
      }
    });

    this.transformControls.addEventListener('change', () => {
      if (this.transformControls.dragging && this.transformControls.object) {
        this.hasGizmoMoved = true;
        this.handleModuleDragging();
      }
    });
    this.transformControls.addEventListener('objectChange', () => {
      this.hasGizmoMoved = true;
      this.handleModuleDragging();
    });

    // 4.2 Transform Controls (3D Rotation Rings Gizmo: Yaw, Pitch, Roll)
    this.transformControlsRotate = new TransformControls(this.camera, this.renderer.domElement);
    this.transformControlsRotate.setMode('rotate');
    this.transformControlsRotate.size = 0.85;
    this.transformControlsRotate.space = 'local';
    this.setupTransformControlsOverride(this.transformControlsRotate);

    // Hide outer screen-space trackball rings (E, XYZE) so only Yaw, Pitch, and Roll rings appear
    const hideOuterRings = (tc) => {
      const gizmoRotate = tc._gizmo?.gizmo?.['rotate'];
      const pickerRotate = tc._gizmo?.picker?.['rotate'];
      if (gizmoRotate) {
        gizmoRotate.traverse(child => {
          if (child.name === 'E' || child.name === 'XYZE') child.visible = false;
        });
      }
      if (pickerRotate) {
        pickerRotate.traverse(child => {
          if (child.name === 'E' || child.name === 'XYZE') child.visible = false;
        });
      }
    };
    hideOuterRings(this.transformControlsRotate);

    this.scene.add(getTransformControlsHelper(this.transformControlsRotate));

    this.transformControlsRotate.addEventListener('mouseDown', onRotateStart);
    this.transformControlsRotate.addEventListener('mouseUp', () => this.handleModuleRotateEnd());
    this.transformControlsRotate.addEventListener('dragging-changed', (event) => {
      this.controls.enabled = !event.value;
      if (this.transformControls) {
        this.transformControls.enabled = !event.value;
      }
      if (event.value) {
        onRotateStart();
      } else {
        this.handleModuleRotateEnd();
      }
    });

    this.transformControlsRotate.addEventListener('change', () => {
      if (this.transformControlsRotate.dragging && this.transformControlsRotate.object) {
        this.hasGizmoMoved = true;
        this.handleModuleRotating();
      }
    });
    this.transformControlsRotate.addEventListener('objectChange', () => {
      this.hasGizmoMoved = true;
      this.handleModuleRotating();
    });

    this.cameraController = new CameraController({
      camera: this.camera,
      controls: this.controls,
      scene: this.scene,
      modulesGroup: this.modulesGroup
    });

    this.gizmoCoordinator = new TransformGizmoCoordinator({
      camera: this.camera,
      transformControls: this.transformControls,
      transformControlsRotate: this.transformControlsRotate
    });

    // 5. Lighting
    this.setupLighting();

    // 7. Grid & Plot Boundaries
    this.createGridAndBounds();

    // 8. Add Modules Group
    this.scene.add(this.modulesGroup);

    // 9. Event Listeners
    this.boundOnPointerDown = this.onPointerDown.bind(this);
    this.boundOnPointerMove = this.onPointerMove.bind(this);
    this.boundOnPointerUp = this.onPointerUp.bind(this);

    // Follow the container's size, not just the window's: panels and layout changes resize it too, and
    // a canvas sized only on window resizes kept a stale (even zero) size
    this.boundOnWindowResize = this.onWindowResize.bind(this);
    window.addEventListener('resize', this.boundOnWindowResize);
    if (typeof ResizeObserver !== 'undefined') {
      this.containerResizeObserver = new ResizeObserver(() => this.onWindowResize());
      this.containerResizeObserver.observe(this.container);
    }
    this.renderer.domElement.tabIndex = 0;
    this.renderer.domElement.style.outline = 'none';
    this.renderer.domElement.addEventListener('pointerdown', this.boundOnPointerDown);
    this.renderer.domElement.addEventListener('contextmenu', (event) => {
      event.preventDefault();
    });
    this.renderer.domElement.addEventListener('auxclick', (event) => {
      if (event.button === 1) {
        event.preventDefault();
      }
    });

    // Zoom tracking to ensure active gizmo remains visible in viewport display while zooming
    this._isZooming = false;
    this._zoomTimeout = null;

    this.boundOnWheel = (event) => {
      if (this.controls) {
        // Shift+wheel provides a 5x slower, precision zoom increment
        this.controls.zoomSpeed = (event && event.shiftKey) ? 0.2 : 1.0;
      }
      this._isZooming = true;
      if (this._zoomTimeout) clearTimeout(this._zoomTimeout);
      this._zoomTimeout = setTimeout(() => {
        this._isZooming = false;
      }, 400);

      if (this.isGizmoAttached()) {
        this.ensureActiveGizmoVisible({ isZooming: true });
      }
    };
    this.renderer.domElement.addEventListener('wheel', this.boundOnWheel, { capture: true, passive: true });

    this.boundOnTouchMove = (event) => {
      if (event.touches && event.touches.length === 2) {
        this._isZooming = true;
        if (this._zoomTimeout) clearTimeout(this._zoomTimeout);
        this._zoomTimeout = setTimeout(() => {
          this._isZooming = false;
        }, 400);

        if (this.isGizmoAttached()) {
          this.ensureActiveGizmoVisible({ isZooming: true });
        }
      }
    };
    this.renderer.domElement.addEventListener('touchmove', this.boundOnTouchMove, { passive: true });
    window.addEventListener('pointermove', this.boundOnPointerMove);
    window.addEventListener('pointerup', this.boundOnPointerUp);

    window.addEventListener('pointerdown', (e) => {
      this.lastPointerDownEvent = e;
      if (e.shiftKey) {
        this.isShiftDown = true;
        if (this.controls) this.controls.zoomSpeed = 0.2;
      }
      if (e.code === 'ShiftLeft') this.isLeftShiftDown = true;
      if (e.code === 'ShiftRight') this.isRightShiftDown = true;
    }, true);

    window.addEventListener('keydown', (e) => {
      if (e.code === 'ShiftLeft') {
        this.isLeftShiftDown = true;
      }
      if (e.code === 'ShiftRight') {
        this.isRightShiftDown = true;
      }
      if (e.shiftKey) {
        this.isShiftDown = true;
        if (this.controls) this.controls.zoomSpeed = 0.2;
      }
    });

    window.addEventListener('keyup', (e) => {
      if (e.code === 'ShiftLeft') {
        this.isLeftShiftDown = false;
        this.shiftSnapApplied = false;
      }
      if (e.code === 'ShiftRight') {
        this.isRightShiftDown = false;
      }
      if (!e.shiftKey) {
        this.isShiftDown = false;
        this.shiftSnapApplied = false;
        if (this.controls) this.controls.zoomSpeed = 1.0;
      }
    });

    window.addEventListener('blur', () => {
      this.isLeftShiftDown = false;
      this.isRightShiftDown = false;
      this.isShiftDown = false;
      this.shiftSnapApplied = false;
      if (this.controls) this.controls.zoomSpeed = 1.0;
    });

    this.renderer.domElement.addEventListener('blur', () => {
      if (!this.isGizmoDragging()) {
        this.detachGizmo();
      }
    });
    this.renderer.domElement.addEventListener('webglcontextlost', (event) => {
      event.preventDefault();
      console.warn('[!] WebGL context lost. Attempting restore...');
    });
    this.renderer.domElement.addEventListener('webglcontextrestored', () => {
      console.log('[*] WebGL context restored.');
      if (this.currentPlan) {
        this.loadStationPlan(this.currentPlan);
      }
    });

    // 10. Start Animation Loop
    this.animate();
  }

  initBloomComposer(width, height) {
    try {
      if (!this.renderer || typeof document === 'undefined') return;
      // Render targets with a stencil buffer, which the anim_cross / anim_arrows masking needs
      const pixelRatio = this.renderer.getPixelRatio();
      const composerTarget = new THREE.WebGLRenderTarget(Math.max(1, width * pixelRatio), Math.max(1, height * pixelRatio), {
        type: THREE.HalfFloatType,
        stencilBuffer: true
      });
      composerTarget.texture.name = 'EffectComposer.rt1';
      this.composer = new EffectComposer(this.renderer, composerTarget);
      // A composer given its own target assumes pixel ratio 1: keep the renderer's
      this.composer.setPixelRatio(pixelRatio);
      this.composer.setSize(width, height);

      const renderPass = new RenderPass(this.scene, this.camera);
      this.composer.addPass(renderPass);

      // UnrealBloomPass applies multi-stage progressive Gaussian blur filtering
      // across downsampled mip levels, keeping bloom halos around FX glowing lights smooth and natural
      const bloomResolution = new THREE.Vector2(width, height);
      this.bloomPass = new UnrealBloomPass(
        bloomResolution,
        this.bloomStrength ?? 0.35, // bloom strength: comfortable, natural radiance without blowing out the scene
        this.bloomRadius ?? 0.35,   // bloom radius: tight Gaussian dispersion hugging light sources
        this.bloomThreshold ?? 0.85 // luminance threshold: isolates glowing lights/emissives while preserving crisp hull metal
      );
      this.composer.addPass(this.bloomPass);

      const outputPass = new OutputPass();
      this.composer.addPass(outputPass);
    } catch (e) {
      console.warn('[StationViewer] Bloom composer initialization skipped:', e.message);
      this.composer = null;
      this.bloomPass = null;
    }
  }

  setBloomEnabled(enabled) {
    this.bloomEnabled = !!enabled;
    if (this.bloomPass) {
      this.bloomPass.enabled = this.bloomEnabled;
    }
  }

  renderScene() {
    // Held while a plan load compiles shaders for a newly added module (see precompileShaders): a frame
    // drawn now would compile them synchronously, one after another, and freeze the page
    if (this.renderHeld) return;
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    // While a plan loads, the station still appears progressively, but frames are spaced out so drawing
    // takes at most about a fifth of the time. A frame redraws the whole scene (2 s for a 585-module plan)
    // and loading asked for one per module, so drawing took most of the load (Prod Max: 139 s vs 20 s).
    if (this.planLoading && this.lastRenderEnd !== undefined &&
        now - this.lastRenderEnd < Math.max(250, 4 * (this.lastRenderDuration || 0))) {
      this.renderSkippedWhileLoading = true;
      return;
    }
    // Pier exclusion zones follow any move of a pier or module
    if (!this.planLoading && typeof this.updatePierExclusionZones === 'function') {
      this.updatePierExclusionZones();
      // ... and any module outside the plot turns red
      this.updateOutsidePlotFeedback();
    }
    if (this.keyLight) this.fitKeyShadow();
    if (this.orientationHelper) this.placeOrientationHelper();
    if (this.composer && this.bloomEnabled !== false) {
      this.composer.render();
    } else if (this.renderer && typeof this.renderer.render === 'function' && this.scene && this.camera) {
      this.renderer.render(this.scene, this.camera);
    }
    const end = typeof performance !== 'undefined' ? performance.now() : Date.now();
    this.lastRenderDuration = end - now;
    this.lastRenderEnd = end;
  }

  /**
   * Compiles the shader programs `object` needs, in parallel and without blocking the page
   * (KHR_parallel_shader_compile), before it is first drawn. Drawing compiles any missing program
   * synchronously, one after another: a cold first load spent over 12 s in one frame that way.
   * Programs are keyed on the render target, so they are compiled for the bloom composer's target
   * when frames go through it. For an object not yet in the scene, the scene's lights plus the
   * object's own are used, as when it is added.
   * @param {THREE.Object3D} [object] Defaults to the whole scene.
   * @returns {Promise<void>} Resolves when the programs are ready (immediately without WebGL).
   */
  precompileShaders(object = this.scene) {
    const renderer = this.renderer;
    if (!renderer || typeof renderer.compileAsync !== 'function' || !this.scene || !this.camera || !object) {
      return Promise.resolve();
    }
    const target = this.composer && this.bloomEnabled !== false ? this.composer.readBuffer : null;
    const previous = renderer.getRenderTarget();
    let pending;
    try {
      renderer.setRenderTarget(target || null);
      pending = renderer.compileAsync(object, this.camera, object === this.scene ? null : this.scene);
    } catch (e) {
      pending = Promise.resolve();
    } finally {
      renderer.setRenderTarget(previous);
    }
    return Promise.resolve(pending).then(() => {}, () => {});
  }

  /**
   * Keeps the lights of newly added module parts within MAX_MODULE_LIGHTS: lights beyond what the
   * plan's other modules already use are switched off (flagged userData.offToLimitLights).
   * @param {THREE.Object3D} added Parts just added to a module (e.g. a component swap)
   * @returns {number} How many lights were switched off
   */
  limitModuleLights(added) {
    if (!this.modulesGroup || !added) return 0;
    const isLight = (o) => o.isPointLight || o.isSpotLight;
    const inAdded = new Set();
    added.traverse(o => { if (isLight(o)) inAdded.add(o); });
    let budget = MAX_MODULE_LIGHTS;
    this.modulesGroup.traverse(o => { if (isLight(o) && o.visible && !inAdded.has(o)) budget--; });
    let switchedOff = 0;
    for (const light of inAdded) {
      if (!light.visible) continue;
      if (budget > 0) { budget--; continue; }
      light.visible = false;
      light.userData.offToLimitLights = true;
      switchedOff++;
    }
    return switchedOff;
  }

  /**
   * Frees the JavaScript copy of cached texture data that is already on the GPU (releaseTextureData);
   * loadDdsTexture decodes it again when a texture is needed for a change.
   * @returns {number} How many textures were freed
   */
  releaseUploadedTextureData() {
    if (!this.renderer || !this.renderer.properties || !this.textureCache) return 0;
    const properties = this.renderer.properties;
    return releaseTextureData(this, (texture) => {
      const p = properties.get(texture);
      return Boolean(p && p.__webglTexture) && p.__version === texture.version;
    });
  }

  /**
   * precompileShaders for every module, a batch of modules at a time, giving the page control back
   * between batches. Working out the programs of a whole large plan in one call blocked the page for
   * 2 s (Prod Max: about 20,000 materials). The modules are already in the scene, so each batch reports
   * no lights of its own: the scene's lights, theirs included, are counted once.
   * @param {number} [modulesPerBatch]
   * @returns {Promise<void>}
   */
  async precompileModulesInBatches(modulesPerBatch = 40) {
    const modules = this.modulesGroup ? [...this.modulesGroup.children] : [];
    for (let i = 0; i < modules.length; i += modulesPerBatch) {
      const batch = modules.slice(i, i + modulesPerBatch);
      await this.precompileShaders({
        traverse: (callback) => { for (const module of batch) module.traverse(callback); },
        traverseVisible: () => {}
      });
      // compileAsync resolves at once when the programs already exist: yield so the page gets a turn
      await new Promise(resolve => setTimeout(resolve, 0));
    }
  }

  /**
   * Three-point lighting in white: a strong key light from the front left and above, which casts the shadows;
   * a weaker fill light from the front right that softens them; and a rim light from behind that sets the
   * outlines off. Ambient light keeps what none of them reaches from going black. (The modules' own lamps
   * are apart from these.)
   */
  setupLighting() {
    this.scene.add(new THREE.AmbientLight(0xffffff, 1.0));
    const from = (x, y, z, intensity) => {
      const light = new THREE.DirectionalLight(0xffffff, intensity);
      light.position.set(x, y, z).normalize().multiplyScalar(100000);
      this.scene.add(light, light.target);
      return light;
    };
    const key = this.keyLight = from(-0.9, 0.8, 0.8, 3.5);
    from(1, 0.1, 0.6, 0.7);
    from(0.3, 0.4, -1, 1.5);
    key.castShadow = true;
    key.shadow.mapSize.set(4096, 4096);
    this.scene.add(this.camera);
  }

  /**
   * Fits the key light's shadow map round the modules as they stand, so that shadows are as sharp as it can
   * make them and none is cut off. Cheap enough for every frame: does nothing while the modules stay put.
   */
  fitKeyShadow() {
    const key = this.keyLight, modules = this.modulesGroup?.children;
    if (!key || !modules?.length) return;
    const toLight = key.position.clone().sub(key.target.position).normalize();
    const turn = new THREE.Matrix4().lookAt(toLight, new THREE.Vector3(), key.up), back = turn.clone().invert();
    const box = new THREE.Box3(), at = new THREE.Vector3();
    for (const m of modules) {
      const b = m.userData?.initialBounds, size = m.userData?.initialSize;
      let radius = size ? size.length() / 2 : 500;
      at.copy(m.position);
      if (b?.min && b?.max) {
        const lo = new THREE.Vector3().fromArray(b.min), hi = new THREE.Vector3().fromArray(b.max);
        radius = hi.distanceTo(lo) / 2;
        at.copy(lo.add(hi).multiplyScalar(0.5)).applyQuaternion(m.quaternion).add(m.position);
      }
      at.applyMatrix4(back);
      box.expandByPoint(at.clone().addScalar(radius)).expandByPoint(at.clone().addScalar(-radius));
    }
    const fitted = [...box.min.toArray(), ...box.max.toArray()].map(Math.round).join();
    if (this.keyShadowFitted === fitted) return;
    this.keyShadowFitted = fitted;
    const middle = box.getCenter(new THREE.Vector3()).applyMatrix4(turn), half = box.getSize(new THREE.Vector3()).multiplyScalar(0.5), camera = key.shadow.camera;
    key.target.position.copy(middle);
    key.position.copy(middle).addScaledVector(toLight, half.z + 100);
    key.target.updateMatrixWorld();
    key.updateMatrixWorld();
    Object.assign(camera, { left: -half.x, right: half.x, bottom: -half.y, top: half.y, near: 1, far: 2 * half.z + 200 });
    camera.updateProjectionMatrix();
    // (a pixel and a half of the map off the surface, so that none shades itself)
    key.shadow.normalBias = 1.5 * 2 * Math.max(half.x, half.y) / key.shadow.mapSize.x;
  }


  setMajorGridSize(sizeVal, isExplicit = true) {
    this.majorGridSize = parseInt(sizeVal, 10);
    this.isUserGridSizeExplicit = isExplicit;
    this.showGrid = (this.majorGridSize > 0);
    this.restoreFullPlanGrid();
  }

  createGridLayer(gridSize, step, color, opacity, yOffset, renderOrder, centerX, gridY, centerZ) {
    const divisions = Math.round(gridSize / step);
    const grid = new THREE.GridHelper(gridSize, divisions, color, color);
    grid.position.set(centerX, gridY + yOffset, centerZ);
    grid.visible = this.showGrid;
    grid.renderOrder = renderOrder;

    const configureMaterial = (mat) => {
      mat.depthWrite = false;
      mat.transparent = true;
      mat.opacity = opacity;
      mat.polygonOffset = true;
      mat.polygonOffsetFactor = -renderOrder;
      mat.polygonOffsetUnits = -renderOrder * 2;
    };

    if (Array.isArray(grid.material)) {
      grid.material.forEach(configureMaterial);
    } else {
      configureMaterial(grid.material);
    }

    this.scene.add(grid);
    if (!this.gridLayers) this.gridLayers = [];
    this.gridLayers.push(grid);
    return grid;
  }

  createGridAndBounds() {
    this.rebuildGridAndBounds(3000, 3000, 3000, 0, 0, 0, -50);
  }

  rebuildGridAndBounds(sizeX, sizeZ, sizeY, centerX, centerY, centerZ, gridY) {
    // Clean up previous grid layers
    if (this.gridLayers) {
      this.gridLayers.forEach(grid => {
        this.scene.remove(grid);
        grid.geometry.dispose();
        if (Array.isArray(grid.material)) {
          grid.material.forEach(m => m.dispose());
        } else {
          grid.material.dispose();
        }
      });
    }
    this.gridLayers = [];

    if (this.plotBounds) {
      this.scene.remove(this.plotBounds);
      this.plotBounds.geometry.dispose();
      if (Array.isArray(this.plotBounds.material)) {
        this.plotBounds.material.forEach(m => m.dispose());
      } else {
        this.plotBounds.material.dispose();
      }
      this.plotBounds = null;
    }

    // Evaluate estimated bounding envelope if user hasn't explicitly locked grid size
    if (!this.isUserGridSizeExplicit && this.majorGridSize !== 0) {
      const maxDim = Math.max(sizeX, sizeZ, sizeY);
      if (sizeX > 10000 || sizeY > 10000 || sizeZ > 10000) {
        this.majorGridSize = 5000;
      } else if (maxDim > 5000) {
        this.majorGridSize = 1000;
      } else {
        this.majorGridSize = 500;
      }

      // Sync UI selector element
      if (typeof document !== 'undefined') {
        const gridSizeSelector = document.getElementById('grid-size-selector');
        if (gridSizeSelector) {
          gridSizeSelector.value = this.majorGridSize.toString();
        }
      }
    }

    if (this.majorGridSize === undefined) {
      this.majorGridSize = 500;
    }

    if (this.majorGridSize === 0 || !this.showGrid) {
      return;
    }

    const selectedStep = this.majorGridSize || 500;
    const maxDim = Math.max(sizeX, sizeZ, selectedStep * 2, 1000);
    const gridSize = Math.ceil(maxDim / selectedStep) * selectedStep;

    if (selectedStep === 5000) {
      // 5000m Major (Selected Boldest)
      this.createGridLayer(gridSize, 5000, 0x00F5FF, 0.85, 0.40, 4, centerX, gridY, centerZ);
      // 1000m Sub-Grid (Less intense)
      this.createGridLayer(gridSize, 1000, 0x3B6FA5, 0.55, 0.25, 3, centerX, gridY, centerZ);
      // 500m Sub-Grid (Lower intensity)
      this.createGridLayer(gridSize, 500, 0x2E4070, 0.40, 0.10, 2, centerX, gridY, centerZ);
      // 100m Minor Grid (Least value)
      this.createGridLayer(gridSize, 100, 0x1E2F56, 0.25, 0.00, 1, centerX, gridY, centerZ);
    } else if (selectedStep === 1000) {
      // 1000m Major (Selected Boldest)
      this.createGridLayer(gridSize, 1000, 0x00F5FF, 0.85, 0.30, 3, centerX, gridY, centerZ);
      // 500m Sub-Grid (Less intense)
      this.createGridLayer(gridSize, 500, 0x3B6FA5, 0.55, 0.15, 2, centerX, gridY, centerZ);
      // 100m Minor Grid (Least value)
      this.createGridLayer(gridSize, 100, 0x1E2F56, 0.30, 0.00, 1, centerX, gridY, centerZ);
    } else {
      // 500m Major (Selected Boldest)
      this.createGridLayer(gridSize, 500, 0x00F5FF, 0.85, 0.20, 2, centerX, gridY, centerZ);
      // 100m Minor Grid (Least value)
      this.createGridLayer(gridSize, 100, 0x2E4070, 0.45, 0.00, 1, centerX, gridY, centerZ);
    }

    // BB for Grid removed: Plot size BB is the only BB used for module placement.
    this.plotBounds = null;
  }

  /**
   * The Axes: an arrow and a label per axis, in screen pixels. placeOrientationHelper pins them to the
   * lower left of the 3D view, so they show whatever the camera looks at and however large the plot.
   */
  createOrientationHelper() {
    const group = new THREE.Group();
    const ARROW = 62, LABEL_WIDTH = 116;
    // In front of the station
    const onTop = (obj, order) => obj.traverse(child => {
      child.renderOrder = order;
      child.frustumCulled = false;
      if (child.material) Object.assign(child.material, { depthTest: false, depthWrite: false, transparent: true });
    });
    for (const [dir, text, color] of [
      // (the blueprint's +Z is the scene's -Z)
      [[0, 0, -1], '+Z (FORWARD)', '#00F5FF'],
      [[1, 0, 0], '+X (RIGHT)', '#FF9F1C'],
      [[0, 1, 0], '+Y (UP)', '#00FF88']
    ]) {
      const d = new THREE.Vector3(...dir);
      const arrow = new THREE.ArrowHelper(d, new THREE.Vector3(), ARROW, color, ARROW * 0.3, ARROW * 0.17);
      onTop(arrow, 1000);
      group.add(arrow);
      const label = this.createDirectionLabelSprite(text, color);
      label.position.copy(d).multiplyScalar(ARROW * 1.35);
      label.scale.set(LABEL_WIDTH, LABEL_WIDTH / 4, 1);
      onTop(label, 1001);
      group.add(label);
    }
    const node = new THREE.Mesh(new THREE.SphereGeometry(5, 16, 16), new THREE.MeshBasicMaterial({ color: 0xFFFFFF }));
    onTop(node, 1000);
    group.add(node);
    return group;
  }

  /** Pins the Axes to the lower left of the 3D view (above the build animator) before a frame is drawn. */
  placeOrientationHelper() {
    const helper = this.orientationHelper, camera = this.camera;
    if (!helper || !helper.visible || !camera) return;
    const canvas = this.renderer?.domElement;
    const width = canvas?.clientWidth || 1, height = canvas?.clientHeight || 1;
    const x = Math.min(170, width / 2), y = Math.min(200, height / 2); // px from the left and the bottom
    camera.updateMatrixWorld();
    const distance = camera.near * 1000;
    const perPx = 2 * distance * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2) / (camera.zoom * height);
    const local = new THREE.Vector3((x - width / 2) * perPx, (y - height / 2) * perPx, -distance);
    const towards = local.clone().normalize();
    helper.position.copy(local).applyMatrix4(camera.matrixWorld);
    helper.scale.setScalar(perPx);
    // Turned as if it stood in the middle of the view, where perspective does not slant it
    const q = camera.getWorldQuaternion(new THREE.Quaternion());
    const slant = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, -1), towards);
    helper.quaternion.copy(q).multiply(slant).multiply(q.clone().invert());
  }

  createDirectionLabelSprite(text, colorStr) {
    const canvas = document.createElement('canvas');
    canvas.width = 512;
    canvas.height = 128;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = 'rgba(4, 8, 20, 0.92)';
    ctx.strokeStyle = colorStr;
    ctx.lineWidth = 8;
    ctx.fillRect(8, 8, 496, 112);
    ctx.strokeRect(8, 8, 496, 112);
    ctx.font = 'Bold 46px monospace';
    ctx.fillStyle = colorStr;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, 256, 64);

    const texture = new THREE.CanvasTexture(canvas);
    const spriteMat = new THREE.SpriteMaterial({ map: texture, transparent: true, depthWrite: false });
    const sprite = new THREE.Sprite(spriteMat);
    return sprite;
  }

  restoreFullPlanGrid() {
    if (!this.modulesGroup || this.modulesGroup.children.length === 0) {
      const pCfg = this.currentPlotConfig || getCurrentPlotConfig() || DEFAULT_PLOT_CONFIG;
      if (pCfg && pCfg.enabled !== false) {
        const pBb = getPlotBoundingBox(pCfg);
        this.rebuildGridAndBounds(pBb.widthX, pBb.depthZ, pBb.heightY, pBb.centerX, pBb.centerY, pBb.centerZ, pBb.minY);
      } else {
        this.rebuildGridAndBounds(3000, 3000, 3000, 0, 0, 0, -50);
      }
      return;
    }

    this.modulesGroup.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(this.modulesGroup);
    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());

    const pad = 1.2;
    let sizeX = Math.max(size.x * pad, 3000);
    let sizeY = Math.max(size.y * pad, 3000);
    let sizeZ = Math.max(size.z * pad, 3000);
    let gridY = box.min.y - 10;
    let centerX = center.x;
    let centerY = center.y;
    let centerZ = center.z;

    const pCfg = this.currentPlotConfig || getCurrentPlotConfig() || DEFAULT_PLOT_CONFIG;
    if (pCfg && pCfg.enabled !== false) {
      const pBb = getPlotBoundingBox(pCfg);
      sizeX = Math.max(sizeX, pBb.widthX);
      sizeZ = Math.max(sizeZ, pBb.depthZ);
      sizeY = Math.max(sizeY, pBb.heightY);
      gridY = Math.min(gridY, pBb.minY);
    }

    this.rebuildGridAndBounds(sizeX, sizeZ, sizeY, centerX, centerY, centerZ, gridY);
  }

  /**
   * Loads a station plan. While it loads, renderScene spaces frames out (planLoading); the finished
   * station is drawn once at the end if a frame was skipped.
   * @param {Object} planData
   */
  async loadStationPlan(planData) {
    // A newer load supersedes this one: it stops at its next step and discards what it built, so two
    // plans loading at once (e.g. a blueprint opened while the startup plan is still loading) never mix
    const loadId = (this.planLoadId || 0) + 1;
    this.planLoadId = loadId;
    this.planLoading = true;
    this.renderSkippedWhileLoading = false;
    // Part templates this plan's modules are cloned from (filled by loadModuleMesh); once the plan is in,
    // cached templates it does not use are released (releaseUnusedTemplates)
    const templatesInUse = new Set();
    this.templatesInUse = templatesInUse;
    let loadSucceeded = false;
    try {
      const result = await this.loadStationPlanContents(planData, loadId);
      if (this.planLoadId !== loadId) return { superseded: true };
      if (this.templatesInUse === templatesInUse) await releaseUnusedTemplates(this, templatesInUse);
      loadSucceeded = true;
      return result;
    } finally {
      // The newer load owns the loading state from here
      if (this.planLoadId === loadId) {
        this.planLoading = false;
        if (this.renderSkippedWhileLoading) {
          this.renderSkippedWhileLoading = false;
          this.renderScene();
        }
        // The station has been drawn: free the JavaScript copies of texture data already on the GPU
        if (loadSucceeded) this.releaseUploadedTextureData();
      }
    }
  }

  /** Whether the plan load with this id has been superseded by a newer one. */
  isPlanLoadSuperseded(loadId) {
    return loadId !== undefined && this.planLoadId !== loadId;
  }

  /**
   * Throws away a module group a superseded load built but never placed: its animation entries and
   * its geometry.
   */
  discardUnplacedModuleGroup(group) {
    if (!group) return;
    const objects = new Set();
    const textures = new Set();
    group.traverse(child => {
      objects.add(child);
      const mats = Array.isArray(child.material) ? child.material : (child.material ? [child.material] : []);
      for (const mat of mats) {
        for (const value of Object.values(mat)) if (value && value.isTexture) textures.add(value);
      }
    });
    if (this.animatedParts?.length) this.animatedParts = this.animatedParts.filter(p => !objects.has(p.object));
    if (this.animatedTextures?.length) this.animatedTextures = this.animatedTextures.filter(t => !textures.has(t.texture));
    if (group.parent) group.parent.remove(group);
    disposeModuleGeometry(group);
  }

  async loadStationPlanContents(planData, loadId) {
    this.clear();
    this.currentPlan = planData;
    this.hiddenMacros.clear();
    this.currentBuildProgressPercentage = 100;
    this.clearFilterHighlights();
    minimizePlotPill();

    // Upon loading a blueprint, do not use any Layout properties for any placement.
    // Blueprint mode must be active, clearing any lingering procedural layout settings.
    this.lastLayoutArgs = null;
    resetDocksVerticalAppliedToCurrentPlan();
    setBlueprintModeActive(true, this);

    if (!planData.modules || planData.modules.length === 0) return;

    // Placeholder labels describe this load only
    resetProceduralLabels();

    console.log(`[*] Loading ${planData.modules.length} station modules...`);

    // Display the loader banner
    const loaderBanner = document.getElementById('model-loader-status');
    const loaderText = document.getElementById('model-loader-text');
    const initialLoaderSubtext = document.getElementById('initial-loader-subtext');
    if (loaderBanner && loaderText) {
      loaderBanner.style.display = 'flex';
      loaderText.textContent = `Preparing to load ${planData.modules.length} modules...`;
    }
    if (initialLoaderSubtext) {
      initialLoaderSubtext.textContent = `Preparing to load ${planData.modules.length} modules...`;
    }

    const total = planData.modules.length;
    let completed = 0;

    // Consider the order of Layout, Layers to select which category of modules to place first (only when not in Blueprint mode)
    const layerOrder = getLayerPlacementCategoryOrder();
    const sortedModules = isBlueprintModeActive() ? planData.modules : sortModulesByLayerCategoryOrder(planData.modules, layerOrder);
    const deferredLights = [];
    // Identical materials are shared across the plan (shareModuleMaterials); also used for component swaps
    this.sharedMaterialRegistry = new Map();

    // Modules are placed one at a time in order, but the next few are already loading meanwhile so
    // their fetches and decoding overlap with placing this one
    const MODULES_LOADING_AHEAD = 3;
    const meshLoads = new Map();
    const startMeshLoad = (i) => {
      if (i >= sortedModules.length || meshLoads.has(i)) return;
      const pending = this.loadModuleMesh(sortedModules[i]);
      pending.catch(() => {}); // awaited (and any error raised) when its turn comes
      meshLoads.set(i, pending);
    };
    // Superseded: drop the modules still loading ahead, and stop
    const abandon = () => {
      for (const pending of meshLoads.values()) {
        pending.then(group => this.discardUnplacedModuleGroup(group), () => {});
      }
      meshLoads.clear();
    };

    for (let moduleIndex = 0; moduleIndex < sortedModules.length; moduleIndex++) {
      const mod = sortedModules[moduleIndex];
      for (let ahead = 0; ahead <= MODULES_LOADING_AHEAD; ahead++) startMeshLoad(moduleIndex + ahead);
      const friendlyName = getFriendlyName(mod.macro);
      
      // Update loading text when module loading starts or progresses
      if (loaderText) {
        loaderText.textContent = `Loading: ${friendlyName} (${completed}/${total} - ${Math.round(completed / total * 100)}%)`;
        await new Promise(resolve => setTimeout(resolve, 0));
      }
      if (initialLoaderSubtext) {
        initialLoaderSubtext.textContent = `Loading: ${friendlyName} (${completed}/${total} - ${Math.round(completed / total * 100)}%)`;
      }

      let moduleGroup = await meshLoads.get(moduleIndex);
      meshLoads.delete(moduleIndex);
      if (this.isPlanLoadSuperseded(loadId)) {
        this.discardUnplacedModuleGroup(moduleGroup);
        abandon();
        return;
      }
      let isDae = false;
      if (!moduleGroup) {
        // Without the game assets every module is a placeholder; the missing-assets pop-up explains that once
        if (!this.gameAssetsMissing) {
          sendLogToVSC(`[!]Loading: ${friendlyName} DAE files not found/loaded for ${mod.macro}. Falling back to procedural representation.`, 'warn');
        }
        moduleGroup = createProceduralModule(mod.macro, THREE);
        labelModuleAsProcedural(mod.macro, friendlyName);
      } else {
        isDae = true;
      }

      this.poseModuleGroup(moduleGroup, mod);
      moduleGroup.userData.originalPosition = new THREE.Vector3(mod.position.x, mod.position.y, -mod.position.z);
      moduleGroup.userData.originalRotation = {
        yaw: mod.rotation.yaw,
        pitch: mod.rotation.pitch,
        roll: mod.rotation.roll
      };

      this.dressModuleGroup(moduleGroup, mod);

      // Compile the module's shaders in parallel before any frame draws it (precompileShaders). Every
      // program is built for the current light count, so the lights modules bring (forcefields,
      // glows) stay off until the whole plan is in: otherwise each one would make all programs
      // compile again for the new count.
      moduleGroup.traverse(child => {
        if (child.isLight && child.visible) {
          child.visible = false;
          deferredLights.push(child);
        }
      });
      await this.precompileShaders(moduleGroup);
      if (this.isPlanLoadSuperseded(loadId)) {
        this.discardUnplacedModuleGroup(moduleGroup);
        abandon();
        return;
      }
      this.modulesGroup.add(moduleGroup);
      this.buildModuleSnapPoints(moduleGroup, mod.macro);

      completed++;
      if (loaderText) {
        const typeStr = isDae ? 'DAE' : 'Procedural';
        if(!isDae)
          loaderText.textContent = `Loaded: ${friendlyName} (${typeStr}) (${completed}/${total} - ${Math.round(completed / total * 100)}%)`;
        await new Promise(resolve => setTimeout(resolve, 0));
      }
      if (initialLoaderSubtext) {
        const typeStr = isDae ? 'DAE' : 'Procedural';
        initialLoaderSubtext.textContent = `Loaded: ${friendlyName} (${typeStr}) (${completed}/${total} - ${Math.round(completed / total * 100)}%)`;
      }
    }

    // Switch the modules' lights on together and compile the modules once for the final light count,
    // in batches, holding frames meanwhile so none compiles the programs synchronously
    if (deferredLights.length > 0) {
      this.renderHeld = true;
      try {
        // At most MAX_MODULE_LIGHTS of them, spread evenly over the plan (see MAX_MODULE_LIGHTS)
        const lit = new Set(pickEvenly(deferredLights, MAX_MODULE_LIGHTS));
        for (const light of deferredLights) {
          if (lit.has(light)) light.visible = true;
          else light.userData.offToLimitLights = true;
        }
        await this.precompileModulesInBatches();
      } finally {
        this.renderHeld = false;
      }
    }
    if (this.isPlanLoadSuperseded(loadId)) return;

    // Increase visual depth to maximum depth (far clipping plane) to avoid clipping large station plans
    this.camera.far = 1000000;
    this.camera.updateProjectionMatrix();

    // Hide the loader banner
    if (loaderBanner) {
      loaderBanner.style.display = 'none';
    }

    // The blueprint's plot (the default one, or the one saved for it) contains all its modules
    // (as without decorators, when they too stay as the blueprint has them)
    const asInBlueprint = isBlueprintModeActive() || getDecoratorSteps().length === 0;
    if (asInBlueprint) this.growPlotToModules();

    // Auto-center camera to fit the loaded station bounds
    this.fitCameraToStation();
    this.restoreFullPlanGrid();

    // Upon loading a blueprint (and while Blueprint mode is active), do NOT use any Layout properties for any placement
    if (!asInBlueprint) this.processDecorators();

    if (this.isColorized) {
      this.setColorized(true);
    }
    if (this.wireframeMode) {
      this.toggleWireframe(true);
    }
    this.updatePlotBoxViolations();
    // The Layout panel may be open: its pattern labels tell what this blueprint has
    renderDisplayPanel();
  }

  /** Puts a new module's group where the plan has it, with what the viewer needs to know of it. */
  poseModuleGroup(moduleGroup, mod) {
    // Position coordinates (convert standard X4 coordinates if needed)
    moduleGroup.position.set(mod.position.x, mod.position.y, -mod.position.z);

    // Rotations are in degrees: yaw (Y), pitch (X), roll (Z)
    // Apply unified rotation transformation corresponding to X4's rotation sequence
    moduleGroup.rotation.copy(computeModuleGroupRotation(mod.rotation?.yaw, mod.rotation?.pitch, mod.rotation?.roll));

    // Save references in mesh userData
    moduleGroup.userData.index = mod.index;
    moduleGroup.userData.macro = mod.macro;
    moduleGroup.userData.connection = mod.connection;
    const initialSizeArr = getInitialModuleSize(mod.macro);
    moduleGroup.userData.initialBounds = getInitialModuleBounds(mod.macro);
    moduleGroup.userData.initialSize = new THREE.Vector3(initialSizeArr[0], initialSizeArr[1], initialSizeArr[2]);
  }

  /**
   * Shares a new module's identical materials with the modules already placed, then sets shadows:
   * effects and small parts cast none (castsShadow), every mesh receives them.
   */
  dressModuleGroup(moduleGroup, mod) {
    shareModuleMaterials(moduleGroup, this.sharedMaterialRegistry);
    moduleGroup.traverse(child => {
      if (child.isMesh) {
        child.castShadow = castsShadow(child);
        child.receiveShadow = true;
        child.userData.moduleIndex = mod.index; // For raycasting target identification
      }
    });
  }

  /** Whether crosses are to be added: Cross Spine or Add Structures is among the decorators. Never in Blueprint mode. */
  wantsAddedCrosses() {
    return !isBlueprintModeActive() && getDecoratorSteps().some(s => isStructureDecorator(s.decoratorId));
  }

  /** The crosses Cross Spine or Add Structures put in the station. */
  addedCrosses() {
    return (this.modulesGroup?.children || []).filter(m => m.userData?.addedCross);
  }

  /**
   * Takes the added crosses out of the station and its plan. They are kept aside (spareCrosses) for the
   * next time they are wanted.
   */
  removeAddedCrosses() {
    this.putBackLinedUp();
    const out = this.addedCrosses();
    if (!out.length) return;
    if (out.some(m => m.userData.index === this.selectedModuleIndex || this.selectedModules?.includes(m))) this.deselect();
    const gone = new Set(out.map(m => m.userData.index));
    for (const m of out) this.modulesGroup.remove(m);
    this.spareCrosses = [...out, ...(this.spareCrosses || [])];
    if (this.currentPlan?.modules) this.currentPlan.modules = this.currentPlan.modules.filter(m => !gone.has(m.index));
    this.onPlanModulesChanged?.({ added: 0, removed: out.length });
  }

  /**
   * Moves modules to where Cross Spine's arms meet them, in the station and its plan.
   * @param {Array<{ m: object, by: { x, y, z } }>} moves
   */
  lineUpModules(moves) {
    for (const { m, by } of moves) {
      const from = m.position.clone();
      m.position.set(m.position.x + by.x, m.position.y + by.y, m.position.z + by.z);
      m.updateMatrixWorld(true);
      this.noteLinedUp(m, from, m.quaternion.clone());
    }
  }

  /** Notes where Cross Spine found a module that it has now moved or turned, for putBackLinedUp; the plan follows. */
  noteLinedUp(m, from, turn) {
    this.linedUp ||= new Map();
    const planMod = this.currentPlan?.modules?.find(p => p.index === m.userData?.index);
    const was = this.linedUp.get(m) || { from, turn, plan: planMod?.position && { position: { ...planMod.position }, rotation: planMod.rotation && { ...planMod.rotation } } };
    if (planMod) {
      planMod.position = { x: Math.round(m.position.x), y: Math.round(m.position.y), z: Math.round(-m.position.z) || 0 };
      const r = m.quaternion.angleTo(was.turn) > 1e-3 && this.getModuleCalculatedRotation(m.userData.index);
      if (r) planMod.rotation = { yaw: r.yaw, pitch: r.pitch, roll: r.roll };
    }
    this.linedUp.set(m, { ...was, to: m.position.clone(), turned: m.quaternion.clone() });
  }

  /** The modules Cross Spine moved or turned back as they were; not one that has been moved or turned since. */
  putBackLinedUp() {
    for (const [m, { from, to, turn, turned, plan }] of this.linedUp || []) {
      if (m.parent !== this.modulesGroup || m.position.distanceTo(to) > 0.01 || m.quaternion.angleTo(turned) > 1e-3) continue;
      m.position.copy(from);
      m.quaternion.copy(turn);
      m.updateMatrixWorld(true);
      const planMod = plan && this.currentPlan?.modules?.find(p => p.index === m.userData?.index);
      if (planMod) Object.assign(planMod, { position: { ...plan.position } }, plan.rotation && { rotation: { ...plan.rotation } });
    }
    this.linedUp = null;
  }

  /**
   * The cross to add: the one of the faction most of the station's modules are of, where it connects on
   * all six faces (Argon, Paranid, Teladi, Terran; Split's and Boron's go three ways to the sides), or
   * else Argon's. And its size.
   * @param {object} [like] a cross of the station's to match instead, where that connects on all six
   */
  crossToAdd(like = null) {
    const count = {};
    for (const m of this.modulesGroup.children) {
      const race = !m.userData?.addedCross && /(?:^|_)(arg|par|tel|ter|spl|bor)_/i.exec(m.userData?.macro || '')?.[1].toLowerCase();
      if (race) count[race] = (count[race] || 0) + 1;
    }
    const most = /^struct_(par|tel|ter|arg)_/i.exec(like?.userData?.macro || '')?.[1].toLowerCase() || Object.keys(count).sort((a, b) => count[b] - count[a] || (b === 'arg') - (a === 'arg'))[0];
    const race = ['par', 'tel', 'ter'].includes(most) ? most : 'arg', side = race === 'ter' ? 800 : 400;
    return { macro: `struct_${race}_cross_01_macro`, size: { x: side, y: 400, z: side } };
  }

  /**
   * Where a cross of this size would first touch a module's hull, coming from each spot round it
   * (sideSpots): measured on its triangles, as the box may reach past the hull there. Kept by the kind
   * of module and the way it is turned.
   */
  moduleHullSides(m, size) {
    const box = this.getModuleWorldBoundingBox(m), axes = ['x', 'y', 'z'], DEEP = 150;
    const spots = sideSpots(box), kept = (this.hullDepths ||= new Map());
    const key = [m.userData?.macro, size.x, size.y, size.z, ...m.quaternion.toArray().map(x => Math.round(x * 100) + 0)].join();
    let depths = m.userData?.macro ? kept.get(key) : null;
    if (!depths) {
      depths = new Float32Array(spots.length).fill(Infinity);
      m.updateMatrixWorld(true);
      const lo = box.min.toArray(), hi = box.max.toArray(), size3 = axes.map(k => size[k]), at = spots.map(q => axes.map(k => q.spot[k]));
      const sides = [0, 1, 2].flatMap(k => [-1, 1].map(d => ({ k, d, a: (k + 1) % 3, b: (k + 2) % 3, of: spots.map((q, n) => (axes[k] === q.k && q.d === d ? n : -1)).filter(n => n >= 0) })));
      const p = [0, 1, 2].map(() => new THREE.Vector3()), c = p.map(() => [0, 0, 0]);
      const measure = (o) => {
        const pos = o.geometry.attributes.position, index = o.geometry.index, count = index ? index.count : pos.count;
        for (let t = 0; t + 2 < count; t += 3) {
          for (let v = 0; v < 3; v++) p[v].fromBufferAttribute(pos, index ? index.getX(t + v) : t + v).applyMatrix4(o.matrixWorld).toArray(c[v]);
          for (const { k, d, a, b, of } of sides) {
            const inward = (v) => (d > 0 ? hi[k] - c[v][k] : c[v][k] - lo[k]), near = Math.min(inward(0), inward(1), inward(2));
            if (near > DEEP) continue;
            const a0 = Math.min(c[0][a], c[1][a], c[2][a]), a1 = Math.max(c[0][a], c[1][a], c[2][a]), b0 = Math.min(c[0][b], c[1][b], c[2][b]), b1 = Math.max(c[0][b], c[1][b], c[2][b]);
            for (const n of of) {
              if (near < depths[n] && a1 > at[n][a] - size3[a] * 0.45 && a0 < at[n][a] + size3[a] * 0.45 && b1 > at[n][b] - size3[b] * 0.45 && b0 < at[n][b] + size3[b] * 0.45) depths[n] = near;
            }
          }
        }
      };
      (function walk(o) {
        if (o !== m && (o.visible === false || o.name === 'module_snaps_group' || o.userData?.isSnapPoint)) return;
        if (o.isMesh && o.geometry?.attributes?.position) measure(o);
        o.children.forEach(walk);
      })(m);
      if (m.userData?.macro) kept.set(key, depths);
    }
    // (none there, or so deep that the cross would be inside the module: no place for one)
    return spots.flatMap(({ k, d, spot }, n) => (depths[n] <= DEEP ? [{ k, d, spot, at: d > 0 ? box.max[k] - Math.max(0, depths[n]) : box.min[k] + Math.max(0, depths[n]) }] : []));
  }

  /** Where all modules stand, and the plot, as text: the same places give the same Cross Spine. */
  poseKey() {
    const pb = getPlotBoundingBox(this.currentPlotConfig || getCurrentPlotConfig());
    return JSON.stringify([pb.minX, pb.maxX, pb.minY, pb.maxY, pb.minZ, pb.maxZ, ...this.modulesGroup.children.filter(m => !m.userData?.addedCross)
      .map(m => [m.uuid, ...m.position.toArray().map(v => Math.round(v * 100) + 0), ...m.quaternion.toArray().map(v => Math.round(v * 1e4) + 0)])]);
  }

  /**
   * With the docks placed first and no other Layers (docksAlone): puts every other module where Cross Spine
   * has it with the docks where they stood before (docksStood), so that placing the docks moves none of them.
   * The docks stay where they are held.
   * @returns {{ at: { x, y, z } }} a place in the spine's column
   */
  standAsWithoutDocks() {
    const held = this.heldDocks;
    const pose = (m, position, quaternion) => { m.position.copy(position); m.quaternion.copy(quaternion); m.updateMatrixWorld(true); };
    for (const m of held.keys()) { const at = this.docksStood?.get(m); if (at) pose(m, at.position, at.quaternion); }
    this.heldDocks = null;
    try {
      if (this.spineAlone?.key !== this.poseKey()) this.addStructures(true);
      else for (const [m, position, quaternion] of this.spineAlone.poses) {
        const from = m.position.clone(), turn = m.quaternion.clone();
        if (held.has(m) || (from.distanceTo(position) < 1e-3 && turn.angleTo(quaternion) < 1e-4)) continue;
        pose(m, position, quaternion);
        this.noteLinedUp(m, from, turn);
      }
    } finally {
      this.heldDocks = held;
      this.keepHeldDocks();
      for (const m of held.keys()) {
        const plan = this.linedUp?.get(m)?.plan, planMod = plan && this.currentPlan?.modules?.find(p => p.index === m.userData?.index);
        if (planMod) Object.assign(planMod, { position: { ...plan.position } }, plan.rotation && { rotation: { ...plan.rotation } });
        this.linedUp?.delete(m);
      }
    }
    return { at: this.spineAlone.at };
  }

  /**
   * Cross Spine: one upright spine of new crosses (crossToAdd) through the station's middle, with the
   * structure modules that already stand in line with it as part of it, and arms from it to the modules
   * (placeCrossSpine). A station with exactly one cross (_cross_01) of its own has it in that one's column.
   * Add Structures: the fewest crosses that join the modules (placeJoiningCrosses), after a Cross Spine those that it could not reach. Both take the modules as they stand. Only
   * Cross Spine turns any, the habitats with their shortest side to it (turnHabitatsToSpine), and moves any: those that do not line up with it, to where the last cross of
   * their arm is (lineUpModules; not the docks placed first). No cross is added that is not part of a chain between two separate modules.
   * The crosses stay in the plot and out of every docking lane.
   * @param {boolean} [onlyMove] only move the modules, without adding any cross
   */
  addStructures(onlyMove = false) {
    const pb = getPlotBoundingBox(this.currentPlotConfig || getCurrentPlotConfig());
    const wants = (id) => getDecoratorSteps().some(s => s.decoratorId === id);
    const crosses = this.modulesGroup.children.filter(m => !m.userData?.addedCross && /^struct_[a-z]+_cross_01(_macro)?$/i.test(m.userData?.macro || ''));
    const only = wants(CROSS_SPINE) && crosses.length === 1 ? crosses[0] : null;
    const { macro, size } = this.crossToAdd(only);
    const room = { min: { x: pb.minX, y: pb.minY, z: pb.minZ }, max: { x: pb.maxX, y: pb.maxY, z: pb.maxZ } };
    // (with only Docks in the Layers: every other module where Cross Spine has it without them)
    const alone = this.heldDocks && this.docksAlone() ? this.standAsWithoutDocks() : null, allFixed = !!alone;
    const read = () => this.modulesGroup.children.filter(m => !m.userData?.addedCross).map(m => {
      const dots = (m.getObjectByName('module_snaps_group')?.children || []).filter(d => d.userData?.isSnapPoint);
      return {
        key: m,
        fixed: allFixed || !!this.heldDocks?.has(m),
        structure: /^struct_/i.test(m.userData?.macro || ''),
        box: this.getModuleWorldBoundingBox(m),
        snaps: dots.map(d => ({ position: d.getWorldPosition(new THREE.Vector3()), normal: this.getSnapWorldNormal(m, d) })),
        sides: (size) => this.moduleHullSides(m, size),
        lanes: isPierModule(m) ? (getPierClampTunnelShapes(m, pb, this) || []).flatMap(t => t.pieces) : []
      };
    });
    let modules = read();
    const turned = (spine) => (this.turnHabitatsToSpine(spine) ? (modules = read()) : null);
    const before = wants(CROSS_SPINE) && !this.heldDocks ? this.poseKey() : null;
    const found = alone ? placeCrossSpine(modules, room, size, modules.findIndex(m => m.key === only), null, alone.at) :
      wants(CROSS_SPINE) ? placeCrossSpine(modules, room, size, modules.findIndex(m => m.key === only), turned) : placeJoiningCrosses(modules, room, size);
    if (wants(CROSS_SPINE)) console.log(`[StationViewer] Cross Spine: ${found.spine} new crosses and ${found.used.length} structure modules of the station's in the spine, ${found.attached} modules or parts attached, ${found.squared} of them moved to a square arm (${found.moves.length} modules moved) and ${found.fitted} by stepped arms (${found.hull} flush against the hull; steps up to ${Math.round(found.shift)} m)`);
    if (found.moves?.length) this.lineUpModules(found.moves.map(({ i, by }) => ({ m: modules[i].key, by })));
    if (before) this.spineAlone = { key: before, at: found.at, poses: this.modulesGroup.children.filter(m => !m.userData?.addedCross).map(m => [m, m.position.clone(), m.quaternion.clone()]) };
    if (onlyMove) return null;
    if (wants(CROSS_SPINE) && wants(ADD_STRUCTURES)) {
      const by = new Map(found.moves.map(q => [q.i, q.by])), add = (p, d) => ({ x: p.x + d.x, y: p.y + d.y, z: p.z + d.z });
      const stand = modules.map((m, i) => { const d = by.get(i), box = (b) => ({ min: add(b.min, d), max: add(b.max, d) }); return d ? { ...m, box: box(m.box), lanes: m.lanes.map(box), snaps: m.snaps.map(s => ({ ...s, position: add(s.position, d) })) } : m; });
      const rest = placeJoiningCrosses([...stand, ...found.places.map(p => crossAt(p, size))], room, size);
      Object.assign(found, { places: [...found.places, ...rest.places], left: rest.left });
    }
    console.log(`[StationViewer] Adding ${found.places.length} ${macro}: ${found.parts} separate parts now ${found.left}`);
    this.structuresFound = found;
    // (crosses that nothing but the next ones are attached to: 800 m pieces of the same faction for two, 400 m for one)
    const pieces = straightPieces(found.places, found.moves?.length ? read() : modules, size).map(({ along, length, ...p }) => (
      along ? { ...p, macro: macro.replace('_cross_01', `_${along === 'y' ? 'vertical' : 'base'}_${length === 800 ? '02' : '01'}`), yaw: along === 'x' ? 90 : 0 } : p));
    return this.addCrosses(pieces, macro).catch(err => console.error('[StationViewer] Adding crosses failed:', err));
  }

  /**
   * Puts a cross of this kind, or the place's own (macro, turned by yaw), in each of these places (scene coordinates), in the station and its plan. While the
   * first ones load the decorators may be processed again: the places asked for last count. Dropped when
   * another plan is loaded meanwhile or the crosses are no longer wanted.
   */
  async addCrosses(places, macro = 'struct_arg_cross_01_macro') {
    this.crossPlaces = places;
    if (this.addingCrosses || !places.length) return;
    this.addingCrosses = true;
    const plan = this.currentPlan, loadId = this.planLoadId;
    const stale = () => this.currentPlan !== plan || this.planLoadId !== loadId;
    const ready = [], firsts = new Map(), kindOf = (p) => p.macro || macro;
    // (the kind there are not enough of yet)
    const lacking = () => {
      const have = {};
      for (const m of ready) have[m.userData.macro] = (have[m.userData.macro] || 0) + 1;
      return this.crossPlaces.map(kindOf).find(kind => !(have[kind]-- > 0));
    };
    try {
      let next = Math.max(0, ...plan.modules.map(m => m.index || 0), ...(this.spareCrosses || []).map(m => m.userData.index)) + 1;
      for (let macro = lacking(); macro; macro = lacking()) {
        const at = (this.spareCrosses || []).findIndex(m => m.userData.macro === macro), first = firsts.get(macro);
        if (at >= 0) { ready.push(...this.spareCrosses.splice(at, 1)); continue; }
        const mod = { index: next++, macro, connection: '', predecessor: null, position: { x: 0, y: 0, z: 0 }, rotation: { yaw: 0, pitch: 0, roll: 0 } };
        // (those of a kind are all alike: the others are copies of the first, before it had its snap points)
        const group = first ? copyModuleSharing(first) : await this.loadModuleMesh(mod) || createProceduralModule(macro, THREE);
        this.poseModuleGroup(group, mod);
        group.userData.addedCross = true;
        this.dressModuleGroup(group, mod);
        // (no lights: another number of them would have every shader compiled again)
        group.traverse(child => { if (child.isLight) { child.visible = false; child.userData.offToLimitLights = true; } });
        if (!first) { await this.precompileShaders(group); firsts.set(macro, copyModuleSharing(group)); }
        if (stale()) { this.discardUnplacedModuleGroup(group); break; }
        this.buildModuleSnapPoints(group, macro);
        ready.push(group);
      }
    } finally {
      this.addingCrosses = false;
    }
    if (stale()) { for (const m of ready) this.discardUnplacedModuleGroup(m); return; }
    const used = this.wantsAddedCrosses() ? this.crossPlaces.map(p => ready.splice(ready.findIndex(m => m.userData.macro === kindOf(p)), 1)[0]) : [];
    this.spareCrosses = [...ready, ...(this.spareCrosses || [])];
    if (!used.length) return;
    used.forEach((m, i) => {
      const p = this.crossPlaces[i], yaw = p.yaw || 0;
      this.modulesGroup.add(m);
      m.rotation.copy(computeModuleGroupRotation(yaw, 0, 0));
      m.position.set(p.x, p.y, p.z);
      m.updateMatrixWorld(true);
      plan.modules.push({ index: m.userData.index, macro: m.userData.macro, connection: '', predecessor: null, added: true, position: { x: Math.round(p.x), y: Math.round(p.y), z: Math.round(-p.z) || 0 }, rotation: { yaw, pitch: 0, roll: 0 } });
    });
    if (this.isColorized) this.setColorized(true);
    if (this.wireframeMode) this.toggleWireframe(true);
    this.setBuildProgress(this.currentBuildProgressPercentage);
    this.updatePlotBoxViolations();
    this.onPlanModulesChanged?.({ added: used.length, removed: 0 });
    this.renderScene();
  }

  /**
   * Resolves the DAE asset entry (hash-table key, folder path and default component files)
   * for a module macro, including faction → gen/arg fallbacks.
   * @param {string} macro
   * @returns {{ baseName: string, folderPath: string|null, defaultFiles: string[] }}
   */
  resolveModuleAssetEntry(macro) {
    return daeAssetIndex.resolveModuleAssetEntry(macro);
  }

  /**
   * Returns the active component file list for a module: the user's selection if one
   * exists for this module index + macro, otherwise the default hash-table files.
   */
  /**
   * The game's part animations for a module asset folder (its .ANI file), by part name.
   * @param {string} folderPath
   * @returns {Promise<Map<string, Array>>}
   */
  loadModuleAnimations(folderPath) {
    return loadModuleAniClips(folderPath);
  }

  getModuleActiveComponentFiles(index, macro) {
    const sel = this.moduleComponentSelections?.get(index);
    if (sel && sel.macro === macro) return [...sel.files];
    return this.resolveModuleAssetEntry(macro).defaultFiles;
  }

  /**
   * Lists every component (.dae) file available in the module's asset folder, flagged with
   * whether it is currently included in the render.
   * @param {number} index
   * @returns {Promise<{ folderPath: string|null, components: Array<{ file: string, checked: boolean, isDefault: boolean }> }>}
   */
  async getModuleComponentOptions(index) {
    const targetModule = this.modulesGroup?.children?.find(c => c.userData.index === index);
    const macro = targetModule?.userData?.macro;
    if (!macro) return { folderPath: null, components: [] };

    const { folderPath, defaultFiles } = this.resolveModuleAssetEntry(macro);
    if (!folderPath) return { folderPath: null, components: [] };

    let folderFiles = [];
    try {
      const resp = await fetch(`/api/module-asset-files?folder=${encodeURIComponent(folderPath)}`);
      if (resp.ok) {
        const data = await resp.json();
        folderFiles = Array.isArray(data.files) ? data.files : [];
      }
    } catch (_) { /* fall back to default list */ }

    const allFiles = [...new Set([...folderFiles, ...defaultFiles])].sort();
    const active = new Set(this.getModuleActiveComponentFiles(index, macro));
    const defaults = new Set(defaultFiles);
    return {
      folderPath,
      components: allFiles.map(file => ({ file, checked: active.has(file), isDefault: defaults.has(file) }))
    };
  }

  /**
   * Re-renders a single module's mesh using the given component files, preserving the
   * module's transform, snap points and selection state.
   * @param {number} index
   * @param {string[]} files
   */
  async setModuleComponentFiles(index, files) {
    const targetModule = this.modulesGroup.children.find(c => c.userData.index === index);
    if (!targetModule) return false;
    const macro = targetModule.userData.macro;

    if (!this.moduleComponentSelections) this.moduleComponentSelections = new Map();
    this.moduleComponentSelections.set(index, { macro, files: [...files] });

    if (this.animatedTextures && this.animatedTextures.length > 0) {
      this.animatedTextures = this.animatedTextures.filter(t => t.moduleIndex !== index);
    }

    const newRoot = files.length > 0 ? await this.loadModuleMesh({ index, macro }) : null;
    const newMeshGroup = newRoot ? newRoot.getObjectByName('module_mesh_group') : new THREE.Group();
    newMeshGroup.name = 'module_mesh_group';

    // Swap mesh groups inside the existing module group (transform & snaps untouched)
    const oldMeshGroup = targetModule.getObjectByName('module_mesh_group');
    if (oldMeshGroup) {
      if (this.animatedParts && this.animatedParts.length > 0) {
        this.animatedParts = this.animatedParts.filter(p => {
          if (!p.object) return false;
          let isDescendant = false;
          oldMeshGroup.traverse(child => {
            if (child === p.object) isDescendant = true;
          });
          return !isDescendant && p.object !== oldMeshGroup;
        });
      }
      targetModule.remove(oldMeshGroup);
      disposeModuleGeometry(oldMeshGroup);
    }
    targetModule.add(newMeshGroup);
    this.limitModuleLights(newMeshGroup);

    if (this.sharedMaterialRegistry) shareModuleMaterials(newMeshGroup, this.sharedMaterialRegistry);
    newMeshGroup.traverse(child => {
      if (child.isMesh) {
        child.castShadow = castsShadow(child);
        child.receiveShadow = true;
        child.userData.moduleIndex = index;
      }
    });

    if (this.wireframeMode) this.toggleWireframe(true);
    if (this.isColorized) this.setColorized(true);
    targetModule.updateMatrixWorld(true);

    if (this.selectedModuleIndex === index) {
      this.selectModuleByIndex(index, false);
    }
    return true;
  }

  shouldAnimateModule(moduleIndex) {
    if (this.allowAllAnimations) return true;
    if (moduleIndex === undefined || moduleIndex === null) return true;
    if (this.componentsToggledModuleIndex === null) return false;
    if (this.componentsToggledModuleIndex !== undefined) {
      return this.componentsToggledModuleIndex === moduleIndex;
    }
    return true;
  }

  /**
   * Module Component mode shows only its module: every other module is hidden, remembering whether
   * each was visible so leaving the mode restores the station exactly as it was.
   * @param {number} index the module the mode shows
   */
  isolateModuleForComponents(index) {
    if (!this.modulesGroup) return;
    if (!this.componentsIsolation) this.componentsIsolation = new Map();
    for (const mod of this.modulesGroup.children) {
      if (!this.componentsIsolation.has(mod)) this.componentsIsolation.set(mod, mod.visible);
      mod.visible = mod.userData?.index === index;
    }
    if (typeof this.renderScene === 'function') this.renderScene();
  }

  /** Puts back the module visibility Module Component mode changed. */
  restoreComponentsIsolation() {
    if (!this.componentsIsolation) return;
    for (const [mod, wasVisible] of this.componentsIsolation) {
      if (mod.parent) mod.visible = wasVisible;
    }
    this.componentsIsolation = null;
    if (typeof this.updatePlotBoxViolations === 'function') this.updatePlotBoxViolations();
    if (typeof this.renderScene === 'function') this.renderScene();
  }

  async setModuleComponentsToggled(index, toggled) {
    if (toggled) {
      if (this.componentsToggledModuleIndex === index) return;
      const prev = this.componentsToggledModuleIndex;
      this.componentsToggledModuleIndex = index;
      this.isolateModuleForComponents(index);
      if (prev !== null && prev !== undefined && prev !== index) {
        if (this.animatedParts && this.animatedParts.length > 0) {
          this.animatedParts = this.animatedParts.filter(p => p.moduleIndex !== prev);
        }
        if (this.animatedTextures && this.animatedTextures.length > 0) {
          this.animatedTextures = this.animatedTextures.filter(t => t.moduleIndex !== prev);
        }
        const prevTarget = this.modulesGroup?.children?.find(c => c.userData.index === prev);
        if (prevTarget) {
          const macro = prevTarget.userData.macro;
          const activeFiles = this.getModuleActiveComponentFiles(prev, macro);
          await this.setModuleComponentFiles(prev, activeFiles);
        }
      }
      const targetModule = this.modulesGroup?.children?.find(c => c.userData.index === index);
      if (targetModule) {
        const macro = targetModule.userData.macro;
        const activeFiles = this.getModuleActiveComponentFiles(index, macro);
        await this.setModuleComponentFiles(index, activeFiles);
      }
    } else {
      if (this.componentsToggledModuleIndex !== index && index !== null && index !== undefined) return;
      const prevIndex = index ?? this.componentsToggledModuleIndex;
      this.componentsToggledModuleIndex = null;
      this.restoreComponentsIsolation();
      if (prevIndex !== null && prevIndex !== undefined) {
        if (this.animatedParts && this.animatedParts.length > 0) {
          this.animatedParts = this.animatedParts.filter(p => p.moduleIndex !== prevIndex);
        }
        if (this.animatedTextures && this.animatedTextures.length > 0) {
          this.animatedTextures = this.animatedTextures.filter(t => t.moduleIndex !== prevIndex);
        }
        const targetModule = this.modulesGroup?.children?.find(c => c.userData.index === prevIndex);
        if (targetModule) {
          const macro = targetModule.userData.macro;
          const activeFiles = this.getModuleActiveComponentFiles(prevIndex, macro);
          await this.setModuleComponentFiles(prevIndex, activeFiles);
        }
      }
    }
  }

  isModuleComponentsToggled(index) {
    return this.componentsToggledModuleIndex === index;
  }

  setModuleAnimationHalted(index, halted) {
    if (!this.haltedModuleAnimations) this.haltedModuleAnimations = new Set();
    if (halted) {
      this.haltedModuleAnimations.add(index);
    } else {
      this.haltedModuleAnimations.delete(index);
    }
  }

  isModuleAnimationHalted(index) {
    return !!this.haltedModuleAnimations && this.haltedModuleAnimations.has(index);
  }

  setBillboardState(state, moduleIndex = null) {
    let matched = false;
    this.modulesGroup.traverse(obj => {
      if (obj.userData && typeof obj.userData.setBillboardState === 'function') {
        if (moduleIndex !== null && moduleIndex !== undefined) {
          let cur = obj;
          let modIdx = cur.userData ? cur.userData.moduleIndex : undefined;
          while (cur && modIdx === undefined && cur !== this.modulesGroup) {
            cur = cur.parent;
            if (cur && cur.userData && cur.userData.moduleIndex !== undefined) {
              modIdx = cur.userData.moduleIndex;
            }
          }
          if (modIdx !== moduleIndex) return;
        }
        obj.userData.setBillboardState(state, true);
        matched = true;
      }
    });
    if (this.animatedParts) {
      this.animatedParts.forEach(part => {
        if (part.object && part.object.userData && typeof part.object.userData.setBillboardState === 'function') {
          if (moduleIndex === null || moduleIndex === undefined || part.moduleIndex === moduleIndex) {
            part.object.userData.setBillboardState(state, true);
            matched = true;
          }
        }
      });
    }
    if (typeof this.renderScene === 'function') {
      this.renderScene();
    }
    return matched;
  }

  getBillboardState(moduleIndex = null) {
    let foundState = null;
    this.modulesGroup.traverse(obj => {
      if (foundState !== null) return;
      if (obj.userData && (obj.userData.manualBillboardState || obj.userData.currentBillboardState)) {
        if (moduleIndex !== null && moduleIndex !== undefined) {
          let cur = obj;
          let modIdx = cur.userData ? cur.userData.moduleIndex : undefined;
          while (cur && modIdx === undefined && cur !== this.modulesGroup) {
            cur = cur.parent;
            if (cur && cur.userData && cur.userData.moduleIndex !== undefined) {
              modIdx = cur.userData.moduleIndex;
            }
          }
          if (modIdx !== moduleIndex) return;
        }
        foundState = obj.userData.manualBillboardState || obj.userData.currentBillboardState || 'auto';
      }
    });
    return foundState || 'auto';
  }

  hasModuleBillboards(moduleIndex = null) {
    let hasBillboards = false;
    this.modulesGroup.traverse(obj => {
      if (hasBillboards) return;
      if (obj.userData && (obj.userData.isolatedBillboards || typeof obj.userData.setBillboardState === 'function' || obj.userData.billboardStateAUvs)) {
        if (moduleIndex !== null && moduleIndex !== undefined) {
          let cur = obj;
          let modIdx = cur.userData ? cur.userData.moduleIndex : undefined;
          while (cur && modIdx === undefined && cur !== this.modulesGroup) {
            cur = cur.parent;
            if (cur && cur.userData && cur.userData.moduleIndex !== undefined) {
              modIdx = cur.userData.moduleIndex;
            }
          }
          if (modIdx !== moduleIndex) return;
        }
        hasBillboards = true;
      }
    });
    return hasBillboards;
  }

  /**
   * Tells the viewer whether the X4 game assets are available, as a promise of a boolean (see
   * src/app/game-assets-check.js). Model loads wait for it; when it resolves to false they return
   * null without downloading anything, so modules are drawn as placeholders. A rejected check
   * counts as available, i.e. loading behaves as if no check had been made.
   * @param {Promise<boolean>|boolean} availability
   */
  setGameAssetsAvailability(availability) {
    this.gameAssetsAvailable = Promise.resolve(availability).then(
      (available) => { this.gameAssetsMissing = !available; return !!available; },
      () => true
    );
  }

  async loadModuleMesh(mod) {
    if (this.gameAssetsAvailable && !(await this.gameAssetsAvailable)) return null;
    return loadModuleMesh(this, mod, {
      partMainOffsets: PART_MAIN_OFFSETS,
      componentOffsets: COMPONENT_OFFSETS,
      partParents: COMPONENT_PART_PARENTS,
      log: sendLogToVSC
    });
  }

  async applyTexturesToMeshGroup(group, url, moduleIndex) {
    return applyTexturesToMeshGroup(this, group, url, moduleIndex);
  }

  getRaceGlowColor(contextStr = '') {
    return getRaceGlowColor(contextStr);
  }

  getRaceHullColor(contextStr = '') {
    return getRaceHullColor(contextStr);
  }

  /**
   * Resolves PBR texture URLs for a model component.
   * Delegates to the pure resolver in @x4/adapter-three.
   */
  resolveTextureForModel(modelUrl, materialName = '') {
    return resolveTextureForModel(modelUrl, materialName);
  }

  async loadDdsTexture(url) {
    return loadDdsTexture(this, url);
  }

  loadBinaryModel(binUrl, jsonUrl) {
    return loadBinaryModel(this, binUrl, jsonUrl);
  }

  loadColladaModel(url) {
    return loadColladaModel(this, url);
  }

  /** Prebuilt scene for a .dae part (npm run generate:scene-cache), or null to load the .dae. */
  loadCachedScene(daeUrl) {
    return loadCachedScene(this, daeUrl, sendLogToVSC);
  }

  clear() {
    // Clear selection
    this.deselect();
    this.clearFilterHighlights();
    // The modules Module Component mode hid are going with the plan
    this.componentsIsolation = null;
    // The crosses the layout added are not the plan's (it may be loaded again)
    if (this.currentPlan?.modules?.some(m => m.added)) this.currentPlan.modules = this.currentPlan.modules.filter(m => !m.added);
    for (const m of this.spareCrosses || []) disposeModuleGeometry(m);
    this.spareCrosses = [];

    // Remove all modules
    while (this.modulesGroup.children.length > 0) {
      const child = this.modulesGroup.children[0];
      this.modulesGroup.remove(child);
      disposeModuleGeometry(child); // release geometry made for this module (templates stay cached)
    }
    this.snapDots = [];
    this.animatedTextures = [];
    this.animatedParts = [];
    this.haltedModuleAnimations = new Set();
    this.componentsToggledModuleIndex = null;
    this.redOutsideModules = new Set();
    this.updatePierExclusionZones();
    this.updateOutsidePlotFeedback();
  }

  clearFilterHighlights() {
    if (this.highlightHelpers) {
      this.highlightHelpers.forEach(helper => {
        this.scene.remove(helper);
        helper.dispose();
      });
      this.highlightHelpers = [];
    }
  }

  highlightModulesByFilter(categoryFilter, macroFilter) {
    this.clearFilterHighlights();

    if (categoryFilter === 'all' && !macroFilter) return;

    this.modulesGroup.children.forEach(child => {
      if (!child.visible) return;

      const macro = child.userData.macro;
      const category = getModuleCategory(macro);
      let matches = false;

      if (macroFilter) {
        matches = (macro === macroFilter);
      } else if (categoryFilter && categoryFilter !== 'all') {
        matches = (category === categoryFilter);
      }

      if (matches) {
        const helper = new THREE.BoxHelper(child, 0x00F5FF);
        helper.material = new THREE.LineBasicMaterial({
          color: 0x00F5FF,
          transparent: true,
          opacity: 0.8,
          depthTest: false,
          linewidth: 2
        });
        this.scene.add(helper);
        this.highlightHelpers.push(helper);
      }
    });
  }

  fitCameraToStation() {
    let box = new THREE.Box3();
    let hasContent = false;

    if (this.modulesGroup && this.modulesGroup.children.length > 0) {
      this.modulesGroup.traverse(child => {
        if (child.isMesh && !isTextureOrEffectMesh(child)) {
          box.expandByObject(child);
          hasContent = true;
        }
      });
      if (!hasContent) {
        box.setFromObject(this.modulesGroup);
        hasContent = !box.isEmpty();
      }
    }

    if (!hasContent) {
      if (this.stationPlotGroup) {
        const pConfig = this.currentPlotConfig || getCurrentPlotConfig() || DEFAULT_PLOT_CONFIG;
        const bb = getPlotBoundingBox(pConfig);
        box.min.set(bb.minX, bb.minY, bb.minZ);
        box.max.set(bb.maxX, bb.maxY, bb.maxZ);
        hasContent = true;
      }
    }

    if (!hasContent) return;

    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());

    // Update controls target to center of station
    this.controls.target.copy(center);

    // Calculate dynamic distance to fit bounding sphere
    const maxDim = Math.max(size.x, size.y, size.z);
    const fov = this.camera.fov * (Math.PI / 180);
    let cameraZ = Math.abs(maxDim / 2 / Math.tan(fov / 2));
    cameraZ *= 1.35; // Add pad offset factor

    // Dynamically adjust controls maxDistance so the user can zoom out as far as needed
    this.controls.maxDistance = Math.max(50000, cameraZ * 4);

    // Keep distance within reasonable boundaries
    cameraZ = Math.max(120, cameraZ);

    this.camera.position.set(center.x + cameraZ * 0.7, center.y + cameraZ * 0.5, center.z + cameraZ * 0.7);
    this.controls.update();
  }

  getStationMeasurements() {
    if (!this.modulesGroup || this.modulesGroup.children.length === 0) return null;
    const box = new THREE.Box3();
    let hasStructuralMesh = false;
    this.modulesGroup.traverse(child => {
      if (child.isMesh && !isTextureOrEffectMesh(child)) {
        box.expandByObject(child);
        hasStructuralMesh = true;
      }
    });

    if (!hasStructuralMesh || box.isEmpty()) {
      const initialBox = new THREE.Box3();
      this.modulesGroup.children.forEach(mod => {
        const size = this.getModuleInitialSize(mod);
        initialBox.expandByPoint(new THREE.Vector3(
          mod.position.x - size.x / 2,
          mod.position.y - size.y / 2,
          mod.position.z - size.z / 2
        ));
        initialBox.expandByPoint(new THREE.Vector3(
          mod.position.x + size.x / 2,
          mod.position.y + size.y / 2,
          mod.position.z + size.z / 2
        ));
      });
      return initialBox.getSize(new THREE.Vector3());
    }

    return box.getSize(new THREE.Vector3());
  }

  setColorized(enabled) {
    this.isColorized = !!enabled;
    if (!this.modulesGroup) return;

    if (!this.categoryMaterials) {
      this.categoryMaterials = {};
      for (const cat in CATEGORY_COLORS) {
        this.categoryMaterials[cat] = new THREE.MeshStandardMaterial({
          color: new THREE.Color(CATEGORY_COLORS[cat]),
          roughness: 0.4,
          metalness: 0.2
        });
      }
    }

    this.modulesGroup.children.forEach(group => {
      const macro = group.userData.macro;
      const category = getModuleCategory(macro);
      const coloredMat = this.categoryMaterials[category] || this.categoryMaterials['structure'];

      group.traverse(child => {
        if (child.isMesh && (!child.userData || !child.userData.isSnapPoint)) {
          if (this.isColorized) {
            if (!child.userData.originalMaterial) {
              child.userData.originalMaterial = child.material;
            }
            const origMat = child.userData.originalMaterial;
            const isEffect = isTextureOrEffectMesh(child) ||
              (origMat && (origMat.transparent || origMat.opacity < 0.95 || child.name?.toLowerCase().includes('water')));
            if (isEffect) {
              child.material = origMat;
            } else {
              child.material = coloredMat;
            }
          } else {
            if (child.userData.originalMaterial) {
              child.material = child.userData.originalMaterial;
            }
          }
        }
      });
    });
  }

  fitCameraToSelection(categoryFilter, macroFilter = null) {
    if (!this.currentPlan) return;

    // Find all meshes matching category and/or macro
    const matchingMeshes = [];
    this.modulesGroup.traverse(child => {
      if (child.isMesh && child.visible && !isTextureOrEffectMesh(child)) {
        // Find top level module object index
        let hitObj = child;
        let moduleIdx = hitObj.userData.moduleIndex;
        while (hitObj && moduleIdx === undefined) {
          hitObj = hitObj.parent;
          if (hitObj) moduleIdx = hitObj.userData.index;
        }

        if (moduleIdx !== undefined) {
          const mod = this.currentPlan.modules.find(m => m.index === moduleIdx);
          if (mod) {
            const cat = getModuleCategory(mod.macro);
            const matchesCat = (categoryFilter === 'all' || cat === categoryFilter);
            const matchesMacro = (!macroFilter || mod.macro === macroFilter);
            if (matchesCat && matchesMacro) {
              matchingMeshes.push(child);
            }
          }
        }
      }
    });

    if (matchingMeshes.length === 0) return;

    // Calculate bounding box of matching meshes
    const box = new THREE.Box3();
    matchingMeshes.forEach(mesh => {
      box.expandByObject(mesh);
    });

    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());

    // Fit camera
    const maxDim = Math.max(size.x, size.y, size.z);
    const fov = this.camera.fov * (Math.PI / 180);
    let cameraDist = Math.abs(maxDim / 2 / Math.tan(fov / 2));
    cameraDist *= 1.35; // pad factor
    cameraDist = Math.max(100, cameraDist);

    // Smoothly transition camera position and controls target
    const direction = new THREE.Vector3().subVectors(this.camera.position, this.controls.target).normalize();
    const endTar = center.clone();
    const endCam = center.clone().add(direction.multiplyScalar(cameraDist));

    const duration = 800; // ms
    const startCam = this.camera.position.clone();
    const startTar = this.controls.target.clone();
    const startTime = performance.now();

    const animateTransition = (now) => {
      const elapsed = now - startTime;
      const progress = Math.min(elapsed / duration, 1.0);
      const ease = progress * (2 - progress);

      this.camera.position.lerpVectors(startCam, endCam, ease);
      this.controls.target.lerpVectors(startTar, endTar, ease);
      this.controls.update();

      if (progress < 1.0) {
        requestAnimationFrame(animateTransition);
      }
    };
    requestAnimationFrame(animateTransition);
  }

  /**
   * Get the world-space bounding box for a module, incorporating rotation and scale.
   * Uses structural mesh geometry when available, with fallback to initial size.
   */
  getModuleWorldBoundingBox(targetModule) {
    if (!targetModule) return null;
    targetModule.updateMatrixWorld(true);

    const localBox = this.getModuleLocalBounds(targetModule);
    if (localBox && !localBox.isEmpty()) {
      const worldBox = localBox.clone();
      worldBox.applyMatrix4(targetModule.matrixWorld);
      return worldBox;
    }

    const initSize = this.getModuleInitialSize(targetModule);
    if (initSize) {
      const halfX = initSize.x / 2;
      const halfY = initSize.y / 2;
      const halfZ = initSize.z / 2;
      const min = new THREE.Vector3(-halfX, -halfY, -halfZ);
      const max = new THREE.Vector3(halfX, halfY, halfZ);
      const worldBox = new THREE.Box3(min, max);
      worldBox.applyMatrix4(targetModule.matrixWorld);
      return worldBox;
    }

    const fallbackBox = new THREE.Box3();
    const isPier = isPierModule(targetModule);
    targetModule.traverse(child => {
      if (child.isMesh && !isTextureOrEffectMesh(child) && !(isPier && isGeometryInvisibleComponent(child, true))) {
        fallbackBox.expandByObject(child);
      }
    });
    return fallbackBox.isEmpty() ? null : fallbackBox;
  }

  /**
   * Check if any placed module has any portion of its bounding box outside the current plot BB.
   * Returns true if there is a violation.
   */
  checkPlotBoundViolations() {
    if (!this.modulesGroup || this.modulesGroup.children.length === 0) return false;
    const pCfg = this.currentPlotConfig;
    if (!pCfg || pCfg.enabled === false) return false;

    const plotBb = getPlotBoundingBox(pCfg);
    const EPS = 0.5; // Half-meter tolerance for floating point rounding

    for (const mod of this.modulesGroup.children) {
      if (!mod || !mod.visible) continue;
      const box = this.getModuleWorldBoundingBox(mod);
      if (!box || box.isEmpty()) continue;

      if (
        box.min.x < plotBb.minX - EPS ||
        box.max.x > plotBb.maxX + EPS ||
        box.min.y < plotBb.minY - EPS ||
        box.max.y > plotBb.maxY + EPS ||
        box.min.z < plotBb.minZ - EPS ||
        box.max.z > plotBb.maxZ + EPS
      ) {
        return true;
      }
    }

    return false;
  }

  /**
   * Dynamically update the plot boundary box colors based on whether any module violates the plot BB.
   * If any module is outside the plot BB, color the plot BB red (0xFF0033).
   * Otherwise restore standard holographic cyan (0x00F5FF) and cyber green (0x39FF14).
   */
  updatePlotBoxViolations() {
    // A batch of module changes (e.g. undoing a group move) refreshes once, when it ends
    if (this.deferPlotViolations) return;
    this.updatePierExclusionZones();
    this.updateOutsidePlotFeedback();
    if (!this.stationPlotGroup) return;

    const isViolating = this.checkPlotBoundViolations();

    const boxColor = isViolating ? 0xFF0033 : 0x00F5FF;
    const cornerColor = isViolating ? 0xFF0033 : 0x39FF14;
    const floorColor = isViolating ? 0xFF0033 : 0x00F5FF;

    if (this.stationPlotGroup.userData?.isViolating === isViolating) {
      return;
    }
    this.stationPlotGroup.userData = this.stationPlotGroup.userData || {};
    this.stationPlotGroup.userData.isViolating = isViolating;

    const boxMesh = this.stationPlotGroup.getObjectByName('plot_box_mesh');
    if (boxMesh && boxMesh.material) {
      boxMesh.material.color.setHex(boxColor);
      boxMesh.material.opacity = isViolating ? 0.08 : 0.035;
    }

    const edgesLine = this.stationPlotGroup.getObjectByName('plot_edges_line');
    if (edgesLine && edgesLine.material) {
      edgesLine.material.color.setHex(boxColor);
    }

    const cornerLines = this.stationPlotGroup.getObjectByName('plot_corner_lines');
    if (cornerLines && cornerLines.material) {
      cornerLines.material.color.setHex(cornerColor);
    }

    const floorCross = this.stationPlotGroup.getObjectByName('plot_floor_cross');
    if (floorCross && floorCross.material) {
      floorCross.material.color.setHex(floorColor);
    }
  }

  getModuleLocalBounds(targetModule) {
    if (!targetModule) return null;
    
    const isPier = isPierModule(targetModule);
    const box = new THREE.Box3();
    let hasStructuralMesh = false;

    targetModule.updateMatrixWorld(true);
    const invWorldMatrix = new THREE.Matrix4().copy(targetModule.matrixWorld).invert();

    targetModule.traverse(child => {
      if (child.isMesh) {
        if (isTextureOrEffectMesh(child) || (isPier && isGeometryInvisibleComponent(child, true))) {
          return;
        }
        if (child.geometry) {
          if (!child.geometry.boundingBox) {
            child.geometry.computeBoundingBox();
          }
          const geomBox = child.geometry.boundingBox.clone();
          const localMat = child.matrixWorld.clone().premultiply(invWorldMatrix);
          geomBox.applyMatrix4(localMat);
          box.union(geomBox);
          hasStructuralMesh = true;
        }
      }
    });

    if (!hasStructuralMesh) {
      // Safe fallback that still excludes effect/invisible/geometryinvisible meshes
      const fallbackBox = new THREE.Box3();
      targetModule.traverse(child => {
        if (child.isMesh && !isTextureOrEffectMesh(child) && !(isPier && isGeometryInvisibleComponent(child, true))) {
          if (child.geometry) {
            if (!child.geometry.boundingBox) {
              child.geometry.computeBoundingBox();
            }
            const geomBox = child.geometry.boundingBox.clone();
            const localMat = child.matrixWorld.clone().premultiply(invWorldMatrix);
            geomBox.applyMatrix4(localMat);
            fallbackBox.union(geomBox);
          }
        }
      });
      if (!fallbackBox.isEmpty()) {
        return this.habitatBoxOnGrid(targetModule, fallbackBox);
      }
      return null;
    }

    return this.habitatBoxOnGrid(targetModule, box);
  }

  /** A module's own box, a habitat's about 415 m from side to side taken as 400 m about its middle (habitatSizeOnGrid). */
  habitatBoxOnGrid(m, box) {
    const size = box.getSize(new THREE.Vector3()).toArray(), taken = habitatSizeOnGrid(m.userData?.macro, size);
    return taken === size ? box : box.setFromCenterAndSize(box.getCenter(new THREE.Vector3()), new THREE.Vector3(...taken));
  }

  /**
   * The habitats all stood square, each with its shortest side to the spine: its length then points at it.
   * Each turns about its own middle, and keeps the joints it has. Those that count as 400 m from side to
   * side may reach into each other, as when packed 400 m apart both ways; one that would reach into the
   * spine, any other module, a lane or past the plot turns a cross further from the spine instead, if there
   * is room, or else is only stood square, or left as it is.
   * @param {{ min, max }} spine the spine's box, in scene coordinates
   * @returns {boolean} whether any was turned
   */
  turnHabitatsToSpine(spine) {
    const up = new THREE.Vector3(0, 1, 0), quarter = new THREE.Quaternion().setFromAxisAngle(up, Math.PI / 2);
    const own = this.modulesGroup.children.filter(m => !m.userData.addedCross);
    const habitats = [];
    for (const m of own) {
      if (!/^hab_/i.test(m.userData?.macro || '') || this.heldDocks?.has(m)) continue;
      const local = this.getModuleLocalBounds(m), size = local?.getSize(new THREE.Vector3());
      if (size && Math.abs(size.x - size.z) > 10) habitats.push({ m, long: new THREE.Vector3(size.x > size.z ? 1 : 0, 0, size.x > size.z ? 0 : 1), packs: size.x === 400 || size.z === 400, middle: local.getCenter(new THREE.Vector3()) });
    }
    if (!habitats.length) return false;
    // the nearest turn that is square to the axes, if it is within 10 degrees
    const square = (q) => {
      const axis = (v) => { const k = ['x', 'y', 'z'].reduce((p, c) => (Math.abs(v[c]) > Math.abs(v[p]) ? c : p)); return new THREE.Vector3().setComponent('xyz'.indexOf(k), Math.sign(v[k])); };
      const x = axis(new THREE.Vector3(1, 0, 0).applyQuaternion(q)), y = axis(up.clone().applyQuaternion(q));
      const to = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, x.clone().cross(y)));
      return x.dot(y) === 0 && to.angleTo(q) < Math.PI / 18 ? to : q.clone();
    };
    const boxes = new Map(own.map(m => [m, this.getModuleWorldBoundingBox(m)])), before = new Map(boxes);
    const snapsOf = (m) => (m.getObjectByName('module_snaps_group')?.children || []).filter(d => d.userData?.isSnapPoint);
    const snaps = own.flatMap(m => snapsOf(m).map(d => ({ m, at: d.getWorldPosition(new THREE.Vector3()) })));
    for (const h of habitats) {
      Object.assign(h, { from: h.m.position.clone(), turn: h.m.quaternion.clone() });
      const straight = square(h.turn), c = before.get(h.m).getCenter(new THREE.Vector3());
      const x = c.x - (spine.min.x + spine.max.x) / 2, z = c.z - (spine.min.z + spine.max.z) / 2;
      const to = Math.abs(x) >= Math.abs(z) ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 0, 1);
      // (not one lying on its side, nor one right above or below the spine)
      const upright = Math.abs(up.clone().applyQuaternion(straight).y) > 0.98, beside = Math.max(Math.abs(x), Math.abs(z)) > 10;
      h.joints = snapsOf(h.m).map(d => ({ d, at: d.getWorldPosition(new THREE.Vector3()) })).filter(({ at }) => snaps.some(s => s.m !== h.m && s.at.distanceTo(at) < 10));
      // (what to try, the last first)
      h.turns = [{ q: h.turn }];
      if (straight.angleTo(h.turn) > 1e-3) h.turns.push({ q: straight });
      if (upright && beside && Math.abs(h.long.clone().applyQuaternion(straight).dot(to)) < 0.7) {
        const q = straight.clone().multiply(quarter), out = to.clone().multiplyScalar(Math.sign(to.x ? x : z) * (spine.max.x - spine.min.x));
        h.turns.push({ q, out }, { q });
      }
    }
    const stand = (h) => {
      const { q, out } = h.turns.at(-1);
      h.m.quaternion.copy(q);
      h.m.position.copy(h.from).add(h.middle.clone().applyQuaternion(h.turn)).sub(h.middle.clone().applyQuaternion(q));
      if (out) h.m.position.add(out);
      h.m.updateMatrixWorld(true);
      boxes.set(h.m, this.getModuleWorldBoundingBox(h.m));
    };
    const deep = (a, b) => Math.min(...['x', 'y', 'z'].map(k => Math.min(a.max[k], b.max[k]) - Math.max(a.min[k], b.min[k])));
    const pb = getPlotBoundingBox(this.currentPlotConfig || getCurrentPlotConfig());
    const past = (b) => Math.max(pb.minX - b.min.x, b.max.x - pb.maxX, pb.minY - b.min.y, b.max.y - pb.maxY, pb.minZ - b.min.z, b.max.z - pb.maxZ);
    const lanes = own.filter(isPierModule).flatMap(p => (getPierClampTunnelShapes(p, pb, this) || []).flatMap(t => t.pieces));
    const packs = new Set(habitats.filter(h => h.packs).map(h => h.m));
    let turned = habitats.filter(h => h.turns.length > 1);
    turned.forEach(stand);
    while ((turned = turned.filter(h => h.turns.length > 1)).length) {
      const hits = (h) => {
        const now = boxes.get(h.m), was = before.get(h.m);
        const worse = (o, wasO, slack) => deep(now, o) > Math.max(slack, deep(was, wasO) + 0.5);
        return past(now) > Math.max(0.5, past(was) + 0.5) || worse(spine, spine, 8) || lanes.some(l => worse(l, l, 0.5)) ||
          h.joints.some(({ d, at }) => d.getWorldPosition(new THREE.Vector3()).distanceTo(at) > 5) ||
          own.some(o => o !== h.m && !(h.packs && packs.has(o) && !h.turns.at(-1).out) && worse(boxes.get(o), before.get(o), 8));
      };
      const back = turned.filter(hits);
      if (!back.length) break;
      for (const h of back) { h.turns.pop(); stand(h); }
    }
    for (const h of turned) this.noteLinedUp(h.m, h.from, h.turn);
    return turned.length > 0;
  }

  getModuleInitialSize(macroOrModule) {
    if (!macroOrModule) return new THREE.Vector3(150, 100, 150);
    if (macroOrModule.userData && macroOrModule.userData.initialSize) {
      return macroOrModule.userData.initialSize.clone();
    }
    const macro = typeof macroOrModule === 'string'
      ? macroOrModule
      : (macroOrModule.userData?.macro || macroOrModule.macro);
    const size = getInitialModuleDimensions(macro);
    return new THREE.Vector3(size.x, size.y, size.z);
  }

  getModuleInitialBounds(macroOrModule) {
    const macro = typeof macroOrModule === 'string'
      ? macroOrModule
      : (macroOrModule?.userData?.macro || macroOrModule?.macro);
    return getInitialModuleBounds(macro);
  }

  getModuleDimensions(index) {
    const targetModule = this.modulesGroup.children.find(child => child.userData.index === index);
    if (!targetModule) return null;
    if (targetModule.userData && targetModule.userData.macro) {
      const initSize = this.getModuleInitialSize(targetModule);
      if (initSize) return initSize;
    }
    const box = this.getModuleLocalBounds(targetModule);
    return box ? box.getSize(new THREE.Vector3()) : null;
  }

  /**
   * X4 plan rotation (yaw, pitch, roll) of a module as currently placed in the scene.
   * @param {number} index
   * @param {{ decimals?: number }} [options] whole degrees by default; see computeX4RotationFromModuleGroup
   */
  getModuleCalculatedRotation(index, options) {
    const targetModule = this.modulesGroup.children.find(child => child.userData.index === index);
    if (!targetModule) return null;
    return computeX4RotationFromModuleGroup(targetModule, options);
  }

  setModulePosition(index, pos) {
    const targetModule = this.modulesGroup.children.find(child => child.userData.index === index);
    if (!targetModule) return null;

    const roundX = Math.round(pos.x);
    const roundY = Math.round(pos.y);
    const roundZ = Math.round(pos.z);

    targetModule.position.set(roundX, roundY, -roundZ);
    targetModule.updateMatrixWorld(true);

    if (this.currentPlan && this.currentPlan.modules) {
      const mod = this.currentPlan.modules.find(m => m.index === index);
      if (mod) {
        if (!mod.position) mod.position = { x: 0, y: 0, z: 0 };
        mod.position.x = roundX;
        mod.position.y = roundY;
        mod.position.z = roundZ;
      }
    }

    if (this.selectionHelper && this.selectedModuleIndex === index) {
      this.selectionHelper.update();
    }

    if (this.dimensionOverlayGroup && this.selectedModuleIndex === index) {
      targetModule.getWorldPosition(this.dimensionOverlayGroup.position);
      targetModule.getWorldQuaternion(this.dimensionOverlayGroup.quaternion);
      targetModule.getWorldScale(this.dimensionOverlayGroup.scale);
    }

    this.updatePlotBoxViolations();
    return { x: roundX, y: roundY, z: roundZ };
  }

  setModuleRotation(index, rot) {
    const targetModule = this.modulesGroup.children.find(child => child.userData.index === index);
    if (!targetModule) return null;

    let yaw = typeof rot.yaw === 'number' && !isNaN(rot.yaw) ? rot.yaw : 0;
    let pitch = typeof rot.pitch === 'number' && !isNaN(rot.pitch) ? rot.pitch : 0;
    let roll = typeof rot.roll === 'number' && !isNaN(rot.roll) ? rot.roll : 0;

    let yawDeg = Math.round(yaw) % 360;
    if (yawDeg > 180) yawDeg -= 360;
    if (yawDeg <= -180) yawDeg += 360;

    let pitchDeg = Math.round(pitch) % 360;
    if (pitchDeg > 180) pitchDeg -= 360;
    if (pitchDeg <= -180) pitchDeg += 360;

    let rollDeg = Math.round(roll) % 360;
    if (rollDeg > 180) rollDeg -= 360;
    if (rollDeg <= -180) rollDeg += 360;

    targetModule.rotation.copy(computeModuleGroupRotation(yawDeg, pitchDeg, rollDeg));
    targetModule.updateMatrixWorld(true);

    if (this.currentPlan && this.currentPlan.modules) {
      const mod = this.currentPlan.modules.find(m => m.index === index);
      if (mod) {
        if (!mod.rotation) mod.rotation = { yaw: 0, pitch: 0, roll: 0 };
        mod.rotation.yaw = yawDeg;
        mod.rotation.pitch = pitchDeg;
        mod.rotation.roll = rollDeg;
      }
    }

    if (this.selectionHelper) {
      this.selectionHelper.update();
    }

    if (this.dimensionOverlayGroup) {
      targetModule.getWorldPosition(this.dimensionOverlayGroup.position);
      targetModule.getWorldQuaternion(this.dimensionOverlayGroup.quaternion);
      targetModule.getWorldScale(this.dimensionOverlayGroup.scale);
    }

    this.updatePlotBoxViolations();
    return { yaw: yawDeg, pitch: pitchDeg, roll: rollDeg };
  }

  createDimensionLabelSprite(text, colorStr, scale) {
    const canvas = document.createElement('canvas');
    canvas.width = 512;
    canvas.height = 128;
    const ctx = canvas.getContext('2d');
    
    // Background with soft rounded cyber badge
    const x = 8, y = 8, w = 496, h = 112, r = 16;
    ctx.fillStyle = 'rgba(6, 12, 28, 0.94)';
    ctx.strokeStyle = colorStr;
    ctx.lineWidth = 6;
    
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h - r);
    ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    ctx.lineTo(x + r, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - r);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // Subtle inner accent border
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.15)';
    ctx.lineWidth = 2;
    ctx.stroke();

    // Metric text
    ctx.font = 'Bold 42px monospace';
    ctx.fillStyle = colorStr;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, 256, 64);

    const texture = new THREE.CanvasTexture(canvas);
    const spriteMat = new THREE.SpriteMaterial({
      map: texture,
      transparent: true,
      depthTest: false,
      depthWrite: false
    });
    const sprite = new THREE.Sprite(spriteMat);
    sprite.scale.set(scale.x, scale.y, 1);
    sprite.renderOrder = 999;
    return sprite;
  }

  buildDimensionOverlay(targetModule) {
    this.clearDimensionOverlay();
    if (!this.showSnapPoints && this.modulesGroup) {
      this.modulesGroup.traverse(child => {
        if (child.name === 'module_snaps_group') {
          child.visible = false;
        }
      });
    }
    if (!targetModule) return;

    const bounds = this.getModuleLocalBounds(targetModule);
    if (!bounds) return;

    const min = bounds.min;
    const max = bounds.max;
    const size = bounds.getSize(new THREE.Vector3());
    const center = bounds.getCenter(new THREE.Vector3());

    if (size.x <= 0.01 || size.y <= 0.01 || size.z <= 0.01) return;

    const overlayGroup = new THREE.Group();
    overlayGroup.name = 'dimension_overlay_group';

    // 1. Oriented Wireframe Cage
    const boxGeo = new THREE.BoxGeometry(size.x, size.y, size.z);
    const edgesGeo = new THREE.EdgesGeometry(boxGeo);
    boxGeo.dispose(); // Immediately free the temporary BoxGeometry
    const boxMat = new THREE.LineBasicMaterial({
      color: 0x00F5FF,
      transparent: true,
      opacity: 0.5,
      depthTest: false,
      linewidth: 1
    });
    const boxWireframe = new THREE.LineSegments(edgesGeo, boxMat);
    boxWireframe.position.copy(center);
    boxWireframe.renderOrder = 9;
    overlayGroup.add(boxWireframe);

    // 2. Corner Bracket Highlights
    const cornerPts = [];
    const cornerSize = Math.max(Math.min(size.x, size.y, size.z) * 0.12, 10);
    const corners = [
      [min.x, min.y, min.z], [min.x, min.y, max.z],
      [min.x, max.y, min.z], [min.x, max.y, max.z],
      [max.x, min.y, min.z], [max.x, min.y, max.z],
      [max.x, max.y, min.z], [max.x, max.y, max.z]
    ];
    for (const [cx, cy, cz] of corners) {
      const dx = (cx === min.x ? 1 : -1) * cornerSize;
      const dy = (cy === min.y ? 1 : -1) * cornerSize;
      const dz = (cz === min.z ? 1 : -1) * cornerSize;
      cornerPts.push(new THREE.Vector3(cx, cy, cz), new THREE.Vector3(cx + dx, cy, cz));
      cornerPts.push(new THREE.Vector3(cx, cy, cz), new THREE.Vector3(cx, cy + dy, cz));
      cornerPts.push(new THREE.Vector3(cx, cy, cz), new THREE.Vector3(cx, cy, cz + dz));
    }
    const cornerGeo = new THREE.BufferGeometry().setFromPoints(cornerPts);
    const cornerMat = new THREE.LineBasicMaterial({
      color: 0xFFFF00,
      transparent: true,
      opacity: 0.9,
      depthTest: false,
      linewidth: 2
    });
    const cornerSegments = new THREE.LineSegments(cornerGeo, cornerMat);
    cornerSegments.renderOrder = 10;
    overlayGroup.add(cornerSegments);

    // Offsets for dimension measurement lines
    const minDim = Math.min(size.x, size.y, size.z);
    const offset = Math.max(minDim * 0.1, 15);
    const tick = Math.max(offset * 0.45, 8);
    const maxDim = Math.max(size.x, size.y, size.z);
    const baseSpriteScale = Math.max(maxDim * 0.16, 25);
    const spriteScale = { x: baseSpriteScale * 2.2, y: baseSpriteScale * 0.55 };

    // 3. Width Dimension Line (X - Cyan #00F5FF)
    const xLineY = min.y - offset;
    const xLineZ = max.z + offset;
    const xPts = [
      new THREE.Vector3(min.x, xLineY, xLineZ),
      new THREE.Vector3(max.x, xLineY, xLineZ),
      new THREE.Vector3(min.x, xLineY - tick, xLineZ),
      new THREE.Vector3(min.x, xLineY + tick, xLineZ),
      new THREE.Vector3(max.x, xLineY - tick, xLineZ),
      new THREE.Vector3(max.x, xLineY + tick, xLineZ),
      new THREE.Vector3(min.x, min.y, max.z),
      new THREE.Vector3(min.x, xLineY, xLineZ),
      new THREE.Vector3(max.x, min.y, max.z),
      new THREE.Vector3(max.x, xLineY, xLineZ)
    ];
    const xGeo = new THREE.BufferGeometry().setFromPoints(xPts);
    const xMat = new THREE.LineBasicMaterial({ color: 0x00F5FF, transparent: true, opacity: 0.85, depthTest: false, linewidth: 2 });
    const xLines = new THREE.LineSegments(xGeo, xMat);
    xLines.renderOrder = 10;
    overlayGroup.add(xLines);

    const xSprite = this.createDimensionLabelSprite(`↔ W: ${Math.round(size.x)}m`, '#00F5FF', spriteScale);
    xSprite.position.set(center.x, xLineY - spriteScale.y * 0.8, xLineZ);
    overlayGroup.add(xSprite);

    // 4. Height Dimension Line (Y - Emerald #00FF88)
    const yLineX = max.x + offset;
    const yLineZ = max.z + offset;
    const yPts = [
      new THREE.Vector3(yLineX, min.y, yLineZ),
      new THREE.Vector3(yLineX, max.y, yLineZ),
      new THREE.Vector3(yLineX - tick, min.y, yLineZ),
      new THREE.Vector3(yLineX + tick, min.y, yLineZ),
      new THREE.Vector3(yLineX - tick, max.y, yLineZ),
      new THREE.Vector3(yLineX + tick, max.y, yLineZ),
      new THREE.Vector3(max.x, min.y, max.z),
      new THREE.Vector3(yLineX, min.y, yLineZ),
      new THREE.Vector3(max.x, max.y, max.z),
      new THREE.Vector3(yLineX, max.y, yLineZ)
    ];
    const yGeo = new THREE.BufferGeometry().setFromPoints(yPts);
    const yMat = new THREE.LineBasicMaterial({ color: 0x00FF88, transparent: true, opacity: 0.85, depthTest: false, linewidth: 2 });
    const yLines = new THREE.LineSegments(yGeo, yMat);
    yLines.renderOrder = 10;
    overlayGroup.add(yLines);

    const ySprite = this.createDimensionLabelSprite(`↕ H: ${Math.round(size.y)}m`, '#00FF88', spriteScale);
    ySprite.position.set(yLineX + spriteScale.x * 0.55, center.y, yLineZ);
    overlayGroup.add(ySprite);

    // 5. Depth Dimension Line (Z - Amber #FF9F1C)
    const zLineX = max.x + offset;
    const zLineY = min.y - offset;
    const zPts = [
      new THREE.Vector3(zLineX, zLineY, min.z),
      new THREE.Vector3(zLineX, zLineY, max.z),
      new THREE.Vector3(zLineX, zLineY - tick, min.z),
      new THREE.Vector3(zLineX, zLineY + tick, min.z),
      new THREE.Vector3(zLineX, zLineY - tick, max.z),
      new THREE.Vector3(zLineX, zLineY + tick, max.z),
      new THREE.Vector3(max.x, min.y, min.z),
      new THREE.Vector3(zLineX, zLineY, min.z),
      new THREE.Vector3(max.x, min.y, max.z),
      new THREE.Vector3(zLineX, zLineY, max.z)
    ];
    const zGeo = new THREE.BufferGeometry().setFromPoints(zPts);
    const zMat = new THREE.LineBasicMaterial({ color: 0xFF9F1C, transparent: true, opacity: 0.85, depthTest: false, linewidth: 2 });
    const zLines = new THREE.LineSegments(zGeo, zMat);
    zLines.renderOrder = 10;
    overlayGroup.add(zLines);

    const zSprite = this.createDimensionLabelSprite(`⤢ D: ${Math.round(size.z)}m`, '#FF9F1C', spriteScale);
    zSprite.position.set(zLineX + spriteScale.x * 0.55, zLineY, center.z);
    overlayGroup.add(zSprite);

    // Align overlay with targetModule world transform
    targetModule.updateMatrixWorld(true);
    targetModule.getWorldPosition(overlayGroup.position);
    targetModule.getWorldQuaternion(overlayGroup.quaternion);
    targetModule.getWorldScale(overlayGroup.scale);

    overlayGroup.visible = this.showDimensions;
    this.scene.add(overlayGroup);
    this.dimensionOverlayGroup = overlayGroup;
  }

  clearDimensionOverlay() {
    if (this.dimensionOverlayGroup) {
      this.scene.remove(this.dimensionOverlayGroup);
      this.dimensionOverlayGroup.traverse(child => {
        if (child.geometry) {
          child.geometry.dispose();
        }
        if (child.material) {
          if (Array.isArray(child.material)) {
            child.material.forEach(m => {
              if (m.map) m.map.dispose();
              m.dispose();
            });
          } else {
            if (child.material.map) child.material.map.dispose();
            child.material.dispose();
          }
        }
      });
      this.dimensionOverlayGroup = null;
    }
  }

  selectModuleByIndex(index, resizeGridAndBounds = false, attachGizmo = null) {
    const priorGizmoTarget = this.gizmoTargetModuleIndex;
    // The gizmo on a module of a snap group takes the whole group, moved as one object
    const wantsGizmo = attachGizmo === true || (attachGizmo === null && priorGizmoTarget === index);
    if (wantsGizmo) {
      const group = this.getSnapGroupModules(index);
      if (group.length > 1) {
        this.selectSnapGroup(group);
        this.gizmoTargetModuleIndex = priorGizmoTarget;
        return;
      }
    }
    this.deselect(false, false);
    this.clearFilterHighlights();

    const targetModule = this.modulesGroup.children.find(child => child.userData.index === index);
    if (!targetModule) return;

    this.selectedModuleIndex = index;

    // Create a bounding box selection helper
    const selectionBox = new THREE.BoxHelper(targetModule, 0xFFFF00);
    selectionBox.name = 'selection_helper';
    
    // Enhance selection helper visual thickness/style
    selectionBox.material = new THREE.LineBasicMaterial({
      color: 0xFFFF00,
      transparent: true,
      opacity: 0.95,
      depthTest: false,
      linewidth: 2
    });

    this.scene.add(selectionBox);
    this.selectionHelper = selectionBox;

    // Pulse selection helper visual indicator
    this.selectionHelperPulseDirection = 1;

    // Build 3D dimension overlay with OBB brackets and callout badges
    if (this.showDimensions) {
      this.buildDimensionOverlay(targetModule);
    }

    this.addSnapPointsToModule(targetModule);

    // Module selection does not present a gizmo; attach only if explicitly requested or right-clicked
    const shouldAttachGizmo = attachGizmo === true || (attachGizmo === null && priorGizmoTarget === index);
    if (shouldAttachGizmo) {
      this.attachGizmoToModule(targetModule);
    } else {
      this.detachGizmo();
    }

    const mod = this.currentPlan?.modules?.find(m => m.index === index);
    if (mod && mod.position) {
      this.dragStartPosition = { x: mod.position.x, y: mod.position.y, z: mod.position.z };
    } else {
      this.dragStartPosition = {
        x: Math.round(targetModule.position.x),
        y: Math.round(targetModule.position.y),
        z: Math.round(-targetModule.position.z)
      };
    }
    if (mod && mod.rotation) {
      this.dragStartRotation = { yaw: mod.rotation.yaw, pitch: mod.rotation.pitch, roll: mod.rotation.roll };
    } else {
      this.dragStartRotation = this.getModuleCalculatedRotation(index);
    }

    if (resizeGridAndBounds) {
      // Update plot grid matching the component size, and move grid Y directly under the component
      const compBox = this.getModuleWorldBoundingBox(targetModule) || new THREE.Box3().setFromObject(targetModule);
      const compSize = compBox.getSize(new THREE.Vector3());
      const compCenter = compBox.getCenter(new THREE.Vector3());

      const pad = 1.3;
      const sizeX = Math.max(compSize.x * pad, 80);
      const sizeZ = Math.max(compSize.z * pad, 80);
      const sizeY = Math.max(compSize.y * pad, 80);
      const gridY = compBox.min.y; // Move Z axis (Y ground plane) directly under the component

      this.rebuildGridAndBounds(sizeX, sizeZ, sizeY, compCenter.x, compCenter.y, compCenter.z, gridY);
      this.isGridAtComponentScale = true;
    } else if (this.isGridAtComponentScale) {
      // Keep boundaries at full station scale only if previously resized to component
      this.restoreFullPlanGrid();
      this.isGridAtComponentScale = false;
    }
  }

  handleModuleDragging() {
    if (!this.transformControls || !this.transformControls.object) return;
    const targetModule = this.transformControls.object;
    if (this.transformControls.axis) {
      this.lastDragAxis = this.transformControls.axis;
    }

    if (targetModule === this.multiSelectPivot) {
      const currentPivotPos = this.multiSelectPivot.position;
      const startPivotPos = this.pivotDragStart || this.multiSelectPivot.userData?.dragStartPos;
      if (!startPivotPos) return;

      const delta = new THREE.Vector3().subVectors(currentPivotPos, startPivotPos);

      if (this.isLeftShiftActive(this.lastPointerDownEvent)) {
        const axis = this.transformControls.axis;
        const dir = this.getDragDirectionFromDelta(axis, delta) || this.getGizmoSelectedDirection(this.lastPointerDownEvent);
        if (dir) {
          this.moveModulesFlushToPlotBBAxis(dir, false);
          if (this.multiSelectionHelpers) {
            this.multiSelectionHelpers.forEach(h => h.update());
          }
          this.updatePlotBoxViolations();
        if (typeof this.renderScene === 'function') {
          this.renderScene();
        }
          return;
        }
      }

      this.selectedModules.forEach(mod => {
        const startPos = mod.userData.multiDragStartPos;
        if (startPos) {
          mod.position.copy(startPos).add(delta);
          mod.updateMatrixWorld(true);

          if (this.onModuleMoved) {
            const planPos = {
              x: Math.round(mod.position.x),
              y: Math.round(mod.position.y),
              z: Math.round(-mod.position.z)
            };
            this.onModuleMoved(mod.userData.index, planPos, false);
          }
        }
      });

      if (this.multiSelectionHelpers) {
        this.multiSelectionHelpers.forEach(h => h.update());
      }
      this.updatePlotBoxViolations();
      return;
    }

    if (this.isLeftShiftActive(this.lastPointerDownEvent)) {
      const startPos = targetModule.userData.multiDragStartPos || (this.dragStartPosition ? new THREE.Vector3(this.dragStartPosition.x, this.dragStartPosition.y, -this.dragStartPosition.z) : targetModule.position.clone());
      const delta = new THREE.Vector3().subVectors(targetModule.position, startPos);
      const axis = this.transformControls.axis;
      const dir = this.getDragDirectionFromDelta(axis, delta) || this.getGizmoSelectedDirection(this.lastPointerDownEvent);
      if (dir) {
        this.moveModulesFlushToPlotBBAxis(dir, false);
        this.updatePlotBoxViolations();
        if (typeof this.renderScene === 'function') {
          this.renderScene();
        }
        return;
      }
    }

    if (this.selectionHelper) {
      this.selectionHelper.update();
    }
    if (this.dimensionOverlayGroup) {
      targetModule.updateMatrixWorld(true);
      targetModule.getWorldPosition(this.dimensionOverlayGroup.position);
      targetModule.getWorldQuaternion(this.dimensionOverlayGroup.quaternion);
      targetModule.getWorldScale(this.dimensionOverlayGroup.scale);
    }

    const planPos = {
      x: Math.round(targetModule.position.x),
      y: Math.round(targetModule.position.y),
      z: Math.round(-targetModule.position.z)
    };

    if (this.onModuleMoved) {
      this.onModuleMoved(targetModule.userData.index, planPos, false);
    }
    this.updatePlotBoxViolations();

    // Check if moving module BB currently overlaps another module BB and give visual indication
    const isOverlapping = this.checkModuleBBOverlap(targetModule);
    if (this.selectionHelper) {
      this.selectionHelper.userData = this.selectionHelper.userData || {};
      this.selectionHelper.userData.isOverlapping = isOverlapping;
      if (this.selectionHelper.material) {
        this.selectionHelper.material.color.setHex(isOverlapping || this.selectionHelper.userData.isOutsidePlot ? 0xFF1133 : 0xFFFF00);
      }
      this.selectionHelper.update();
    }
  }

  /**
   * Check if targetModule bounding box intersects any stationary module bounding box in the scene.
   * @param {THREE.Object3D} targetModule
   * @returns {boolean}
   */
  checkModuleBBOverlap(targetModule) {
    if (!targetModule || !this.modulesGroup) return false;
    const boxTarget = this.getModuleWorldBoundingBox(targetModule);
    if (!boxTarget || boxTarget.isEmpty()) return false;

    for (const other of this.modulesGroup.children) {
      if (!other || other === targetModule || other.visible === false || other.userData?.index === undefined) continue;
      if (this.selectedModules && this.selectedModules.includes(other)) continue;

      const boxOther = this.getModuleWorldBoundingBox(other);
      if (boxOther && !boxOther.isEmpty()) {
        const eps = 0.5;
        const overlaps = (boxTarget.max.x - boxOther.min.x > eps && boxOther.max.x - boxTarget.min.x > eps) &&
                         (boxTarget.max.y - boxOther.min.y > eps && boxOther.max.y - boxTarget.min.y > eps) &&
                         (boxTarget.max.z - boxOther.min.z > eps && boxOther.max.z - boxTarget.min.z > eps);
        if (overlaps) return true;
      }
    }
    return false;
  }

  /**
   * Moves modules (together, as one block) the least distance along each axis that brings their
   * combined BB, as rendered, inside the plot BB; a block larger than the plot along an axis is
   * centred on it. Used when a gizmo is released.
   * @param {Array<object>} mods
   * @returns {boolean} whether they moved
   */
  pullModulesInsidePlot(mods) {
    const pCfg = this.currentPlotConfig || getCurrentPlotConfig();
    if (!pCfg || pCfg.enabled === false || !Array.isArray(mods) || mods.length === 0) return false;
    const pb = getPlotBoundingBox(pCfg);
    const box = new THREE.Box3();
    for (const m of mods) {
      m.updateMatrixWorld(true);
      const b = this.getModuleWorldBoundingBox(m);
      if (b && !b.isEmpty()) box.union(b);
    }
    if (box.isEmpty()) return false;
    const into = (lo, hi, min, max) => {
      if (hi - lo > max - min) return (min + max) / 2 - (lo + hi) / 2;
      if (hi > max) return max - hi;
      if (lo < min) return min - lo;
      return 0;
    };
    const d = new THREE.Vector3(
      into(box.min.x, box.max.x, pb.minX, pb.maxX),
      into(box.min.y, box.max.y, pb.minY, pb.maxY),
      into(box.min.z, box.max.z, pb.minZ, pb.maxZ));
    if (d.lengthSq() < 1e-6) return false;
    for (const m of mods) { m.position.add(d); m.updateMatrixWorld(true); }
    return true;
  }

  /**
   * After a gizmo release: every module ends inside the plot BB and nothing is left in a pier's
   * exclusion zones. The released piers stay where they were put (anything in their zones moves
   * out); a released module that landed in a zone moves out like any other (clearPierProngCorridors),
   * and a released snap group in a zone, or one in a released pier's zones, moves out as one block
   * (clearSnapGroupsFromPierZones); a pier gives way to any other group. Before that, a released snap
   * group on other modules pushes single modules and smaller groups off it, or moves off a group as
   * big or bigger (resolveSnapGroupOverlaps).
   * Then the plot is checked again: whatever reaches outside it (the released modules as one block,
   * others one by one) moves to the closest place inside, off any module it overlaps, and the zones
   * are cleared again, until nothing is outside (a few rounds at most). Moves made are synced to the
   * plan, reported (onModuleMoved) and recorded as one undo step.
   * @param {Array<object>} released the modules the gizmo moved or turned
   * @returns {number} how many modules moved
   */
  clearPierZonesAfterRelease(released) {
    const mods = this.modulesGroup?.children;
    const pCfg = this.currentPlotConfig || getCurrentPlotConfig();
    if (!mods || mods.length === 0 || !pCfg || pCfg.enabled === false) return 0;
    const pb = getPlotBoundingBox(pCfg);
    const visible = mods.filter(m => m.visible !== false);
    const releasedSet = new Set(released || []);
    const before = new Map(mods.map(m => [m, m.position.clone()]));
    // Released piers and snap-joined (stationary) modules stay where they are
    const keep = new Set((released || []).filter(m => isPierModule(m)));
    // (a snap group moved with the gizmo stays as one: none of its modules is pushed on its own)
    for (const m of visible) if (m.userData?.snapStationary) keep.add(m);
    const hasPiers = visible.some(m => isPierModule(m));
    // A released snap group on other modules: single modules and smaller groups move off it, else
    // it moves off them (a group of as many modules or more, a pier, a Perimeter-stacked dock)
    const releasedGroups = new Set((released || []).map(m => m.userData?.snapGroup).filter(g => g !== undefined));
    for (const g of releasedGroups) {
      const members = visible.filter(m => m.userData?.snapGroup === g);
      resolveSnapGroupOverlaps(members, mods, pb, this, { isFixed: (m) => !!m.userData?.perimeterStacked });
    }
    // Piers the Perimeter stacking placed stay where they are too, unless one now has a box in
    // another pier's zones or its zones over another pier's box (e.g. a released pier's zones over
    // it): no pier's box may be in a zone, so that one gives way and is no longer kept as stacked
    if (hasPiers) {
      const piers = visible.filter(m => isPierModule(m));
      const box = new Map(piers.map(p => [p, this.getModuleWorldBoundingBox(p)]));
      const zones = new Map(piers.map(p => [p, getPierProngCorridors(p, pb, this)]));
      const hit = (a, b) => Math.min(a.max.x, b.max.x) - Math.max(a.min.x, b.min.x) > 0.5 &&
        Math.min(a.max.y, b.max.y) - Math.max(a.min.y, b.min.y) > 0.5 &&
        Math.min(a.max.z, b.max.z) - Math.max(a.min.z, b.min.z) > 0.5;
      for (const s of piers) {
        if (!s.userData?.perimeterStacked || keep.has(s)) continue;
        const conflict = piers.some(o => o !== s && !piersIgnoreEachOther(s, o) &&
          (zones.get(o).some(z => hit(box.get(s), z)) || zones.get(s).some(z => hit(box.get(o), z))));
        if (conflict) delete s.userData.perimeterStacked;
      }
    }
    // Piers' zones apart first (the released and stacked ones stay), then nothing left in any zone
    if (hasPiers) separatePierZones(mods, pb, this, { isFixed: (m) => keep.has(m) || !!m.userData?.perimeterStacked });
    for (let round = 0; round < 4; round++) {
      // A snap group released into a zone, or in a released pier's zones, moves out whole first:
      // clearPierProngCorridors keeps snapped modules fixed, and a pier with a fixed module in its
      // zones moves itself instead (as it still does for any other group)
      if (hasPiers) clearSnapGroupsFromPierZones(mods, pb, this, {
        shouldMove: (members, piers) => members.some(m => releasedSet.has(m)) || piers.some(p => keep.has(p))
      });
      if (hasPiers) clearPierProngCorridors(mods, pb, this, { isFixed: (m) => keep.has(m) || !!m.userData?.perimeterStacked });
      this.modulesGroup.updateMatrixWorld(true);
      const outside = visible.filter(m => this.isModuleOutsidePlot(m, pb));
      if (outside.length === 0) break;
      // Back inside: the released ones together, others one by one, each then off any overlap
      const block = outside.filter(m => releasedSet.has(m));
      if (block.length) this.pullModulesInsidePlot(block.length === releasedSet.size ? [...releasedSet] : block);
      // ...a snap group outside comes back whole
      const pulledGroups = new Set();
      for (const m of outside.filter(o => !releasedSet.has(o))) {
        const g = m.userData?.snapGroup;
        if (g === undefined) { this.pullModulesInsidePlot([m]); continue; }
        if (pulledGroups.has(g)) continue;
        pulledGroups.add(g);
        this.pullModulesInsidePlot(this.getSnapGroupModules(m.userData.index));
      }
      for (const m of outside) {
        if (m.userData?.snapGroup !== undefined) continue;
        moveMovingModuleOutsideOverlap(m, visible.filter(o => o !== m && o.userData?.index !== undefined), pCfg, {
          gap: 5,
          getSize: (o) => this.getModuleInitialSize(o),
          getModuleWorldBox: (o) => this.getModuleWorldBoundingBox(o),
          applyToObject: true
        });
      }
    }
    const moves = [];
    for (const m of mods) {
      const b = before.get(m);
      if (!b || b.distanceToSquared(m.position) < 1e-6) continue;
      const to = { x: Math.round(m.position.x), y: Math.round(m.position.y), z: Math.round(-m.position.z) };
      m.position.set(to.x, to.y, -to.z);
      m.updateMatrixWorld(true);
      const planMod = this.currentPlan?.modules?.find(pm => pm.index === m.userData?.index);
      if (planMod) planMod.position = { ...to };
      if (this.onModuleMoved) this.onModuleMoved(m.userData?.index, to, true);
      const from = { x: Math.round(b.x), y: Math.round(b.y), z: Math.round(-b.z) };
      moves.push({ moduleIndex: m.userData?.index, macro: m.userData?.macro, from, to });
    }
    if (moves.length && this.onMoveCommitted) {
      this.onMoveCommitted(moves.length === 1
        ? { type: 'move', ...moves[0], delta: { dx: moves[0].to.x - moves[0].from.x, dy: moves[0].to.y - moves[0].from.y, dz: moves[0].to.z - moves[0].from.z }, timestamp: Date.now() }
        : { type: 'group_move', moves, timestamp: Date.now() });
    }
    if (moves.length) {
      if (this.selectionHelper) this.selectionHelper.update();
      (this.multiSelectionHelpers || []).forEach(h => h.update());
    }
    return moves.length;
  }

  handleModuleDragEnd() {
    if (this.isCommittingMove) return;
    if (!this.transformControls || !this.transformControls.object) {
      this._isGizmoDragging = false;
      this.hasGizmoMoved = false;
      this.lastDragAxis = this.transformControls?.axis || null;
      this.gizmoActiveType = null;
      return;
    }

    if (this.transformControls.object === this.multiSelectPivot) {
      try {
        const currentPivotPos = this.multiSelectPivot.position;
        const startPivotPos = this.pivotDragStart || this.multiSelectPivot.userData?.dragStartPos;
        const delta = new THREE.Vector3().subVectors(currentPivotPos, startPivotPos);

        const plotConfig = this.currentPlotConfig || getCurrentPlotConfig() || DEFAULT_PLOT_CONFIG;
        const stationaryModules = (this.modulesGroup?.children || []).filter(
          m => !this.selectedModules.includes(m) && m.visible !== false && m.userData?.index !== undefined
        );

        // Released outside the plot: the selection moves to the closest place inside, along each axis
        this.pullModulesInsidePlot(this.selectedModules);

        const moves = [];
        this.selectedModules.forEach(mod => {
          const modIndex = mod.userData.index;

          const fromPosThree = mod.userData.multiDragStartPos ? {
            x: mod.userData.multiDragStartPos.x,
            y: mod.userData.multiDragStartPos.y,
            z: mod.userData.multiDragStartPos.z
          } : null;

          // Insure moved module doesn't overlap another module BB on gizmo release (a snap group
          // moves as one object: its modules are not pushed apart)
          if (mod.userData?.snapGroup === undefined) moveMovingModuleOutsideOverlap(mod, stationaryModules, plotConfig, {
            gap: 5,
            fromPos: fromPosThree,
            dragAxis: this.transformControls?.axis || this.lastDragAxis || '',
            getSize: (m) => this.getModuleInitialSize(m),
            getModuleWorldBox: (m) => this.getModuleWorldBoundingBox(m),
            applyToObject: true
          });

          const planPos = {
            x: Math.round(mod.position.x),
            y: Math.round(mod.position.y),
            z: Math.round(-mod.position.z)
          };
          mod.position.set(planPos.x, planPos.y, -planPos.z);
          mod.updateMatrixWorld(true);

          const planMod = this.currentPlan?.modules?.find(m => m.index === modIndex);
          if (planMod) {
            planMod.position = { ...planPos };
          }

          if (this.onModuleMoved) {
            this.onModuleMoved(modIndex, planPos, true);
          }

          const fromPos = mod.userData.multiDragStartPos ? {
            x: Math.round(mod.userData.multiDragStartPos.x),
            y: Math.round(mod.userData.multiDragStartPos.y),
            z: Math.round(-mod.userData.multiDragStartPos.z)
          } : null;

          if (fromPos && (fromPos.x !== planPos.x || fromPos.y !== planPos.y || fromPos.z !== planPos.z)) {
            moves.push({
              moduleIndex: modIndex,
              macro: mod.userData.macro,
              from: fromPos,
              to: { ...planPos }
            });
          }

          mod.userData.multiDragStartPos = mod.position.clone();
        });

        // Commit multi-module move to undo history
        if (moves.length > 0 && this.onMoveCommitted) {
          if (moves.length === 1) {
            this.onMoveCommitted({
              type: 'move',
              ...moves[0],
              delta: {
                dx: moves[0].to.x - moves[0].from.x,
                dy: moves[0].to.y - moves[0].from.y,
                dz: moves[0].to.z - moves[0].from.z
              },
              timestamp: Date.now()
            });
          } else {
            this.onMoveCommitted({
              type: 'group_move',
              moves: moves,
              timestamp: Date.now()
            });
          }
        }
        this.restoreFullPlanGrid();
        // Nothing left in a pier's exclusion zones (the released piers stay put)
        this.clearPierZonesAfterRelease(this.selectedModules);
        this.selectedModules.forEach(m => { m.userData.multiDragStartPos = m.position.clone(); });

        this.pivotDragStart = this.multiSelectPivot.position.clone();
        if (this.multiSelectPivot.userData) {
          this.multiSelectPivot.userData.dragStartPos = this.multiSelectPivot.position.clone();
        }
        if (this.multiSelectionHelpers) {
          this.multiSelectionHelpers.forEach(h => h.update());
        }
        this.updatePlotBoxViolations();
        if (typeof this.renderScene === 'function') {
          this.renderScene();
        }
      } catch (err) {
        console.error('Error in handleModuleDragEnd for multiSelectPivot:', err);
      } finally {
        this._isGizmoDragging = false;
        this.hasGizmoMoved = false;
      this.lastDragAxis = this.transformControls?.axis || null;
        this.gizmoActiveType = null;
        this.shiftSnapApplied = false;
        this.dragStartCollectiveBox = null;
      }
      return;
    }

    try {
      const targetModule = this.transformControls.object;
      const modIndex = targetModule.userData.index;
      const mod = this.currentPlan?.modules?.find(m => m.index === modIndex);

      const plotConfig = this.currentPlotConfig || getCurrentPlotConfig() || DEFAULT_PLOT_CONFIG;
      const stationaryModules = (this.modulesGroup?.children || []).filter(
        m => m !== targetModule && m.visible !== false && m.userData?.index !== undefined
      );

      const fromPosThree = this.dragStartPosition ? {
        x: this.dragStartPosition.x,
        y: this.dragStartPosition.y,
        z: -this.dragStartPosition.z
      } : (targetModule.userData?.multiDragStartPos ? {
        x: targetModule.userData.multiDragStartPos.x,
        y: targetModule.userData.multiDragStartPos.y,
        z: targetModule.userData.multiDragStartPos.z
      } : (mod && mod.position ? {
        x: mod.position.x,
        y: mod.position.y,
        z: -mod.position.z
      } : null));

      // Released outside the plot: the module moves to the closest place inside, along each axis
      this.pullModulesInsidePlot([targetModule]);

      // Insure the moved module doesn't overlap another module BB.
      // If it does and doesn't move out of the overlap, upon release of the gizmo,
      // move the moving module outside of the overlap.
      moveMovingModuleOutsideOverlap(targetModule, stationaryModules, plotConfig, {
        gap: 5,
        fromPos: fromPosThree,
        dragAxis: this.transformControls?.axis || this.lastDragAxis || '',
        getSize: (m) => this.getModuleInitialSize(m),
        getModuleWorldBox: (m) => this.getModuleWorldBoundingBox(m),
        applyToObject: true
      });

      const planPos = {
        x: Math.round(targetModule.position.x),
        y: Math.round(targetModule.position.y),
        z: Math.round(-targetModule.position.z)
      };

      targetModule.position.set(planPos.x, planPos.y, -planPos.z);
      targetModule.updateMatrixWorld(true);

      if (this.selectionHelper) {
        this.selectionHelper.userData = this.selectionHelper.userData || {};
        this.selectionHelper.userData.isOverlapping = false;
        if (this.selectionHelper.material) {
          this.selectionHelper.material.color.setHex(0xFFFF00);
        }
        this.selectionHelper.update();
      }

      const fromPos = this.dragStartPosition ? { ...this.dragStartPosition } : (mod && mod.position ? { ...mod.position } : null);

      if (mod) {
        if (!mod.position) mod.position = { x: 0, y: 0, z: 0 };
        mod.position.x = planPos.x;
        mod.position.y = planPos.y;
        mod.position.z = planPos.z;
      }

      if (this.selectionHelper) {
        this.selectionHelper.update();
      }
      if (this.dimensionOverlayGroup) {
        targetModule.getWorldPosition(this.dimensionOverlayGroup.position);
        targetModule.getWorldQuaternion(this.dimensionOverlayGroup.quaternion);
        targetModule.getWorldScale(this.dimensionOverlayGroup.scale);
      }

      if (this.onModuleMoved) {
        this.onModuleMoved(modIndex, planPos, true);
      }

      // Check if move should be committed
      const wasDragging = this.isGizmoDragging() || this.hasGizmoMoved;
      const hasCoordDiff = fromPos && (fromPos.x !== planPos.x || fromPos.y !== planPos.y || fromPos.z !== planPos.z);

      if (wasDragging && (hasCoordDiff || this.hasGizmoMoved)) {
        if (targetModule.userData?.selectedViaMiddleMouse) {
          targetModule.userData.selectedViaMiddleMouse = false;
        }
        const actualFrom = fromPos || { ...planPos };
        if (actualFrom.x !== planPos.x || actualFrom.y !== planPos.y || actualFrom.z !== planPos.z) {
          this.isCommittingMove = true;
          if (this.onMoveCommitted) {
            this.onMoveCommitted({
              type: 'move',
              moduleIndex: modIndex,
              macro: targetModule.userData.macro,
              from: actualFrom,
              to: { ...planPos },
              delta: {
                dx: planPos.x - actualFrom.x,
                dy: planPos.y - actualFrom.y,
                dz: planPos.z - actualFrom.z
              },
              timestamp: Date.now()
            });
          }
          this.restoreFullPlanGrid();
          setTimeout(() => { this.isCommittingMove = false; }, 80);
        }
      }

      // Nothing left in a pier's exclusion zones (a released pier stays put; a module dropped in a zone
      // moves out)
      this.clearPierZonesAfterRelease([targetModule]);
      this.updatePlotBoxViolations();
      this.dragStartPosition = {
        x: Math.round(targetModule.position.x),
        y: Math.round(targetModule.position.y),
        z: Math.round(-targetModule.position.z)
      };
    } catch (err) {
      console.error('Error in handleModuleDragEnd:', err);
    } finally {
      this._isGizmoDragging = false;
      this.hasGizmoMoved = false;
      this.lastDragAxis = this.transformControls?.axis || null;
      this.gizmoActiveType = null;
      this.shiftSnapApplied = false;
      this.dragStartCollectiveBox = null;
    }
  }

  handleModuleRotating() {
    if (!this.transformControlsRotate || !this.transformControlsRotate.object) return;
    const targetModule = this.transformControlsRotate.object;

    if (this.selectionHelper) {
      this.selectionHelper.update();
    }
    if (this.dimensionOverlayGroup) {
      targetModule.updateMatrixWorld(true);
      targetModule.getWorldPosition(this.dimensionOverlayGroup.position);
      targetModule.getWorldQuaternion(this.dimensionOverlayGroup.quaternion);
      targetModule.getWorldScale(this.dimensionOverlayGroup.scale);
    }

    const calcRot = this.getModuleCalculatedRotation(targetModule.userData.index);

    if (this.onModuleRotated) {
      this.onModuleRotated(targetModule.userData.index, calcRot, false);
    }
    this.updatePlotBoxViolations();
  }

  handleModuleRotateEnd() {
    if (this.isCommittingMove) return;
    if (!this.transformControlsRotate || !this.transformControlsRotate.object) {
      this._isGizmoDragging = false;
      this.hasGizmoMoved = false;
      this.lastDragAxis = this.transformControls?.axis || null;
      this.gizmoActiveType = null;
      return;
    }

    try {
      const targetModule = this.transformControlsRotate.object;
      const modIndex = targetModule.userData.index;
      const mod = this.currentPlan?.modules?.find(m => m.index === modIndex);

      targetModule.updateMatrixWorld(true);

      // Turned so its BB reaches outside the plot: it moves to the closest place inside, along each axis
      const posBefore = targetModule.position.clone();
      if (this.pullModulesInsidePlot([targetModule])) {
        const planPos = {
          x: Math.round(targetModule.position.x),
          y: Math.round(targetModule.position.y),
          z: Math.round(-targetModule.position.z)
        };
        targetModule.position.set(planPos.x, planPos.y, -planPos.z);
        targetModule.updateMatrixWorld(true);
        if (mod) mod.position = { ...planPos };
        if (this.onModuleMoved) this.onModuleMoved(modIndex, planPos, true);
        if (this.onMoveCommitted) {
          const from = { x: Math.round(posBefore.x), y: Math.round(posBefore.y), z: Math.round(-posBefore.z) };
          this.onMoveCommitted({
            type: 'move', moduleIndex: modIndex, macro: targetModule.userData.macro, from, to: { ...planPos },
            delta: { dx: planPos.x - from.x, dy: planPos.y - from.y, dz: planPos.z - from.z },
            timestamp: Date.now()
          });
        }
      }

      const calcRot = this.getModuleCalculatedRotation(modIndex);
      const fromRot = this.dragStartRotation ? { ...this.dragStartRotation } : (mod && mod.rotation ? { ...mod.rotation } : null);

      if (mod && calcRot) {
        if (!mod.rotation) mod.rotation = { yaw: 0, pitch: 0, roll: 0 };
        mod.rotation.yaw = calcRot.yaw;
        mod.rotation.pitch = calcRot.pitch;
        mod.rotation.roll = calcRot.roll;
      }

      if (this.selectionHelper) {
        this.selectionHelper.update();
      }
      if (this.dimensionOverlayGroup) {
        targetModule.getWorldPosition(this.dimensionOverlayGroup.position);
        targetModule.getWorldQuaternion(this.dimensionOverlayGroup.quaternion);
        targetModule.getWorldScale(this.dimensionOverlayGroup.scale);
      }

      if (this.onModuleRotated) {
        this.onModuleRotated(modIndex, calcRot, true);
      }

      const wasDragging = this.isGizmoDragging() || this.hasGizmoMoved;
      const hasRotDiff = fromRot && calcRot && (fromRot.yaw !== calcRot.yaw || fromRot.pitch !== calcRot.pitch || fromRot.roll !== calcRot.roll);

      if (calcRot && wasDragging && hasRotDiff) {
        const actualFromRot = fromRot || { ...calcRot };
        if (actualFromRot.yaw !== calcRot.yaw || actualFromRot.pitch !== calcRot.pitch || actualFromRot.roll !== calcRot.roll) {
          this.isCommittingMove = true;
          if (this.onMoveCommitted) {
            this.onMoveCommitted({
              type: 'rotate',
              moduleIndex: modIndex,
              macro: targetModule.userData.macro,
              fromRot: actualFromRot,
              toRot: { ...calcRot },
              delta: {
                dYaw: calcRot.yaw - actualFromRot.yaw,
                dPitch: calcRot.pitch - actualFromRot.pitch,
                dRoll: calcRot.roll - actualFromRot.roll
              },
              timestamp: Date.now()
            });
          }
          setTimeout(() => { this.isCommittingMove = false; }, 80);
        }
      }

      // Nothing left in a pier's exclusion zones (a turned pier stays put)
      this.clearPierZonesAfterRelease([targetModule]);
      this.updatePlotBoxViolations();
      this.dragStartRotation = calcRot ? { ...calcRot } : null;
    } catch (err) {
      console.error('Error in handleModuleRotateEnd:', err);
    } finally {
      this._isGizmoDragging = false;
      this.hasGizmoMoved = false;
      this.lastDragAxis = this.transformControls?.axis || null;
      this.gizmoActiveType = null;
    }
  }

  setGizmoMode(mode) {
    this.gizmoMode = mode; // 'combined', 'translate', 'rotate'
    const targetModule = this.selectedModuleIndex !== null 
      ? this.modulesGroup.children.find(child => child.userData.index === this.selectedModuleIndex)
      : null;

    const isAttached = this.isGizmoAttached();

    if (this.transformControls) {
      if ((mode === 'combined' || mode === 'translate') && isAttached && targetModule) {
        this.transformControls.attach(targetModule);
        this.transformControls.visible = true;
        this.transformControls.enabled = true;
      } else {
        this.transformControls.detach();
        this.transformControls.visible = false;
        this.transformControls.enabled = false;
      }
    }
    if (this.transformControlsRotate) {
      if ((mode === 'combined' || mode === 'rotate') && isAttached && targetModule) {
        this.transformControlsRotate.attach(targetModule);
        this.transformControlsRotate.visible = true;
        this.transformControlsRotate.enabled = true;
      } else {
        this.transformControlsRotate.detach();
        this.transformControlsRotate.visible = false;
        this.transformControlsRotate.enabled = false;
      }
    }
  }

  attachGizmoToModule(targetModule) {
    if (!targetModule) return;
    if (this.gizmoWorldOffset) {
      this.gizmoWorldOffset.set(0, 0, 0);
    }
    this.gizmoTargetModuleIndex = targetModule.userData?.index ?? null;
    if (this.transformControls && (this.gizmoMode === 'combined' || this.gizmoMode === 'translate')) {
      this.transformControls.attach(targetModule);
      this.transformControls.visible = true;
      this.transformControls.enabled = true;
    }
    if (this.transformControlsRotate && (this.gizmoMode === 'combined' || this.gizmoMode === 'rotate')) {
      if (!targetModule.userData?.isMultiSelectPivot) {
        this.transformControlsRotate.attach(targetModule);
        this.transformControlsRotate.visible = true;
        this.transformControlsRotate.enabled = true;
      } else {
        this.transformControlsRotate.detach();
        this.transformControlsRotate.visible = false;
        this.transformControlsRotate.enabled = false;
      }
    }
    if (this.isGizmoAttached()) {
      const gizmoPos = new THREE.Vector3();
      targetModule.getWorldPosition(gizmoPos);
      const camDist = this.camera.position.distanceTo(gizmoPos);
      if (camDist < 2500) {
        this.ensureActiveGizmoVisible({ force: true });
      }
    }
  }

  attachGizmoToSelectedModule() {
    if (this.selectedModuleIndex === null) return;
    const targetModule = this.modulesGroup.children.find(child => child.userData.index === this.selectedModuleIndex);
    if (targetModule) {
      this.attachGizmoToModule(targetModule);
    }
  }

  clearMultiSelection() {
    if (this.multiSelectionHelpers && this.multiSelectionHelpers.length > 0) {
      this.multiSelectionHelpers.forEach(helper => {
        this.scene.remove(helper);
        helper.dispose();
      });
      this.multiSelectionHelpers = [];
    }
    this.selectedModules = [];
    this.selectedModuleIndices = [];
    if (this.multiSelectPivot) {
      if (this.transformControls && this.transformControls.object === this.multiSelectPivot) {
        this.detachGizmo();
      }
    }
  }

  detachGizmo() {
    if (this.gizmoWorldOffset) {
      this.gizmoWorldOffset.set(0, 0, 0);
    }
    if (this.transformControls && this.transformControls.object) {
      this.transformControls.detach();
    }
    if (this.transformControlsRotate && this.transformControlsRotate.object) {
      this.transformControlsRotate.detach();
    }
  }

  /**
   * Applies gizmoWorldOffset to handles and interaction plane when the gizmo is visually
   * relocated to the visible viewport during zoom, and adapts the r169+ TransformControls
   * API (helper object, visibility) to the viewer's call sites.
   */
  setupTransformControlsOverride(tc) {
    adaptTransformControls(tc, { getWorldOffset: () => this.gizmoWorldOffset });
  }

  /**
   * Returns the TransformGizmoCoordinator, creating it on first use and keeping its camera,
   * controls and offset vector in sync with this viewer. The coordinator writes directly into
   * this.gizmoWorldOffset (shared instance), which the TransformControls helper reads during
   * updateMatrixWorld, so a relocation applies in the same update.
   * @returns {TransformGizmoCoordinator}
   */
  getGizmoCoordinator() {
    if (!this.gizmoCoordinator) {
      this.gizmoCoordinator = new TransformGizmoCoordinator({ camera: this.camera });
    }
    const coordinator = this.gizmoCoordinator;
    coordinator.camera = this.camera;
    coordinator.transformControls = this.transformControls || null;
    coordinator.transformControlsRotate = this.transformControlsRotate || null;
    if (!this.gizmoWorldOffset) {
      this.gizmoWorldOffset = new THREE.Vector3();
    }
    coordinator.gizmoWorldOffset = this.gizmoWorldOffset;
    return coordinator;
  }

  isGizmoDragging() {
    return this.getGizmoCoordinator().isGizmoDragging() || !!this._isGizmoDragging;
  }

  isGizmoAttached() {
    return this.getGizmoCoordinator().isGizmoAttached();
  }

  /**
   * Calculates the appropriate gizmo size based on camera distance to the gizmo location.
   */
  getAppropriateGizmoSize(distance) {
    return this.getGizmoCoordinator().getAppropriateGizmoSize(distance);
  }

  /**
   * Computes the 3D location on the target module at the zoomed camera location.
   * Uses raycasting from camera through pointer/viewport center against the module meshes or bounding box.
   */
  getModuleZoomedLocation(targetModule) {
    return this.getGizmoCoordinator().getModuleZoomedLocation(targetModule, this.mouse, (mod) => this.getGizmoBounds(mod));
  }

  /** World bounding box used for gizmo relocation. */
  getGizmoBounds(mod) {
    return this.getModuleWorldBoundingBox ? this.getModuleWorldBoundingBox(mod) : new THREE.Box3().setFromObject(mod);
  }

  /**
   * Ensures that when zoomed in on a module and the gizmo is active,
   * if the gizmo appears outside the viewport display, it is moved to the zoomed location
   * on the module and sized appropriately, leaving the camera position and target undisturbed.
   */
  ensureActiveGizmoVisible(options = {}) {
    if (!this.isGizmoAttached()) return;
    if (this.isGizmoDragging()) return;
    this.getGizmoCoordinator().ensureActiveGizmoVisible(
      { isZooming: options.isZooming || this._isZooming, force: options.force },
      this.mouse,
      (mod) => this.getGizmoBounds(mod)
    );
  }

  deselect(restoreGrid = true, clearGizmoTarget = true) {
    if (this.gizmoWorldOffset) {
      this.gizmoWorldOffset.set(0, 0, 0);
    }
    this.selectedModuleIndex = null;
    this.clearMultiSelection();
    this.setSnapGroupHighlight(null);
    if (clearGizmoTarget) {
      this.gizmoTargetModuleIndex = null;
    }
    this.detachGizmo();
    if (this.selectionHelper) {
      this.scene.remove(this.selectionHelper);
      this.selectionHelper.dispose();
      this.selectionHelper = null;
    }
    this.clearDimensionOverlay();
    if (!this.showSnapPoints && this.modulesGroup) {
      this.modulesGroup.traverse(child => {
        if (child.name === 'module_snaps_group') {
          child.visible = false;
        }
      });
    }
    if (restoreGrid && this.isGridAtComponentScale) {
      this.restoreFullPlanGrid();
      this.isGridAtComponentScale = false;
    }
  }

  resetCameraTarget() {
    if (this.modulesGroup.children.length === 0) return;

    const box = new THREE.Box3().setFromObject(this.modulesGroup);
    const center = box.getCenter(new THREE.Vector3());

    const duration = 600; // ms
    const startTar = this.controls.target.clone();
    const endTar = center.clone();

    const startTime = performance.now();

    const animateTransition = (now) => {
      const elapsed = now - startTime;
      const progress = Math.min(elapsed / duration, 1.0);
      const ease = progress * (2 - progress);

      this.controls.target.lerpVectors(startTar, endTar, ease);
      this.controls.update();

      if (progress < 1.0) {
        requestAnimationFrame(animateTransition);
      }
    };

    requestAnimationFrame(animateTransition);
  }

  isModuleVisibleInViewport(index) {
    if (!this.camera || !this.modulesGroup) return false;
    const targetModule = this.modulesGroup.children.find(child => child.userData.index === index);
    if (!targetModule || !targetModule.visible) return false;

    // Check parent visibility
    let cur = targetModule.parent;
    while (cur && cur !== this.scene) {
      if (cur.visible === false) return false;
      cur = cur.parent;
    }

    // Check if module macro is in hiddenMacros
    if (targetModule.userData.macro && this.hiddenMacros && this.hiddenMacros.has(targetModule.userData.macro)) {
      return false;
    }

    const box = new THREE.Box3().setFromObject(targetModule);
    if (box.isEmpty()) return false;

    this.camera.updateMatrixWorld(true);
    const frustum = new THREE.Frustum();
    const projScreenMatrix = new THREE.Matrix4();
    projScreenMatrix.multiplyMatrices(this.camera.projectionMatrix, this.camera.matrixWorldInverse);
    frustum.setFromProjectionMatrix(projScreenMatrix);

    return frustum.intersectsBox(box);
  }

  focusCameraOnModule(index, focusCameraPosition = true) {
    if (this.cameraTransitionAnimId) {
      cancelAnimationFrame(this.cameraTransitionAnimId);
      this.cameraTransitionAnimId = null;
    }

    if (!focusCameraPosition) return;

    if (this.isModuleVisibleInViewport(index)) {
      // Component is already visible in the main display - do not force camera re-render / re-orientation
      return;
    }

    const targetModule = this.modulesGroup.children.find(child => child.userData.index === index);
    if (!targetModule) return;

    // Calculate bounding box of this module
    const box = new THREE.Box3().setFromObject(targetModule);
    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());

    // Calculate appropriate camera distance to fit this component's size
    const maxDim = Math.max(size.x, size.y, size.z);
    const fov = this.camera.fov * (Math.PI / 180);
    let cameraDist = Math.abs(maxDim / 2 / Math.tan(fov / 2));
    cameraDist *= 1.35; // pad factor
    cameraDist = Math.max(100, cameraDist); // clamp safety

    const duration = 800; // ms
    const startCam = this.camera.position.clone();
    const startTar = this.controls.target.clone();

    // Target positions
    const endTar = center.clone();
    
    // Retain camera viewing direction relative to target
    const direction = new THREE.Vector3().subVectors(this.camera.position, this.controls.target).normalize();
    if (direction.lengthSq() < 0.01) {
      direction.set(0.7, 0.5, 0.7).normalize();
    }
    
    // Helper to check if a camera position is blocked by other visible meshes
    const checkBlocked = (camPos) => {
      const dir = new THREE.Vector3().subVectors(center, camPos).normalize();
      const raycaster = new THREE.Raycaster(camPos, dir);
      const intersects = raycaster.intersectObjects(this.modulesGroup.children, true);
      
      for (const hit of intersects) {
        let hitObj = hit.object;
        while (hitObj && hitObj.parent !== this.modulesGroup) {
          hitObj = hitObj.parent;
        }
        if (hitObj) {
          if (hitObj === targetModule) {
            return false; // Hit our target module first! LOS is clear!
          } else {
            return true; // Hit another module first! Blocked!
          }
        }
      }
      return false;
    };

    let finalEndCam = focusCameraPosition ? center.clone().add(direction.multiplyScalar(cameraDist)) : startCam;

    if (focusCameraPosition) {
      // First try to keep the current viewing direction; only branch out if line-of-sight is blocked.
      const defaultBlocked = checkBlocked(finalEndCam);
      if (defaultBlocked) {
        // Standard ISO direction test
        const isoDirections = [
          new THREE.Vector3(1, 0.8, 1).normalize(),
          new THREE.Vector3(-1, 0.8, 1).normalize(),
          new THREE.Vector3(1, 0.8, -1).normalize(),
          new THREE.Vector3(-1, 0.8, -1).normalize(),
          new THREE.Vector3(1, -0.8, 1).normalize(),
          new THREE.Vector3(-1, -0.8, 1).normalize(),
          new THREE.Vector3(1, -0.8, -1).normalize(),
          new THREE.Vector3(-1, -0.8, -1).normalize()
        ];
        
        let foundClear = false;
        for (const testDir of isoDirections) {
          const testPos = center.clone().add(testDir.clone().multiplyScalar(cameraDist));
          if (!checkBlocked(testPos)) {
            finalEndCam = testPos;
            foundClear = true;
            break;
          }
        }
        
        if (!foundClear) {
          // Fall back to first ISO preset
          finalEndCam = center.clone().add(isoDirections[0].clone().multiplyScalar(cameraDist));
        }
      }
    }

    const endCam = finalEndCam;

    const startTime = performance.now();

    const animateTransition = (now) => {
      const elapsed = now - startTime;
      const progress = Math.min(elapsed / duration, 1.0);
      
      // Smooth step easing
      const ease = progress * (2 - progress);

      if (focusCameraPosition) {
        this.camera.position.lerpVectors(startCam, endCam, ease);
      }
      this.controls.target.lerpVectors(startTar, endTar, ease);
      this.controls.update();

      if (progress < 1.0) {
        this.cameraTransitionAnimId = requestAnimationFrame(animateTransition);
      } else {
        this.cameraTransitionAnimId = null;
      }
    };

    this.cameraTransitionAnimId = requestAnimationFrame(animateTransition);
  }

  setBuildProgress(progressPercentage) {
    this.currentBuildProgressPercentage = progressPercentage;
    const total = this.modulesGroup.children.length;
    if (total === 0) return;

    // Filter to get only visible children (sorted by index)
    const visibleChildren = this.modulesGroup.children.filter(child => {
      const macroName = child.userData.macro;
      return !this.hiddenMacros.has(macroName);
    });

    const visibleTotal = visibleChildren.length;

    // Create a Set of visible children that should be shown based on timeline progress
    const activeVisibleSet = new Set();
    if (visibleTotal > 0) {
      const visibleCountToShow = Math.ceil((progressPercentage / 100) * visibleTotal);
      for (let i = 0; i < visibleCountToShow; i++) {
        activeVisibleSet.add(visibleChildren[i]);
      }
    }

    this.modulesGroup.children.forEach(child => {
      const targetVisibility = activeVisibleSet.has(child);

      if (targetVisibility) {
        child.visible = true;
        
        // Add a nice rising reveal animation for newly appearing modules
        if (child.userData.lastVisibleState === false) {
          child.position.y -= 15;
          child.scale.set(0.01, 0.01, 0.01);
          
          let animT = 0;
          const initialPos = child.position.y + 15;
          const animateReveal = () => {
            if (animT >= 1.0) {
              child.position.y = initialPos;
              child.scale.set(1, 1, 1);
              return;
            }
            animT += 0.08;
            child.scale.setScalar(animT);
            child.position.y = initialPos - 15 * (1 - animT);
            requestAnimationFrame(animateReveal);
          };
          animateReveal();
        }
        child.userData.lastVisibleState = true;
      } else {
        child.visible = false;
        child.userData.lastVisibleState = false;
      }
    });

    // In Module Component mode the visibility just worked out is what leaving the mode restores;
    // until then only the mode's module shows
    if (this.componentsIsolation && this.componentsToggledModuleIndex !== null && this.componentsToggledModuleIndex !== undefined) {
      for (const child of this.modulesGroup.children) {
        this.componentsIsolation.set(child, child.visible);
        child.visible = child.userData?.index === this.componentsToggledModuleIndex;
      }
    }

    // Update selection helper position in case it was on a hidden module
    if (this.selectionHelper) {
      this.selectionHelper.update();
    }
    if (this.selectedModuleIndex !== null) {
      const selectedModule = this.modulesGroup.children.find(child => child.userData.index === this.selectedModuleIndex);
      if (this.dimensionOverlayGroup) {
        this.dimensionOverlayGroup.visible = this.showDimensions && !!(selectedModule && selectedModule.visible);
      }
      if (selectedModule && !selectedModule.visible) {
        this.detachGizmo();
      }
    }
  }

  setMacroVisibility(macroName, isVisible) {
    if (isVisible) {
      this.hiddenMacros.delete(macroName);
    } else {
      this.hiddenMacros.add(macroName);
    }

    // Refresh build progress visibility filters
    this.setBuildProgress(this.currentBuildProgressPercentage);
  }

  toggleGrid(enabled) {
    this.showGrid = enabled;
    if (this.gridLayers) {
      this.gridLayers.forEach(grid => { grid.visible = enabled; });
    }
    if (this.plotBounds) this.plotBounds.visible = enabled;
  }

  toggleOrientation(enabled) {
    this.showOrientation = enabled;
    if (enabled && !this.orientationHelper) {
      this.orientationHelper = this.createOrientationHelper();
      this.scene.add(this.orientationHelper);
    }
    if (this.orientationHelper) this.orientationHelper.visible = enabled;
    this.renderScene();
  }

  toggleDimensions(enabled) {
    this.showDimensions = enabled;
    if (this.dimensionOverlayGroup) {
      this.dimensionOverlayGroup.visible = enabled;
    } else if (enabled && this.selectedModuleIndex !== null) {
      const targetModule = this.modulesGroup.children.find(child => child.userData.index === this.selectedModuleIndex);
      if (targetModule) {
        this.buildDimensionOverlay(targetModule);
      }
    }
  }

  /**
   * Shows or hides the pier exclusion zones (one tunnel per docking clamp, out to the plot wall). The
   * plot BB is shown only while the zones are hidden (applyPlotBoxVisibility).
   */
  togglePierExclusionZones(enabled) {
    this.showPierExclusionZones = !!enabled;
    this.updatePierExclusionZones(true);
    this.applyPlotBoxVisibility();
    if (typeof this.renderScene === 'function') this.renderScene();
  }

  /** The plot BB (box, edges, corners, floor cross, corner handles) is hidden while the Zones toggle is on. */
  applyPlotBoxVisibility() {
    if (this.stationPlotGroup) this.stationPlotGroup.visible = !this.showPierExclusionZones;
  }

  /**
   * What placement feedback depends on, cheap enough to check every frame: the plot, and every
   * module's index, position (0.1 m), rotation and parts.
   */
  modulesStateKey(mods, pCfg) {
    let h = 0;
    const add = (v) => { h = (Math.imul(h, 31) + (Math.round(v) | 0)) | 0; };
    for (const m of mods) {
      add(m.userData?.index ?? -1);
      add(m.position.x * 10); add(m.position.y * 10); add(m.position.z * 10);
      add(m.quaternion.x * 1e4); add(m.quaternion.y * 1e4); add(m.quaternion.z * 1e4); add(m.quaternion.w * 1e4);
      add(m.children.length);
    }
    return `${JSON.stringify(pCfg)}|${mods.length}|${h}`;
  }

  /** Whether a module's BB, as rendered, reaches outside the plot BB (0.5 m tolerance). */
  isModuleOutsidePlot(mod, plotBounds = null, box = null) {
    const pCfg = this.currentPlotConfig;
    if (!mod || !pCfg || pCfg.enabled === false) return false;
    const pb = plotBounds || getPlotBoundingBox(pCfg);
    const b = box || this.getModuleWorldBoundingBox(mod);
    if (!b || b.isEmpty()) return false;
    const EPS = 0.5;
    return b.min.x < pb.minX - EPS || b.max.x > pb.maxX + EPS || b.min.y < pb.minY - EPS ||
      b.max.y > pb.maxY + EPS || b.min.z < pb.minZ - EPS || b.max.z > pb.maxZ + EPS;
  }

  /**
   * Any module outside the plot BB, however it got there (a gizmo drag, a placement, an edit), turns
   * red: the module itself (its own red copies of its materials, so modules sharing materials are not
   * touched), its BB (a red box) and its selection outline; with Zones on, a pier's zones turn red too
   * (updatePierExclusionZones). Back inside, it returns to normal. Checked on every frame drawn.
   * @param {boolean} [force]
   */
  updateOutsidePlotFeedback(force = false) {
    if (!this.scene || !this.modulesGroup) return;
    const pCfg = this.currentPlotConfig;
    const mods = this.modulesGroup.children.filter(m => m && m.visible !== false);
    const key = pCfg && pCfg.enabled !== false && mods.length ? this.modulesStateKey(mods, pCfg) : '';
    if (!force && key === this._outsidePlotKey) return;
    this._outsidePlotKey = key;

    let outside = new Set();
    if (key) {
      const pb = getPlotBoundingBox(pCfg);
      this.modulesGroup.updateMatrixWorld(true);
      outside = new Set(mods.filter(m => this.isModuleOutsidePlot(m, pb)));
    }
    // Module tint: on for newly outside modules, off for those back inside (or gone)
    const was = this.redOutsideModules || new Set();
    for (const m of was) if (!outside.has(m)) this.setModuleRedTint(m, false);
    for (const m of outside) if (!was.has(m)) this.setModuleRedTint(m, true);
    this.redOutsideModules = outside;

    // Red BBs
    if (this.outsidePlotGroup) {
      this.scene.remove(this.outsidePlotGroup);
      this.outsidePlotGroup.traverse(o => { o.geometry?.dispose?.(); o.material?.dispose?.(); });
      this.outsidePlotGroup = null;
    }
    if (outside.size) {
      const group = new THREE.Group();
      group.name = 'outsidePlotGroup';
      for (const m of outside) {
        const b = this.getModuleWorldBoundingBox(m);
        const size = new THREE.Vector3(), center = new THREE.Vector3();
        b.getSize(size); b.getCenter(center);
        const geo = new THREE.BoxGeometry(Math.max(size.x, 1), Math.max(size.y, 1), Math.max(size.z, 1));
        const red = new THREE.Group();
        red.name = `module_outside_plot_${m.userData?.index}`;
        red.userData = { isOutsidePlotBox: true, moduleIndex: m.userData?.index };
        red.position.copy(center);
        const fill = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: 0xFF0033, transparent: true, opacity: 0.12, depthWrite: false, side: THREE.DoubleSide }));
        const edges = new THREE.LineSegments(new THREE.EdgesGeometry(geo), new THREE.LineBasicMaterial({ color: 0xFF0033, transparent: true, opacity: 0.95, depthWrite: false }));
        fill.raycast = () => {};
        edges.raycast = () => {};
        red.add(fill, edges);
        group.add(red);
      }
      this.outsidePlotGroup = group;
      this.scene.add(group);
    }

    // Selection outlines
    if (this.selectionHelper) {
      this.selectionHelper.userData = this.selectionHelper.userData || {};
      this.selectionHelper.userData.isOutsidePlot = outside.has(this.selectionHelper.object);
      if (this.selectionHelper.material?.color) {
        this.selectionHelper.material.color.setHex(this.selectionHelper.userData.isOverlapping || this.selectionHelper.userData.isOutsidePlot ? 0xFF1133 : 0xFFFF00);
      }
    }
    (this.multiSelectionHelpers || []).forEach(h => {
      if (h?.material?.color) h.material.color.setHex(outside.has(h.object) ? 0xFF1133 : 0xFFFF00);
    });
  }

  /** Tints a module red (on) with its own copies of its materials, or puts its materials back (off). */
  setModuleRedTint(mod, on) {
    if (!mod || typeof mod.traverse !== 'function') return;
    const RED = new THREE.Color(0xFF0033);
    mod.traverse(o => {
      if (!o.isMesh || !o.material) return;
      if (on) {
        if (o.userData._preRedMaterial || o.userData?.isBBox || o.userData?.isGeometryInvisible) return;
        o.userData._preRedMaterial = o.material;
        const tint = (m) => {
          const c = m.clone();
          if (c.color) c.color.lerp(RED, 0.7);
          if (c.emissive) c.emissive.setHex(0x550011);
          return c;
        };
        o.material = Array.isArray(o.material) ? o.material.map(tint) : tint(o.material);
      } else if (o.userData._preRedMaterial) {
        (Array.isArray(o.material) ? o.material : [o.material]).forEach(m => m?.dispose?.());
        o.material = o.userData._preRedMaterial;
        delete o.userData._preRedMaterial;
      }
    });
  }

  /**
   * Draws every visible pier's exclusion zones (getPierClampTunnelShapes): a translucent box and
   * outline per clamp tunnel and a marker at the clamp, amber while clear and red while any other
   * module or pier reaches into it or its pier is outside the plot. Checked on every frame drawn (renderScene), so the zones follow
   * any pier or module as it moves (gizmo drags, layouts, undo, edits); rebuilt only when a module,
   * the plot or the toggle changed.
   * Nothing is drawn while the plot is off (the tunnels run to its walls).
   * @param {boolean} [force]
   */
  updatePierExclusionZones(force = false) {
    if (!this.scene || !this.modulesGroup) return;
    const pCfg = this.currentPlotConfig;
    const on = this.showPierExclusionZones && pCfg && pCfg.enabled !== false;
    const mods = on ? this.modulesGroup.children.filter(m => m && m.visible !== false) : [];
    const piers = mods.filter(m => isPierModule(m));
    // What the zones depend on, cheap enough to check every frame: the plot, and every module's index,
    // position (0.1 m), rotation and parts
    const key = on && piers.length ? this.modulesStateKey(mods, pCfg) : '';
    if (!force && key === this._pierZonesKey) return;
    this._pierZonesKey = key;

    if (this.pierExclusionZonesGroup) {
      this.scene.remove(this.pierExclusionZonesGroup);
      this.pierExclusionZonesGroup.traverse(o => { o.geometry?.dispose?.(); o.material?.dispose?.(); });
      this.pierExclusionZonesGroup = null;
    }
    if (!key) return;

    const pb = getPlotBoundingBox(pCfg);
    this.modulesGroup.updateMatrixWorld(true);
    const boxes = new Map(mods.map(m => [m, this.getModuleWorldBoundingBox(m)]));
    const hits = (a, b) => b && !b.isEmpty() &&
      Math.min(a.max.x, b.max.x) - Math.max(a.min.x, b.min.x) > 0.5 &&
      Math.min(a.max.y, b.max.y) - Math.max(a.min.y, b.min.y) > 0.5 &&
      Math.min(a.max.z, b.max.z) - Math.max(a.min.z, b.min.z) > 0.5;
    const group = new THREE.Group();
    group.name = 'pierExclusionZonesGroup';
    group.renderOrder = 2;
    // A pier outside the plot has its zones red (its own BB turns red in updateOutsidePlotFeedback)
    const outside = new Set(mods.filter(m => this.isModuleOutsidePlot(m, pb, boxes.get(m))));
    for (const pier of piers) {
      const shapes = getPierClampTunnelShapes(pier, pb, this) || [];
      const pierOutside = outside.has(pier);
      shapes.forEach((t, i) => {
        // Red while anything is in it (not the pier's own mount, nor another pier that a
        // pier_ter_harbor_02 rule lets overlap), or while its pier is outside the plot
        const blocked = pierOutside || mods.some(m => m !== pier && !isPierMount(m, pier, this) &&
          !(isPierModule(m) && piersIgnoreEachOther(m, pier)) && t.pieces.some(pc => hits(pc, boxes.get(m))));
        const color = blocked ? 0xFF2244 : 0xFFAA00;
        const geo = new THREE.BoxGeometry(t.length, t.height, t.width);
        const fill = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color, transparent: true, opacity: blocked ? 0.16 : 0.07, depthWrite: false, side: THREE.DoubleSide }));
        const edges = new THREE.LineSegments(new THREE.EdgesGeometry(geo), new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.75, depthWrite: false }));
        const zone = new THREE.Group();
        zone.name = `pier_zone_${pier.userData?.index}_${i}`;
        zone.userData = { isPierExclusionZone: true, pierIndex: pier.userData?.index, clamp: i, blocked, pierOutside };
        zone.position.set(t.center.x, t.center.y, t.center.z);
        // Box X along the prong's way out, Y its up, Z across: tilts with the pier
        zone.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(
          new THREE.Vector3(t.direction.x, t.direction.y, t.direction.z),
          new THREE.Vector3(t.up.x, t.up.y, t.up.z),
          new THREE.Vector3(t.across.x, t.across.y, t.across.z)));
        zone.add(fill, edges);
        fill.raycast = () => {};
        edges.raycast = () => {};
        group.add(zone);
        // Clamp marker: where the tunnel starts
        const marker = new THREE.Mesh(new THREE.SphereGeometry(Math.min(60, t.width / 4), 12, 8), new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.9, depthWrite: false }));
        marker.name = `pier_zone_clamp_${pier.userData?.index}_${i}`;
        marker.position.set(t.clamp.x, t.clamp.y, t.clamp.z);
        marker.raycast = () => {};
        group.add(marker);
      });
    }
    this.pierExclusionZonesGroup = group;
    this.scene.add(group);
  }

  toggleSnapPoints(enabled) {
    this.showSnapPoints = enabled;
    this.modulesGroup.traverse(child => {
      if (child.name === 'module_snaps_group') {
        child.visible = enabled;
      }
    });
  }

  /**
   * The modules of the snap group a module belongs to (itself included), or [] when it is not joined.
   * @param {number} index module index
   * @returns {Array<object>}
   */
  getSnapGroupModules(index) {
    const mods = this.modulesGroup?.children || [];
    const mod = mods.find(m => m.userData?.index === index);
    const g = mod?.userData?.snapGroup;
    if (g === undefined) return [];
    return mods.filter(m => m.visible !== false && m.userData?.snapGroup === g);
  }

  /**
   * Select a snap group for a group move: the gizmo on the group (one pivot) and each of its
   * modules highlighted.
   * @param {Array<object>} group the group's modules
   */
  selectSnapGroup(group) {
    this.restoreFullPlanGrid();
    this.selectModulesGroup(group);
    this.setSnapGroupHighlight(group);
  }

  /**
   * Highlight each module of a snap group being moved: a translucent green box over the module's
   * own bounds with bright edges, drawn through other geometry and carried with the module while
   * it moves. null clears it.
   * @param {Array<object>|null} group
   */
  setSnapGroupHighlight(group) {
    for (const m of this.snapGroupHighlighted || []) {
      const h = m.getObjectByName('snap_group_highlight');
      if (!h) continue;
      m.remove(h);
      h.traverse(o => { o.geometry?.dispose?.(); o.material?.dispose?.(); });
    }
    this.snapGroupHighlighted = [];
    if (!group || group.length === 0) return;
    const COLOR = 0x39FF14;
    for (const m of group) {
      const b = this.getModuleLocalBounds(m);
      if (!b || b.isEmpty()) continue;
      const size = b.getSize(new THREE.Vector3());
      // A little larger than the module, so the box shows around the hull rather than inside it
      const pad = (n) => Math.max(n * 1.04, n + 4, 1);
      const geo = new THREE.BoxGeometry(pad(size.x), pad(size.y), pad(size.z));
      const h = new THREE.Group();
      h.name = 'snap_group_highlight';
      h.userData.isBBox = true;
      b.getCenter(h.position);
      // Drawn through other geometry: what moves is always visible
      const fill = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: COLOR, transparent: true, opacity: 0.28, depthWrite: false, depthTest: false, side: THREE.DoubleSide }));
      fill.userData.isBBox = true;
      fill.raycast = () => {};
      fill.renderOrder = 40;
      const edges = new THREE.LineSegments(new THREE.EdgesGeometry(geo), new THREE.LineBasicMaterial({ color: COLOR, transparent: true, opacity: 0.95, depthTest: false }));
      edges.userData.isBBox = true;
      edges.raycast = () => {};
      edges.renderOrder = 41;
      h.add(fill, edges);
      m.add(h);
      this.snapGroupHighlighted.push(m);
    }
    if (typeof this.renderScene === 'function') this.renderScene();
  }

  /** Releases every snapped module: no longer stationary, no longer in a snap group. */
  clearSnapJoins() {
    this.setSnapGroupHighlight(null);
    for (const m of this.modulesGroup?.children || []) {
      if (!m.userData) continue;
      delete m.userData.snapStationary;
      delete m.userData.snapGroup;
    }
  }

  /**
   * Snap the production modules together, inside the plot and out of the pier zones, only at snap
   * points whose hull normals face each other: the two whose snap points are closest join at those
   * points, then each remaining one joins a free snap point of the joined ones (closest first).
   * Then half of the modules left over turn 180 degrees about an axis across a snap normal (so the
   * normal points the other way) and pair again. Modules with a single snap point are held back
   * and join last, once every other join is made.
   * Every joined module is marked stationary (userData.snapStationary), so the automatic clean-ups
   * after a gizmo release leave it where it is, and gets its group (userData.snapGroup): the gizmo
   * moves a group as one object. The moves are synced to the plan, reported
   * (onModuleMoved) and recorded as one undo step.
   * @returns {number} how many modules moved
   */
  snapProductionModules() {
    const mods = (this.modulesGroup?.children || []).filter(m =>
      m.visible !== false && m.userData?.index !== undefined &&
      getModuleCategory(m.userData?.macro || '') === 'production');
    this.clearSnapJoins();
    if (mods.length < 2) return 0;
    this.modulesGroup.updateMatrixWorld(true);
    const before = new Map(mods.map(m => [m, m.position.clone()]));
    const getSnaps = (m) => {
      const group = m.getObjectByName('module_snaps_group');
      if (!group) return [];
      m.updateMatrixWorld(true);
      return group.children.filter(d => d.userData?.isSnapPoint).map(d => d.getWorldPosition(new THREE.Vector3()));
    };
    // Only snap points whose hull normals face each other join
    const getNormals = (m) => {
      const group = m.getObjectByName('module_snaps_group');
      return group ? group.children.filter(d => d.userData?.isSnapPoint).map(d => this.getSnapWorldNormal(m, d)) : [];
    };
    // Joins keep every moved module inside the plot BB (when the plot is on)
    const pCfg = this.currentPlotConfig || getCurrentPlotConfig();
    const pb = pCfg && pCfg.enabled !== false ? getPlotBoundingBox(pCfg) : null;
    const eps = 0.5;
    const inPlot = (b) => !pb || (b.min.x >= pb.minX - eps && b.max.x <= pb.maxX + eps &&
      b.min.y >= pb.minY - eps && b.max.y <= pb.maxY + eps && b.min.z >= pb.minZ - eps && b.max.z <= pb.maxZ + eps);
    // ...and out of every pier's exclusion zones (its box and its prong tunnels)
    const zones = pb ? (this.modulesGroup?.children || [])
      .filter(m => m.visible !== false && isPierModule(m))
      .flatMap(p => getPierProngCorridors(p, pb, this)) : [];
    const inZone = (b) => zones.some(z => Math.min(b.max.x, z.max.x) - Math.max(b.min.x, z.min.x) > eps &&
      Math.min(b.max.y, z.max.y) - Math.max(b.min.y, z.min.y) > eps &&
      Math.min(b.max.z, z.max.z) - Math.max(b.min.z, z.min.z) > eps);
    const fits = (b) => inPlot(b) && !inZone(b);
    const getBox = (m) => this.getModuleWorldBoundingBox(m);
    const startRot = new Map(mods.map(m => [m, this.getModuleCalculatedRotation(m.userData.index)]));
    // Modules with a single snap point wait until every other join is made (they would end a chain)
    const snapCount = (m) => m.getObjectByName('module_snaps_group')?.children.filter(d => d.userData?.isSnapPoint).length || 0;
    const singles = mods.filter(m => snapCount(m) === 1);
    const multi = mods.filter(m => snapCount(m) > 1);
    const flipped = new Map();
    // Every join made, to find the groups of joined modules at the end
    const joinsMade = [];
    const pair = (pool, opts) => {
      const r = pairModulesAtSnaps(pool, opts);
      joinsMade.push(...r.joins);
      return r;
    };
    // One stage: the pool pairs (joining the stationary modules first), then half of the pool's
    // modules left unjoined turn 180 degrees about an axis across one of their snap normals, so that
    // normal points the other way (the snap closest to a free snap point of a joined module, pivoting
    // on it), and pairing runs again with the joined ones staying put. A turned module that still
    // does not join turns back.
    const stage = (pool, stationary, usedSnaps) => {
      const first = pair(pool, { getSnaps, getBox, fits, getNormals, stationary, usedSnaps });
      const joined = new Set(first.order);
      const unjoined = pool.filter(m => !joined.has(m) && !flipped.has(m)).sort((a, b) => a.userData.index - b.userData.index);
      const freeSnaps = first.order.flatMap(m => getSnaps(m).filter((_, i) => !first.used.get(m)?.has(i)));
      const turnedNow = [];
      unjoined.forEach((m, i) => {
        if (i % 2 !== 0) return;
        const dots = m.getObjectByName('module_snaps_group')?.children.filter(d => d.userData?.isSnapPoint) || [];
        if (dots.length === 0) return;
        const pts = getSnaps(m);
        const near = (p) => freeSnaps.reduce((best, q) => Math.min(best, p.distanceToSquared(q)), Infinity);
        let pick = 0;
        pts.forEach((p, k) => { if (near(p) < near(pts[pick])) pick = k; });
        flipped.set(m, { position: m.position.clone(), quaternion: m.quaternion.clone() });
        turnedNow.push(m);
        this.flipModuleAtSnap(m, dots[pick]);
      });
      if (turnedNow.length === 0) return first;
      const second = pair(pool, { getSnaps, getBox, fits, getNormals, stationary: first.order, usedSnaps: first.used });
      const nowJoined = new Set(second.order);
      for (const m of turnedNow) {
        if (nowJoined.has(m)) continue;
        const s = flipped.get(m);
        m.position.copy(s.position);
        m.quaternion.copy(s.quaternion);
        m.updateMatrixWorld(true);
        flipped.delete(m);
      }
      return second;
    };
    let { order, used } = stage(multi, [], null);
    // Last, the single-snap modules, in a stage of their own: they join free snap points of the
    // joined modules first, then pair with each other, then half of those left turn and try again
    if (singles.length > 0) ({ order, used } = stage([...multi, ...singles], order, used));
    for (const m of order) m.userData.snapStationary = true;
    // Joined modules form groups (modules linked by joins); the gizmo moves a group as one object
    const root = new Map();
    const find = (m) => { while (root.get(m) !== m) { root.set(m, root.get(root.get(m))); m = root.get(m); } return m; };
    for (const m of order) root.set(m, m);
    for (const j of joinsMade) if (root.has(j.mod) && root.has(j.to)) root.set(find(j.mod), find(j.to));
    const groupId = new Map();
    for (const m of order) {
      const r = find(m);
      if (!groupId.has(r)) groupId.set(r, m.userData.index);
      groupId.set(r, Math.min(groupId.get(r), m.userData.index));
    }
    for (const m of order) m.userData.snapGroup = groupId.get(find(m));

    const moves = [];
    let turned = false;
    for (const m of mods) {
      const b = before.get(m);
      const fromRot = startRot.get(m);
      const toRot = flipped.has(m) && order.includes(m) ? this.getModuleCalculatedRotation(m.userData.index) : null;
      if (b.distanceToSquared(m.position) < 1e-6 && !toRot) continue;
      const to = { x: Math.round(m.position.x), y: Math.round(m.position.y), z: Math.round(-m.position.z) };
      m.position.set(to.x, to.y, -to.z);
      m.updateMatrixWorld(true);
      const planMod = this.currentPlan?.modules?.find(pm => pm.index === m.userData?.index);
      if (planMod) planMod.position = { ...to };
      const mv = { moduleIndex: m.userData?.index, macro: m.userData?.macro, from: { x: Math.round(b.x), y: Math.round(b.y), z: Math.round(-b.z) }, to };
      if (toRot) {
        turned = true;
        if (planMod) planMod.rotation = { ...toRot };
        mv.fromRot = fromRot ? { ...fromRot } : { yaw: 0, pitch: 0, roll: 0 };
        mv.toRot = { ...toRot };
      }
      moves.push(mv);
    }
    // Reported with only the last move final, so the station stats refresh once
    if (this.onModuleRotated) moves.filter(mv => mv.toRot).forEach(mv => this.onModuleRotated(mv.moduleIndex, mv.toRot, false));
    if (this.onModuleMoved) moves.forEach((mv, i) => this.onModuleMoved(mv.moduleIndex, mv.to, i === moves.length - 1));
    if (moves.length && this.onMoveCommitted) {
      this.onMoveCommitted(moves.length === 1 && !turned
        ? { type: 'move', ...moves[0], delta: { dx: moves[0].to.x - moves[0].from.x, dy: moves[0].to.y - moves[0].from.y, dz: moves[0].to.z - moves[0].from.z }, timestamp: Date.now() }
        : { type: 'group_move', operation: 'snap_pairing', moves, timestamp: Date.now() });
    }
    if (moves.length) {
      if (this.selectionHelper) this.selectionHelper.update();
      (this.multiSelectionHelpers || []).forEach(h => h.update());
      if (typeof this.updatePlotBoxViolations === 'function') this.updatePlotBoxViolations();
      if (typeof this.renderScene === 'function') this.renderScene();
    }
    return moves.length;
  }

  /**
   * Turn a module 180 degrees about an axis across one of its snap points' hull normals, so that
   * normal points the other way: about the vertical axis for a horizontal normal (the module stays
   * upright), about a horizontal axis for a vertical normal (upside down). It pivots on that snap
   * point (it stays where it is). The turn is settled to the whole-degree yaw / pitch / roll a plan holds.
   * @param {object} mod the module group
   * @param {object} dot the snap dot whose normal flips
   */
  flipModuleAtSnap(mod, dot) {
    mod.updateMatrixWorld(true);
    const pivot = dot.getWorldPosition(new THREE.Vector3());
    const n = this.getSnapWorldNormal(mod, dot);
    // Across the normal: up for a horizontal normal; for a vertical one, the horizontal axis
    // (x or z) least along it
    const axis = Math.abs(n.y) <= 0.7 ? new THREE.Vector3(0, 1, 0)
      : (Math.abs(n.x) <= Math.abs(n.z) ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 0, 1));
    axis.addScaledVector(n, -axis.dot(n)).normalize();
    const q = new THREE.Quaternion().setFromAxisAngle(axis, Math.PI);
    mod.quaternion.premultiply(q);
    mod.position.sub(pivot).applyQuaternion(q).add(pivot);
    mod.updateMatrixWorld(true);
    const rot = this.getModuleCalculatedRotation(mod.userData.index);
    if (rot) {
      const deg = (v) => { let d = Math.round(v) % 360; if (d > 180) d -= 360; if (d <= -180) d += 360; return d; };
      mod.rotation.copy(computeModuleGroupRotation(deg(rot.yaw), deg(rot.pitch), deg(rot.roll)));
      mod.updateMatrixWorld(true);
      mod.position.add(pivot.sub(dot.getWorldPosition(new THREE.Vector3())));
      mod.updateMatrixWorld(true);
    }
  }

  /**
   * A snap point's outward hull normal in the scene (unit), with the module's rotation applied. It
   * comes from the game component file (snap-facings.json, mirrored on X like the positions); without
   * it, from where the snap sits on the module's box (the face it is closest to, relative to the box size).
   * @param {object} mod the module group
   * @param {object} dot one of its snap dots
   * @returns {THREE.Vector3}
   */
  getSnapWorldNormal(mod, dot) {
    const f = dot.userData?.facing;
    let n;
    if (f) {
      n = new THREE.Vector3(-f[0], f[1], f[2]);
    } else {
      const b = this.getModuleLocalBounds(mod);
      const p = dot.position;
      if (b && !b.isEmpty()) {
        const c = b.getCenter(new THREE.Vector3());
        const h = b.getSize(new THREE.Vector3()).multiplyScalar(0.5);
        n = new THREE.Vector3((p.x - c.x) / (h.x || 1), (p.y - c.y) / (h.y || 1), (p.z - c.z) / (h.z || 1));
        const ax = Math.abs(n.x), ay = Math.abs(n.y), az = Math.abs(n.z);
        n.set(ax >= ay && ax >= az ? Math.sign(n.x) : 0, ay > ax && ay >= az ? Math.sign(n.y) : 0, az > ax && az > ay ? Math.sign(n.z) : 0);
      } else {
        n = p.clone();
      }
    }
    mod.updateMatrixWorld(true);
    return n.transformDirection(mod.matrixWorld);
  }

  /** Whether a snap point's hull normal is 'vertical' or 'horizontal' in the scene. */
  getSnapNormalKind(mod, dot) {
    return Math.abs(this.getSnapWorldNormal(mod, dot).y) > 0.7 ? 'vertical' : 'horizontal';
  }

  buildModuleSnapPoints(moduleGroup, macroName) {
    if (!moduleGroup) return;
    const existing = moduleGroup.getObjectByName('module_snaps_group');
    if (existing) {
      moduleGroup.remove(existing);
      this.snapDots = this.snapDots.filter(d => d.userData?.moduleIndex !== moduleGroup.userData?.index);
    }

    const localBounds = this.getModuleLocalBounds(moduleGroup);
    const snaps = getModuleSnapPoints(macroName, localBounds);
    if (!snaps || snaps.length === 0) return;

    moduleGroup.userData.snapPoints = snaps;

    const snapsGroup = new THREE.Group();
    snapsGroup.name = 'module_snaps_group';
    snapsGroup.visible = this.showSnapPoints;

    for (const snap of snaps) {
      const dot = new THREE.Mesh(this.snapPointGeometry, this.snapPointMaterial);
      dot.name = `snap_dot_${snap.name}`;
      dot.userData = {
        isSnapPoint: true,
        snapName: snap.name,
        moduleIndex: moduleGroup.userData.index,
        localPos: [...snap.pos],
        // Hull normal at the snap from the game component file (X4 space), when known
        facing: getSnapFacing(macroName, snap.name)
      };
      // Unified coordinate transformation:
      // Maps standard X4 component coordinates (x, y, z) into visualizer local space (-x, y, z)
      dot.position.set(-snap.pos[0], snap.pos[1], snap.pos[2]);
      dot.renderOrder = 50;

      snapsGroup.add(dot);
      this.snapDots.push(dot);
    }

    moduleGroup.add(snapsGroup);
  }

  addSnapPointsToModule(targetModule) {
    if (!targetModule) return;
    const macroName = targetModule.userData?.macro;
    let snapsGroup = targetModule.getObjectByName('module_snaps_group');
    if (!snapsGroup) {
      this.buildModuleSnapPoints(targetModule, macroName);
      snapsGroup = targetModule.getObjectByName('module_snaps_group');
    }
    if (snapsGroup) {
      snapsGroup.visible = true;
      snapsGroup.traverse(child => {
        if (child.isMesh && child.userData && child.userData.isSnapPoint) {
          child.visible = true;
        }
      });
    }
  }

  toggleAutoRotate(enabled) {
    this.controls.autoRotate = enabled;
    this.controls.autoRotateSpeed = 0.6;
  }

  toggleWireframe(enabled) {
    this.wireframeMode = enabled;
    this.modulesGroup.traverse(child => {
      if (child.isMesh && child.material && (!child.userData || !child.userData.isSnapPoint)) {
        child.material.wireframe = enabled;
      }
    });
  }

  setViewAngle(angleName) {
    if (this.modulesGroup.children.length === 0) return;

    const box = new THREE.Box3().setFromObject(this.modulesGroup);
    const center = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3());
    const radius = Math.max(size.x, size.y, size.z) * 0.9;

    this.controls.target.copy(center);

    switch (angleName) {
      case 'top':
        this.camera.position.set(center.x, center.y + radius * 1.5, center.z);
        break;
      case 'front':
        this.camera.position.set(center.x, center.y, center.z + radius * 1.5);
        break;
      case 'side':
        this.camera.position.set(center.x + radius * 1.5, center.y, center.z);
        break;
      case 'iso':
      default:
        this.camera.position.set(center.x + radius, center.y + radius * 0.8, center.z + radius);
        break;
    }
    this.controls.update();
  }

  onWindowResize() {
    const width = this.container.clientWidth;
    const height = this.container.clientHeight;
    // A hidden or collapsed container: keep the last size (a zero-size drawing buffer cannot be drawn to)
    if (!(width > 0 && height > 0)) return;
    if (this.renderer && this.lastViewSize && this.lastViewSize[0] === width && this.lastViewSize[1] === height) return;
    this.lastViewSize = [width, height];

    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();

    this.renderer.setSize(width, height, false);
    if (this.composer) {
      this.composer.setSize(width, height);
      if (this.bloomPass && this.bloomPass.resolution) {
        this.bloomPass.resolution.set(width, height);
      }
    }
  }

  raycastModuleAtPointer(event) {
    if (!this.renderer || !this.camera || !this.modulesGroup) return null;
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.mouse.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
    this.mouse.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;

    this.raycaster.setFromCamera(this.mouse, this.camera);

    const visibleObjects = [];
    this.modulesGroup.traverse(child => {
      if (child.isMesh) {
        let isVisible = true;
        let current = child;
        while (current && current !== this.modulesGroup) {
          if (current.visible === false) {
            isVisible = false;
            break;
          }
          current = current.parent;
        }
        if (isVisible) {
          visibleObjects.push(child);
        }
      }
    });

    const intersects = this.raycaster.intersectObjects(visibleObjects);
    if (intersects.length > 0) {
      let hitObj = intersects[0].object;
      let moduleIdx = hitObj.userData?.moduleIndex;

      while (hitObj && moduleIdx === undefined) {
        hitObj = hitObj.parent;
        if (hitObj && hitObj.userData) moduleIdx = hitObj.userData.index;
      }

      if (moduleIdx !== undefined) {
        const topModule = this.modulesGroup.children.find(child => child.userData && child.userData.index === moduleIdx);
        return { moduleIdx, moduleObject: topModule, intersection: intersects[0] };
      }
    }
    return null;
  }

  /**
   * The plot extents (km) that fit every visible module, per axis, and whether each axis of the
   * current plot already contains them. Null without modules.
   * @returns {{ x: object, y: object, z: object, contained: { x: boolean, y: boolean, z: boolean } }|null}
   */
  fittedPlotAxes() {
    const box = new THREE.Box3();
    (this.modulesGroup?.children || []).forEach(mod => {
      if (!mod || !mod.visible) return;
      const b = this.getModuleWorldBoundingBox(mod);
      if (b && !b.isEmpty()) box.union(b);
    });
    if (box.isEmpty()) return null;
    const pb = getPlotBoundingBox(this.currentPlotConfig || getCurrentPlotConfig());
    const EPS = 0.5; // matches violation tolerance (meters)
    const fitAxis = (plusM, minusM) => {
      const { plus, minus, fits } = PlotBounds.fitAxis(plusM, minusM, EPS);
      if (!fits) console.warn('[Viewer] Modules exceed the 20 km plot limit on an axis; plot BB clamped.');
      return { plus, minus };
    };
    // Three.js Z is inverted relative to plan Z: minZ = -plusZ*1000, maxZ = minusZ*1000
    return {
      x: fitAxis(box.max.x, -box.min.x),
      y: fitAxis(box.max.y, -box.min.y),
      z: fitAxis(-box.min.z, box.max.z),
      contained: {
        x: box.min.x >= pb.minX - EPS && box.max.x <= pb.maxX + EPS,
        y: box.min.y >= pb.minY - EPS && box.max.y <= pb.maxY + EPS,
        z: box.min.z >= pb.minZ - EPS && box.max.z <= pb.maxZ + EPS
      }
    };
  }

  /**
   * Refits each axis of the plot where a module sticks out; an axis that contains the modules keeps
   * its extents, and a plot switched off stays off.
   * @returns {boolean} whether the plot changed
   */
  growPlotToModules() {
    const cfg = JSON.parse(JSON.stringify(this.currentPlotConfig || getCurrentPlotConfig() || DEFAULT_PLOT_CONFIG));
    if (cfg.enabled === false) return false;
    const fitted = this.fittedPlotAxes();
    const out = fitted ? ['x', 'y', 'z'].filter(k => !fitted.contained[k]) : [];
    if (out.length === 0) return false;
    for (const k of out) cfg[k] = fitted[k];
    setPlotConfig(cfg, true);
    return true;
  }

  /**
   * Shrink (or grow) the plot BB on all three axes as tightly as possible around
   * all visible modules without any module violating the resulting plot BB.
   * Plot extents are kilometres from the origin, each side rounded up to the next whole
   * km that still contains the modules, or, where that would pass the 20 km limit, the 20 km
   * divided at a fraction of a km (PlotBounds.fitAxis).
   */
  fitPlotBBToModules() {
    if (!this.modulesGroup || this.modulesGroup.children.length === 0) return;

    const oldCfg = JSON.parse(JSON.stringify(this.currentPlotConfig || getCurrentPlotConfig() || DEFAULT_PLOT_CONFIG));

    const fitted = this.fittedPlotAxes();
    if (!fitted) return;
    const newCfg = { enabled: true, x: fitted.x, y: fitted.y, z: fitted.z };

    const isDifferent = (
      oldCfg.x.plus !== newCfg.x.plus ||
      oldCfg.x.minus !== newCfg.x.minus ||
      oldCfg.y.plus !== newCfg.y.plus ||
      oldCfg.y.minus !== newCfg.y.minus ||
      oldCfg.z.plus !== newCfg.z.plus ||
      oldCfg.z.minus !== newCfg.z.minus ||
      oldCfg.enabled !== newCfg.enabled
    );

    // Persists globally and for the active blueprint, refreshes pill UI and 3D plot box
    setPlotConfig(newCfg, true);
    this.restoreFullPlanGrid();
    this.updatePlotBoxViolations();

    const totX = newCfg.x.plus + newCfg.x.minus;
    const totY = newCfg.y.plus + newCfg.y.minus;
    const totZ = newCfg.z.plus + newCfg.z.minus;
    const ev = this.lastPointerDownEvent;
    this.showFloatingPlotSize(totX, totY, totZ, ev ? ev.clientX : null, ev ? ev.clientY : null);
    if (this.floatingHudTimeout) clearTimeout(this.floatingHudTimeout);
    this.floatingHudTimeout = setTimeout(() => this.hideFloatingPlotSize(), 1500);

    if (isDifferent && this.onMoveCommitted) {
      this.onMoveCommitted({
        type: 'plot_resize',
        operation: 'diamond_fit',
        description: 'Fit Plot to Blueprint',
        fromConfig: oldCfg,
        toConfig: newCfg,
        timestamp: Date.now()
      });
    }
  }

  onPointerDown(event) {
    this.lastPointerDownEvent = event;
    if (event.shiftKey) this.isShiftDown = true;
    if (event.code === 'ShiftLeft') this.isLeftShiftDown = true;
    if (event.code === 'ShiftRight') this.isRightShiftDown = true;

    // Cancel any running camera transition when clicking
    if (this.cameraTransitionAnimId) {
      cancelAnimationFrame(this.cameraTransitionAnimId);
      this.cameraTransitionAnimId = null;
    }

    // Middle mouse button depressed: initiate marquee selection box
    if (event.button === 1) {
      event.preventDefault();
      this.isMiddleMouseSelecting = true;
      this.middlePointerId = event.pointerId;
      try {
        this.renderer.domElement.setPointerCapture(event.pointerId);
      } catch (_) {}
      this.selectionBoxStart = { x: event.clientX, y: event.clientY };
      this.controls.enabled = false;
      this.initOrShowSelectionBox(event.clientX, event.clientY);
      return;
    }

    // Right-click on center diamond (XYZ handle): shrink plot BB on all three axes tightly around the modules
    if (event.button === 2 && this.isGizmoAttached() && (this.transformControls?.axis === 'XYZ' || this.isPointerOverCenterDiamond(event))) {
      event.preventDefault();
      if (this.transformControls) this.transformControls.dragging = false;
      this._isGizmoDragging = false;
      this.controls.enabled = true;
      this.fitPlotBBToModules();
      return;
    }

    // If clicking center diamond (XYZ handle) on transform gizmo, open center confirmation popup
    if (event.button === 0 && this.isGizmoAttached() && (this.transformControls?.axis === 'XYZ' || this.isPointerOverCenterDiamond(event))) {
      if (this.transformControls) this.transformControls.dragging = false;
      this._isGizmoDragging = false;
      this.controls.enabled = true;
      this.showCenterModulesModal();
      return;
    }

    // If clicking or dragging TransformControls gizmo arrows or rotation rings, do not raycast or change selection!
    const isTransActive = this.transformControls && (this.transformControls.axis !== null || this.transformControls.dragging);
    const isRotActive = this.transformControlsRotate && (this.transformControlsRotate.axis !== null || this.transformControlsRotate.dragging);
    if (isTransActive || isRotActive) {
      if (this.transformControls && this.transformControls.axis === 'XYZ') {
        this.transformControls.dragging = false;
        this._isGizmoDragging = false;
        this.controls.enabled = true;
        this.showCenterModulesModal();
      }
      return;
    }

    // Ensure canvas element acquires focus on user interaction
    if (this.renderer && this.renderer.domElement) {
      this.renderer.domElement.focus();
    }

    // Check if clicked on a BB corner with left click
    if (event.button === 0) {
      const hitCornerDot = this.findPlotCornerNearPointer(event);
      if (hitCornerDot) {
        this.setPlotCornersVisible(true);
        this.startPlotCornerDrag(hitCornerDot, event);
        return;
      }
    }

    // Right-click: right-clicking on a module presents the gizmo
    if (event.button === 2) {
      const hit = this.raycastModuleAtPointer(event);
      if (hit) {
        this.gizmoTargetModuleIndex = hit.moduleIdx;
        this.selectModuleByIndex(hit.moduleIdx, false, true);
        if (this.onModuleSelected) {
          this.onModuleSelected(hit.moduleIdx);
        }
        this.gizmoTargetModuleIndex = null;
      } else {
        this.gizmoTargetModuleIndex = null;
        this.detachGizmo();
      }
      return;
    }

    // Only respond to primary (left) mouse clicks for module selection/deselection
    if (event.button !== 0) {
      return;
    }

    // Module Component mode: left-clicks leave the selection and its BB displays as they are
    if (this.componentsToggledModuleIndex !== null && this.componentsToggledModuleIndex !== undefined) {
      return;
    }

    // Left click: Module selection does NOT present a gizmo
    const hit = this.raycastModuleAtPointer(event);
    if (hit) {
      this.gizmoTargetModuleIndex = null;
      this.selectModuleByIndex(hit.moduleIdx, false, false);
      if (this.onModuleSelected) {
        this.onModuleSelected(hit.moduleIdx);
      }
    } else {
      this.gizmoTargetModuleIndex = null;
      this.deselect();
      if (this.onModuleSelected) {
        this.onModuleSelected(null);
      }
    }
  }

  setPlotCornersVisible(visible) {
    this.arePlotCornersVisible = !!visible;
    if (this.plotCornerHandles) {
      this.plotCornerHandles.forEach(dot => {
        dot.visible = this.arePlotCornersVisible;
      });
    }
  }

  findPlotCornerNearPointer(event) {
    if (!this.plotCornerHandles || this.plotCornerHandles.length === 0) return null;
    // A hidden plot BB (Zones on) has no handles to grab
    if (this.stationPlotGroup && this.stationPlotGroup.visible === false) return null;
    const rect = this.renderer?.domElement?.getBoundingClientRect();
    if (!rect) return null;

    const pointerX = event.clientX;
    const pointerY = event.clientY;

    const tempWorld = new THREE.Vector3();
    const tempScreen = new THREE.Vector3();

    let closestDot = null;
    let minDistanceSq = Infinity;
    const thresholdPixels = 32; // Click tolerance in screen space
    const thresholdSq = thresholdPixels * thresholdPixels;

    for (const dot of this.plotCornerHandles) {
      dot.getWorldPosition(tempWorld);
      tempScreen.copy(tempWorld).project(this.camera);

      // Check if corner is in front of camera (NDC z between -1 and 1)
      if (tempScreen.z > -1 && tempScreen.z < 1) {
        const sx = ((tempScreen.x + 1) / 2) * rect.width + rect.left;
        const sy = ((-tempScreen.y + 1) / 2) * rect.height + rect.top;
        const distSq = (pointerX - sx) * (pointerX - sx) + (pointerY - sy) * (pointerY - sy);

        if (distSq <= thresholdSq && distSq < minDistanceSq) {
          minDistanceSq = distSq;
          closestDot = dot;
        }
      }
    }

    // Fallback 3D ray distance check
    if (!closestDot) {
      let minRayDist = Infinity;
      for (const dot of this.plotCornerHandles) {
        dot.getWorldPosition(tempWorld);
        const rayDist = this.raycaster.ray.distanceToPoint(tempWorld);
        const camDist = this.camera.position.distanceTo(tempWorld);
        const allowedRayDist = Math.max(140, camDist * 0.04);
        if (rayDist <= allowedRayDist && rayDist < minRayDist) {
          minRayDist = rayDist;
          closestDot = dot;
        }
      }
    }

    return closestDot;
  }

  startPlotCornerDrag(dot, event) {
    this.isPlotCornerDragging = true;
    this.controls.enabled = false;
    this.setPlotCornersVisible(true);
    this.plotDragLockedAxis = null;

    this.plotDragDotData = { ...dot.userData };
    const currentCfg = this.currentPlotConfig || getCurrentPlotConfig() || DEFAULT_PLOT_CONFIG;
    this.plotDragStartConfig = JSON.parse(JSON.stringify(currentCfg));
    this.plotDragHasChanged = false;

    const dotWorldPos = new THREE.Vector3();
    dot.getWorldPosition(dotWorldPos);
    this.plotDragStartWorldPos = dotWorldPos.clone();

    const normal = this.camera.getWorldDirection(new THREE.Vector3()).negate();
    this.plotDragPlane = new THREE.Plane().setFromNormalAndCoplanarPoint(normal, dotWorldPos);

    if (this.plotCornerHandles) {
      this.plotCornerHandles.forEach(d => {
        if (d.material) d.material.color.setHex(0xFF0033);
      });
    }
    if (dot.material) {
      dot.material.color.setHex(0xFFFF00);
    }
    if (this.renderer && this.renderer.domElement) {
      this.renderer.domElement.style.cursor = 'grabbing';
    }

    const totX = this.plotDragStartConfig.x.plus + this.plotDragStartConfig.x.minus;
    const totY = this.plotDragStartConfig.y.plus + this.plotDragStartConfig.y.minus;
    const totZ = this.plotDragStartConfig.z.plus + this.plotDragStartConfig.z.minus;
    this.showFloatingPlotSize(totX, totY, totZ, event.clientX, event.clientY);
  }

  onPointerMove(event) {
    if (this.isMiddleMouseSelecting) {
      this.updateSelectionBox(event.clientX, event.clientY);
      return;
    }

    const rect = this.renderer?.domElement?.getBoundingClientRect();
    if (!rect) return;

    const mX = ((event.clientX - rect.left) / rect.width) * 2 - 1;
    const mY = -((event.clientY - rect.top) / rect.height) * 2 + 1;
    this.mouse.x = mX;
    this.mouse.y = mY;
    this.raycaster.setFromCamera(this.mouse, this.camera);

    if (this.isPlotCornerDragging && this.plotDragPlane && this.plotDragStartWorldPos && this.plotDragDotData) {
      const intersectPt = new THREE.Vector3();
      if (!this.raycaster.ray.intersectPlane(this.plotDragPlane, intersectPt)) return;

      const deltaVec = intersectPt.clone().sub(this.plotDragStartWorldPos);
      const { sx, sy, sz } = this.plotDragDotData;

      // 1 unit = 1000m. Change in integer 1 unit increments/decrements.
      let deltaUnitsX = Math.round((sx * deltaVec.x) / 1000);
      let deltaUnitsY = Math.round((sy * deltaVec.y) / 1000);
      let deltaUnitsZ = Math.round((sz * deltaVec.z) / 1000);

      // Once a red dot is moved in a direction, lock the move to affect only that direction until released
      if (!this.plotDragLockedAxis) {
        const absX = Math.abs(deltaVec.x);
        const absY = Math.abs(deltaVec.y);
        const absZ = Math.abs(deltaVec.z);
        const maxDist = Math.max(absX, absY, absZ);

        if (maxDist >= 400 || Math.abs(deltaUnitsX) > 0 || Math.abs(deltaUnitsY) > 0 || Math.abs(deltaUnitsZ) > 0) {
          if (absX >= absY && absX >= absZ) {
            this.plotDragLockedAxis = 'x';
          } else if (absY >= absX && absY >= absZ) {
            this.plotDragLockedAxis = 'y';
          } else {
            this.plotDragLockedAxis = 'z';
          }
        }
      }

      // Constrain sizing strictly to the locked direction
      if (this.plotDragLockedAxis === 'x') {
        deltaUnitsY = 0;
        deltaUnitsZ = 0;
      } else if (this.plotDragLockedAxis === 'y') {
        deltaUnitsX = 0;
        deltaUnitsZ = 0;
      } else if (this.plotDragLockedAxis === 'z') {
        deltaUnitsX = 0;
        deltaUnitsY = 0;
      } else {
        deltaUnitsX = 0;
        deltaUnitsY = 0;
        deltaUnitsZ = 0;
      }

      const cfg = JSON.parse(JSON.stringify(this.plotDragStartConfig));

      const applyAxisDelta = (axisObj, isPositiveSide, delta) => {
        let p = axisObj.plus;
        let m = axisObj.minus;
        if (isPositiveSide) {
          p = Math.max(0, Math.min(20, p + delta));
          if (p + m > 20) {
            m = Math.max(0, 20 - p);
          }
          if (p + m < 1) {
            p = Math.max(p, 1 - m);
          }
        } else {
          m = Math.max(0, Math.min(20, m + delta));
          if (p + m > 20) {
            m = Math.max(0, 20 - m);
          }
          if (p + m < 1) {
            m = Math.max(p, 1 - m);
          }
        }
        return { plus: p, minus: m };
      };

      cfg.x = applyAxisDelta(this.plotDragStartConfig.x, sx === 1, deltaUnitsX);
      cfg.y = applyAxisDelta(this.plotDragStartConfig.y, sy === 1, deltaUnitsY);
      cfg.z = applyAxisDelta(this.plotDragStartConfig.z, sz === -1, deltaUnitsZ);

      const totX = cfg.x.plus + cfg.x.minus;
      const totY = cfg.y.plus + cfg.y.minus;
      const totZ = cfg.z.plus + cfg.z.minus;

      const changed = (
        cfg.x.plus !== this.currentPlotConfig.x.plus ||
        cfg.x.minus !== this.currentPlotConfig.x.minus ||
        cfg.y.plus !== this.currentPlotConfig.y.plus ||
        cfg.y.minus !== this.currentPlotConfig.y.minus ||
        cfg.z.plus !== this.currentPlotConfig.z.plus ||
        cfg.z.minus !== this.currentPlotConfig.z.minus
      );

      if (changed) {
        this.plotDragHasChanged = true;
        this.updatePlotBox(cfg);
        if (this.plotCornerHandles) {
          const activeDot = this.plotCornerHandles.find(d =>
            d.userData.sx === sx && d.userData.sy === sy && d.userData.sz === sz
          );
          if (activeDot && activeDot.material) {
            activeDot.material.color.setHex(0xFFFF00);
          }
        }
      }

      this.showFloatingPlotSize(totX, totY, totZ, event.clientX, event.clientY);
      return;
    }

    if (this.plotCornerHandles && this.plotCornerHandles.length > 0 && !this.isGizmoDragging()) {
      const nearCorner = this.findPlotCornerNearPointer(event);
      if (nearCorner) {
        if (this.renderer && this.renderer.domElement) {
          this.renderer.domElement.style.cursor = 'grab';
        }
        return;
      }
    }

    if (this.renderer && this.renderer.domElement && this.renderer.domElement.style.cursor === 'grab') {
      this.renderer.domElement.style.cursor = 'default';
    }
  }

  onPointerUp(event) {
    if (this.isMiddleMouseSelecting && (event.button === 1 || this.middlePointerId === event.pointerId)) {
      try {
        if (this.middlePointerId !== null) {
          this.renderer.domElement.releasePointerCapture(this.middlePointerId);
        }
      } catch (_) {}
      this.middlePointerId = null;
      this.handleMiddleMouseSelectionEnd(event);
      return;
    }
    if (this.isPlotCornerDragging) {
      this.handlePlotCornerDragEnd(event);
    }
    if (this.isGizmoDragging()) {
      const type = this.gizmoActiveType;
      this._isGizmoDragging = false;
      if (type === 'move') {
        this.handleModuleDragEnd();
      } else if (type === 'rotate') {
        this.handleModuleRotateEnd();
      }
    }
  }

  handlePlotCornerDragEnd(event) {
    this.isPlotCornerDragging = false;
    this.controls.enabled = true;
    this.plotDragLockedAxis = null;
    if (this.renderer && this.renderer.domElement) {
      this.renderer.domElement.style.cursor = 'default';
    }

    // Hide the red dots after release of the corner gizmo
    this.setPlotCornersVisible(false);

    if (this.plotCornerHandles) {
      this.plotCornerHandles.forEach(d => {
        if (d.material) d.material.color.setHex(0xFF0033);
      });
    }

    if (this.plotDragHasChanged) {
      setPlotConfig(this.currentPlotConfig, false);
      if (this.floatingHudTimeout) clearTimeout(this.floatingHudTimeout);
      this.floatingHudTimeout = setTimeout(() => {
        this.hideFloatingPlotSize();
      }, 1500);
    } else {
      this.hideFloatingPlotSize();
    }

    // Perform a FIT function after release of the corner gizmo
    this.fitCameraToStation();
  }

  initOrShowSelectionBox(clientX, clientY) {
    if (!this.selectionBoxEl) {
      this.selectionBoxEl = document.createElement('div');
      this.selectionBoxEl.id = 'viewport-marquee-box';
      this.selectionBoxEl.className = 'viewport-marquee-box';
      this.container.appendChild(this.selectionBoxEl);
    }
    const rect = this.container.getBoundingClientRect();
    const x = clientX - rect.left;
    const y = clientY - rect.top;
    this.selectionBoxEl.style.left = `${x}px`;
    this.selectionBoxEl.style.top = `${y}px`;
    this.selectionBoxEl.style.width = '0px';
    this.selectionBoxEl.style.height = '0px';
    this.selectionBoxEl.style.display = 'block';
  }

  updateSelectionBox(clientX, clientY) {
    if (!this.selectionBoxEl || !this.selectionBoxStart) return;
    const rect = this.container.getBoundingClientRect();
    const startX = this.selectionBoxStart.x - rect.left;
    const startY = this.selectionBoxStart.y - rect.top;
    const curX = clientX - rect.left;
    const curY = clientY - rect.top;

    const left = Math.min(startX, curX);
    const top = Math.min(startY, curY);
    const width = Math.abs(curX - startX);
    const height = Math.abs(curY - startY);

    this.selectionBoxEl.style.left = `${left}px`;
    this.selectionBoxEl.style.top = `${top}px`;
    this.selectionBoxEl.style.width = `${width}px`;
    this.selectionBoxEl.style.height = `${height}px`;
  }

  hideSelectionBox() {
    if (this.selectionBoxEl) {
      this.selectionBoxEl.style.display = 'none';
    }
  }

  handleMiddleMouseSelectionEnd(event) {
    this.isMiddleMouseSelecting = false;
    this.controls.enabled = true;
    this.hideSelectionBox();

    if (!this.selectionBoxStart) return;

    const minX = Math.min(this.selectionBoxStart.x, event.clientX);
    const maxX = Math.max(this.selectionBoxStart.x, event.clientX);
    const minY = Math.min(this.selectionBoxStart.y, event.clientY);
    const maxY = Math.max(this.selectionBoxStart.y, event.clientY);
    this.selectionBoxStart = null;

    // A middle click (no drag) on a snapped module selects its whole snap group for a group move;
    // elsewhere a click below the drag threshold leaves the selection as it is
    if (maxX - minX < 4 && maxY - minY < 4) {
      const hit = this.raycastModuleAtPointer(event);
      const group = hit ? this.getSnapGroupModules(hit.moduleIdx) : [];
      if (group.length > 1) this.selectSnapGroup(group);
      return;
    }

    // Move grid centered
    this.restoreFullPlanGrid();

    const hitModules = this.getModulesInScreenBox(minX, maxX, minY, maxY);
    if (!hitModules || hitModules.length === 0) {
      this.deselect();
      if (this.onModuleSelected) {
        this.onModuleSelected(null);
      }
      return;
    }

    this.selectModulesGroup(hitModules);
  }

  getModulesInScreenBox(minX, maxX, minY, maxY) {
    const hits = [];
    if (!this.camera || !this.modulesGroup || !this.renderer) return hits;

    const rect = this.renderer.domElement.getBoundingClientRect();
    const tempScreen = new THREE.Vector3();

    this.modulesGroup.children.forEach(mod => {
      if (!mod.visible) return;
      if (mod.userData?.macro && this.hiddenMacros?.has(mod.userData.macro)) return;

      let cur = mod.parent;
      let chainVisible = true;
      while (cur && cur !== this.scene) {
        if (cur.visible === false) { chainVisible = false; break; }
        cur = cur.parent;
      }
      if (!chainVisible) return;

      const box = new THREE.Box3().setFromObject(mod);
      if (box.isEmpty()) return;

      const corners = [
        new THREE.Vector3(box.min.x, box.min.y, box.min.z),
        new THREE.Vector3(box.max.x, box.min.y, box.min.z),
        new THREE.Vector3(box.min.x, box.max.y, box.min.z),
        new THREE.Vector3(box.max.x, box.max.y, box.min.z),
        new THREE.Vector3(box.min.x, box.min.y, box.max.z),
        new THREE.Vector3(box.max.x, box.min.y, box.max.z),
        new THREE.Vector3(box.min.x, box.max.y, box.max.z),
        new THREE.Vector3(box.max.x, box.max.y, box.max.z)
      ];

      let anyInFront = false;
      let minModX = Infinity, maxModX = -Infinity;
      let minModY = Infinity, maxModY = -Infinity;

      for (const corner of corners) {
        tempScreen.copy(corner).project(this.camera);
        if (tempScreen.z > -1 && tempScreen.z < 1) {
          anyInFront = true;
          const sx = ((tempScreen.x + 1) / 2) * rect.width + rect.left;
          const sy = ((-tempScreen.y + 1) / 2) * rect.height + rect.top;
          minModX = Math.min(minModX, sx);
          maxModX = Math.max(maxModX, sx);
          minModY = Math.min(minModY, sy);
          maxModY = Math.max(maxModY, sy);
        }
      }

      if (!anyInFront) return;

      const intersects = !(maxModX < minX || minModX > maxX || maxModY < minY || minModY > maxY);
      if (intersects) {
        hits.push(mod);
      }
    });

    return hits;
  }

  selectModulesGroup(modules) {
    this.deselect(false);
    this.clearFilterHighlights();

    if (!modules || modules.length === 0) return;

    if (modules.length === 1) {
      const targetModule = modules[0];
      targetModule.userData.selectedViaMiddleMouse = true;
      const index = targetModule.userData.index;
      this.selectedModules = [targetModule];
      this.selectedModuleIndices = [index];
      this.selectModuleByIndex(index, false, true);
      if (this.onModuleSelected) {
        this.onModuleSelected(index);
      }
      return;
    }

    // Multiple modules selected!
    modules.forEach(m => { m.userData.selectedViaMiddleMouse = true; });
    this.selectedModules = [...modules];
    this.selectedModuleIndices = modules.map(m => m.userData.index);
    this.selectedModuleIndex = modules[0].userData.index;

    // Highlight each module in the selection box with a BoxHelper
    this.multiSelectionHelpers = [];
    modules.forEach(mod => {
      const helper = new THREE.BoxHelper(mod, 0xFFFF00);
      helper.name = `multi_selection_helper_${mod.userData.index}`;
      helper.material = new THREE.LineBasicMaterial({
        color: 0xFFFF00,
        transparent: true,
        opacity: 0.95,
        depthTest: false,
        linewidth: 2
      });
      this.scene.add(helper);
      this.multiSelectionHelpers.push(helper);
    });

    // Compute collective bounding box and center
    const collectiveBox = new THREE.Box3();
    modules.forEach(m => collectiveBox.union(this.getModuleWorldBoundingBox ? (this.getModuleWorldBoundingBox(m) || new THREE.Box3().setFromObject(m)) : new THREE.Box3().setFromObject(m)));
    const collectiveCenter = collectiveBox.getCenter(new THREE.Vector3());

    // Setup multiSelectPivot at collective center
    if (!this.multiSelectPivot) {
      this.multiSelectPivot = new THREE.Group();
      this.multiSelectPivot.name = 'multi_select_pivot';
      this.scene.add(this.multiSelectPivot);
    }
    this.multiSelectPivot.position.copy(collectiveCenter);
    this.multiSelectPivot.userData = {
      isMultiSelectPivot: true,
      dragStartPos: collectiveCenter.clone()
    };
    this.pivotDragStart = collectiveCenter.clone();

    // Record each module's start position
    modules.forEach(m => {
      m.userData.multiDragStartPos = m.position.clone();
    });

    // Attach transform gizmo to multiSelectPivot
    this.attachGizmoToModule(this.multiSelectPivot);

    if (this.onMultiModulesSelected) {
      this.onMultiModulesSelected(this.selectedModuleIndices);
    } else if (this.onModuleSelected) {
      this.onModuleSelected(this.selectedModuleIndex);
    }
  }

  isPointerOverCenterDiamond(event) {
    if (!this.transformControls || !this.transformControls.object || !this.transformControls.visible) return false;
    const targets = [];
    const pickerXYZ = this.transformControls._gizmo?.picker?.['translate']?.['XYZ'];
    const gizmoXYZ = this.transformControls._gizmo?.gizmo?.['translate']?.['XYZ'];
    if (pickerXYZ) targets.push(...pickerXYZ);
    if (gizmoXYZ) targets.push(...gizmoXYZ);
    if (targets.length === 0) return false;

    const rect = this.renderer.domElement.getBoundingClientRect();
    const mX = ((event.clientX - rect.left) / rect.width) * 2 - 1;
    const mY = -((event.clientY - rect.top) / rect.height) * 2 + 1;
    const ray = new THREE.Raycaster();
    ray.setFromCamera({ x: mX, y: mY }, this.camera);
    const hits = ray.intersectObjects(targets, true);
    return hits.length > 0;
  }

  showCenterModulesModal() {
    let targetModules = [];
    if (this.selectedModules && this.selectedModules.length > 0) {
      targetModules = this.selectedModules;
    } else if (this.selectedModuleIndex !== null) {
      const mod = this.modulesGroup.children.find(m => m.userData?.index === this.selectedModuleIndex);
      if (mod) targetModules = [mod];
    }

    if (targetModules.length === 0) return;

    const modBox = new THREE.Box3();
    targetModules.forEach(m => modBox.union(new THREE.Box3().setFromObject(m)));
    const curCenter = modBox.getCenter(new THREE.Vector3());

    const plotBb = getPlotBoundingBox(this.currentPlotConfig);
    const targetCenter = new THREE.Vector3(plotBb.centerX, plotBb.centerY, plotBb.centerZ);

    const delta = new THREE.Vector3().subVectors(targetCenter, curCenter);
    delta.x = Math.round(delta.x);
    delta.y = Math.round(delta.y);
    delta.z = Math.round(delta.z);

    const modal = document.getElementById('center-modules-modal');
    const modCountEl = document.getElementById('center-modal-mod-count');
    const curCenterEl = document.getElementById('center-modal-cur-center');
    const targetCenterEl = document.getElementById('center-modal-target-center');
    const descEl = document.getElementById('center-modal-desc');

    if (modCountEl) modCountEl.textContent = `${targetModules.length} module${targetModules.length > 1 ? 's' : ''}`;
    if (curCenterEl) curCenterEl.textContent = `X: ${Math.round(curCenter.x)}m, Y: ${Math.round(curCenter.y)}m, Z: ${Math.round(-curCenter.z)}m`;
    if (targetCenterEl) targetCenterEl.textContent = `X: ${Math.round(targetCenter.x)}m, Y: ${Math.round(targetCenter.y)}m, Z: ${Math.round(-targetCenter.z)}m`;
    if (descEl) {
      descEl.textContent = targetModules.length > 1
        ? `Center all ${targetModules.length} selected modules within the Plot Bounding Box? (Offset: ΔX ${delta.x}m, ΔY ${delta.y}m, ΔZ ${-delta.z}m)`
        : `Center selected module within the Plot Bounding Box? (Offset: ΔX ${delta.x}m, ΔY ${delta.y}m, ΔZ ${-delta.z}m)`;
    }

    this.pendingCenterAction = () => {
      this.centerModulesToPlotBB(targetModules, delta);
    };

    const fefbWrap = document.getElementById('center-modal-fefb-wrap');
    if (fefbWrap) {
      if (targetModules.length === 1) {
        fefbWrap.style.display = 'block';
        this.pendingSingleModule = targetModules[0];
      } else {
        fefbWrap.style.display = 'none';
        this.pendingSingleModule = null;
      }
    }

    if (modal) {
      modal.classList.add('active');
    }
  }

  executePendingCenterAction() {
    if (typeof this.pendingCenterAction === 'function') {
      this.pendingCenterAction();
      this.pendingCenterAction = null;
    }
  }

  centerModulesToPlotBB(targetModules, delta) {
    if (!targetModules || targetModules.length === 0) return;

    const moves = [];

    targetModules.forEach(mod => {
      const modIndex = mod.userData.index;
      const fromPos = {
        x: Math.round(mod.position.x),
        y: Math.round(mod.position.y),
        z: Math.round(-mod.position.z)
      };

      mod.position.add(delta);
      mod.position.x = Math.round(mod.position.x);
      mod.position.y = Math.round(mod.position.y);
      mod.position.z = Math.round(mod.position.z);
      mod.updateMatrixWorld(true);

      const toPos = {
        x: Math.round(mod.position.x),
        y: Math.round(mod.position.y),
        z: Math.round(-mod.position.z)
      };

      const planMod = this.currentPlan?.modules?.find(m => m.index === modIndex);
      if (planMod) {
        planMod.position = { ...toPos };
      }

      if (this.onModuleMoved) {
        this.onModuleMoved(modIndex, toPos, true);
      }

      moves.push({
        moduleIndex: modIndex,
        macro: mod.userData.macro,
        from: fromPos,
        to: toPos
      });

      if (mod.userData.multiDragStartPos) {
        mod.userData.multiDragStartPos = mod.position.clone();
      }
    });

    if (moves.length > 0 && this.onMoveCommitted) {
      if (moves.length === 1) {
        this.onMoveCommitted({
          type: 'move',
          operation: 'diamond_center',
          ...moves[0],
          delta: {
            dx: moves[0].to.x - moves[0].from.x,
            dy: moves[0].to.y - moves[0].from.y,
            dz: moves[0].to.z - moves[0].from.z
          },
          timestamp: Date.now()
        });
      } else {
        this.onMoveCommitted({
          type: 'group_move',
          operation: 'diamond_center',
          moves: moves,
          timestamp: Date.now()
        });
      }
    }
    this.restoreFullPlanGrid();

    if (this.multiSelectPivot) {
      this.multiSelectPivot.position.add(delta);
      if (this.multiSelectPivot.userData) {
        this.multiSelectPivot.userData.dragStartPos = this.multiSelectPivot.position.clone();
      }
      this.pivotDragStart = this.multiSelectPivot.position.clone();
    }

    if (this.selectionHelper) {
      this.selectionHelper.update();
    }
    if (this.multiSelectionHelpers) {
      this.multiSelectionHelpers.forEach(h => h.update());
    }
    if (this.dimensionOverlayGroup && this.selectedModuleIndex !== null) {
      const selectedModule = this.modulesGroup.children.find(child => child.userData.index === this.selectedModuleIndex);
      if (selectedModule) {
        this.buildDimensionOverlay(selectedModule);
      }
    }

    this.updatePlotBoxViolations();
    this.renderScene();
  }

  /**
   * Returns whether Left-Shift is currently depressed.
   */
  isLeftShiftActive(event = null) {
    if (this.isLeftShiftDown) return true;
    if (event && event.code === 'ShiftLeft') return true;
    if (event && event.shiftKey && !this.isRightShiftDown) return true;
    return !!(this.isShiftDown && !this.isRightShiftDown);
  }

  /** Turns the translation gizmo's Z arrow so that its shaft, like X's and Y's, is on the + side: the blueprint's +Z, the scene's -Z. */
  pointGizmoZForward(tc) {
    for (const child of tc?._gizmo?.gizmo?.translate?.children || []) {
      if (child.name === 'Z') child.geometry.rotateY(Math.PI);
    }
  }

  /**
   * Determine which of the six directional axes (+X, -X, +Y, -Y, +Z, -Z)
   * was clicked/selected on the translation gizmo. Z is the blueprint's: +Z is the scene's -Z.
   */
  getGizmoSelectedDirection(event = null) {
    if (!this.transformControls || !this.transformControls.object) return null;
    const axis = this.transformControls.axis;
    if (axis !== 'X' && axis !== 'Y' && axis !== 'Z') return null;

    if (event && this.renderer && this.renderer.domElement) {
      const handles = this.transformControls._gizmo;
      const targets = [handles?.picker?.translate, handles?.gizmo?.translate]
        .flatMap(group => group?.children || []).filter(child => child.name === axis);

      if (targets.length > 0) {
        const rect = this.renderer.domElement.getBoundingClientRect();
        const mX = ((event.clientX - rect.left) / rect.width) * 2 - 1;
        const mY = -((event.clientY - rect.top) / rect.height) * 2 + 1;
        const ray = new THREE.Raycaster();
        ray.setFromCamera({ x: mX, y: mY }, this.camera);
        const hits = ray.intersectObjects(targets, false);
        if (hits.length > 0) {
          // (where the gizmo is drawn, which may be away from the module's origin: gizmoWorldOffset)
          const gizmoPos = this.transformControls.object.getWorldPosition(new THREE.Vector3());
          if (this.gizmoWorldOffset) gizmoPos.add(this.gizmoWorldOffset);
          return this.getDragDirectionFromDelta(axis, hits[0].point.sub(gizmoPos)) || `+${axis}`;
        }
      }
    }

    return `+${axis}`;
  }

  /**
   * Determine movement direction (+axis or -axis) from a translation delta vector (scene). Z is the
   * blueprint's: +Z is the scene's -Z.
   */
  getDragDirectionFromDelta(axis, delta) {
    if (!delta) return null;
    const EPS = 0.001;
    if (axis === 'X') {
      if (Math.abs(delta.x) > EPS) return delta.x > 0 ? '+X' : '-X';
    } else if (axis === 'Y') {
      if (Math.abs(delta.y) > EPS) return delta.y > 0 ? '+Y' : '-Y';
    } else if (axis === 'Z') {
      if (Math.abs(delta.z) > EPS) return delta.z < 0 ? '+Z' : '-Z';
    }
    return null;
  }

  /**
   * Move selected module(s) as close as possible to the plot BB without violating
   * in the specified direction (+X, -X, +Y, -Y, +Z, -Z), Z being the blueprint's.
   */
  moveModulesFlushToPlotBBAxis(direction, commitUndo = false) {
    if (!direction) return null;

    let targetModules = [];
    if (this.selectedModules && this.selectedModules.length > 0) {
      targetModules = this.selectedModules;
    } else if (this.transformControls?.object && this.transformControls.object !== this.multiSelectPivot) {
      targetModules = [this.transformControls.object];
    } else if (this.selectedModuleIndex !== null) {
      const mod = this.modulesGroup?.children?.find(m => m.userData?.index === this.selectedModuleIndex);
      if (mod) targetModules = [mod];
    }

    if (targetModules.length === 0) return null;

    // Use dragStartCollectiveBox if available, otherwise compute current bounds
    let baseBox = this.dragStartCollectiveBox;
    if (!baseBox || baseBox.isEmpty()) {
      baseBox = new THREE.Box3();
      targetModules.forEach(mod => {
        const b = this.getModuleWorldBoundingBox(mod);
        if (b && !b.isEmpty()) {
          baseBox.union(b);
        } else {
          baseBox.union(new THREE.Box3().setFromObject(mod));
        }
      });
      this.dragStartCollectiveBox = baseBox.clone();
    }

    if (baseBox.isEmpty()) return null;

    const plotBb = getPlotBoundingBox(this.currentPlotConfig);
    const totalOffset = new THREE.Vector3(0, 0, 0);

    if (direction === '+X') {
      totalOffset.x = Math.round(plotBb.maxX - baseBox.max.x);
    } else if (direction === '-X') {
      totalOffset.x = Math.round(plotBb.minX - baseBox.min.x);
    } else if (direction === '+Y') {
      totalOffset.y = Math.round(plotBb.maxY - baseBox.max.y);
    } else if (direction === '-Y') {
      totalOffset.y = Math.round(plotBb.minY - baseBox.min.y);
    } else if (direction === '+Z') {
      totalOffset.z = Math.round(plotBb.minZ - baseBox.min.z);
    } else if (direction === '-Z') {
      totalOffset.z = Math.round(plotBb.maxZ - baseBox.max.z);
    }

    // Apply offset relative to each module's start position
    const moves = [];
    targetModules.forEach(mod => {
      const modIndex = mod.userData.index;
      const startPos = mod.userData.multiDragStartPos || mod.position.clone();
      const fromPos = {
        x: Math.round(startPos.x),
        y: Math.round(startPos.y),
        z: Math.round(-startPos.z)
      };

      const newPos = startPos.clone().add(totalOffset);
      newPos.x = Math.round(newPos.x);
      newPos.y = Math.round(newPos.y);
      newPos.z = Math.round(newPos.z);

      mod.position.copy(newPos);
      mod.updateMatrixWorld(true);

      const toPos = {
        x: Math.round(mod.position.x),
        y: Math.round(mod.position.y),
        z: Math.round(-mod.position.z)
      };

      const planMod = this.currentPlan?.modules?.find(m => m.index === modIndex);
      if (planMod) {
        planMod.position = { ...toPos };
      }

      if (this.onModuleMoved) {
        this.onModuleMoved(modIndex, toPos, true);
      }

      moves.push({
        moduleIndex: modIndex,
        macro: mod.userData.macro,
        from: fromPos,
        to: toPos
      });
    });

    if (this.multiSelectPivot) {
      const startPivot = this.multiSelectPivot.userData?.dragStartPos || this.pivotDragStart || this.multiSelectPivot.position.clone();
      this.multiSelectPivot.position.copy(startPivot).add(totalOffset);
      this.multiSelectPivot.position.x = Math.round(this.multiSelectPivot.position.x);
      this.multiSelectPivot.position.y = Math.round(this.multiSelectPivot.position.y);
      this.multiSelectPivot.position.z = Math.round(this.multiSelectPivot.position.z);
    }

    if (this.selectionHelper) {
      this.selectionHelper.update();
    }
    if (this.multiSelectionHelpers) {
      this.multiSelectionHelpers.forEach(h => h.update());
    }
    if (this.dimensionOverlayGroup && this.selectedModuleIndex !== null) {
      const selMod = this.modulesGroup?.children?.find(child => child.userData?.index === this.selectedModuleIndex);
      if (selMod) {
        this.buildDimensionOverlay(selMod);
      }
    }

    this.updatePlotBoxViolations();

    if (commitUndo && moves.length > 0 && this.onMoveCommitted) {
      if (moves.length === 1) {
        this.onMoveCommitted({
          type: 'move',
          ...moves[0],
          delta: {
            dx: moves[0].to.x - moves[0].from.x,
            dy: moves[0].to.y - moves[0].from.y,
            dz: moves[0].to.z - moves[0].from.z
          },
          timestamp: Date.now()
        });
      } else {
        this.onMoveCommitted({
          type: 'group_move',
          moves: moves,
          timestamp: Date.now()
        });
      }
    }

    return totalOffset;
  }

  showFloatingPlotSize(totalX, totalY, totalZ, clientX = null, clientY = null) {
    let hud = document.getElementById('floating-plot-size-hud');
    if (!hud) {
      hud = document.createElement('div');
      hud.id = 'floating-plot-size-hud';
      hud.className = 'floating-plot-size-hud';
      document.body.appendChild(hud);
    }

    if (this.floatingHudTimeout) {
      clearTimeout(this.floatingHudTimeout);
      this.floatingHudTimeout = null;
    }

    hud.textContent = `X: ${Math.round(totalX)}, Y: ${Math.round(totalY)}, Z: ${Math.round(totalZ)}`;
    hud.style.display = 'block';
    hud.classList.remove('hidden');

    if (clientX !== null && clientY !== null) {
      const pad = 20;
      const x = Math.min(window.innerWidth - 180, Math.max(pad, clientX + 16));
      const y = Math.max(pad, clientY - 38);
      hud.style.left = `${x}px`;
      hud.style.top = `${y}px`;
      hud.style.transform = 'none';
    } else {
      hud.style.left = '50%';
      hud.style.top = '70px';
      hud.style.transform = 'translateX(-50%)';
    }
  }

  hideFloatingPlotSize() {
    const hud = document.getElementById('floating-plot-size-hud');
    if (hud) {
      hud.classList.add('hidden');
      setTimeout(() => {
        if (hud.classList.contains('hidden')) {
          hud.style.display = 'none';
        }
      }, 250);
    }
  }

  updateAnimatedParts(time, delta = 0.016) {
    if (!this.animatedParts || this.animatedParts.length === 0) return;
    for (const part of this.animatedParts) {
      if (part.object && part.update) {
        let modIdx = part.moduleIndex;
        if (modIdx === undefined && part.object) {
          let curr = part.object;
          while (curr && modIdx === undefined) {
            if (curr.userData && (curr.userData.moduleIndex !== undefined || curr.userData.index !== undefined)) {
              modIdx = curr.userData.moduleIndex !== undefined ? curr.userData.moduleIndex : curr.userData.index;
              break;
            }
            curr = curr.parent;
          }
        }
        if (modIdx !== undefined && typeof this.shouldAnimateModule === 'function' && !this.shouldAnimateModule(modIdx)) {
          continue;
        }
        if (modIdx !== undefined && this.haltedModuleAnimations && this.haltedModuleAnimations.has(modIdx)) {
          continue;
        }
        if (part.object && part.object.userData && part.object.userData.manualBillboardState) {
          continue;
        }
        part.update(time, delta);
      }
    }
  }

  animate() {
    this.animationFrameId = requestAnimationFrame(this.animate.bind(this));

    const delta = this.clock.getDelta();
    const time = this.clock.getElapsedTime();

    // 1. Animate UV texture offsets (e.g. water flow in wheat module)
    if (this.animatedTextures && this.animatedTextures.length > 0) {
      for (const item of this.animatedTextures) {
        if (item.texture) {
          if (item.moduleIndex !== undefined && typeof this.shouldAnimateModule === 'function' && !this.shouldAnimateModule(item.moduleIndex)) {
            continue;
          }
          if (item.moduleIndex !== undefined && this.haltedModuleAnimations && this.haltedModuleAnimations.has(item.moduleIndex)) {
            continue;
          }
          // Keyframed X4 UV animation from the component file (e.g. anim_arrows toggling atlas cells)
          if (item.uvTracks) {
            applyUvTrack(item.texture, item.uvTracks, item.loopFrames, time);
            continue;
          }
          item.texture.offset.x = (item.texture.offset.x + (item.speedX || 0) * delta) % 1.0;
          if (item.speedY) {
            item.texture.offset.y = (item.texture.offset.y + item.speedY * delta) % 1.0;
          }
        }
      }
    }

    // 2. Animate mechanical module parts (crane traversing over crop beds, vents, etc.)
    this.updateAnimatedParts(time, delta);

    // 1. Run animations inside procedural meshes (rotating rings, solar panels, etc.) - Stopped as requested
    /*
    this.modulesGroup.children.forEach(child => {
      if (child.visible && child.userData.update) {
        child.userData.update(time);
      }
    });
    */

    // 2. Pulse the selection helper outline so it stands out
    if (this.selectionHelper) {
      const helperMat = this.selectionHelper.material;
      if (helperMat) {
        if (!this.pulseVal) this.pulseVal = 0.5;
        if (!this.pulseDir) this.pulseDir = 1.0;

        this.pulseVal += 0.015 * this.pulseDir;
        if (this.pulseVal > 0.95 || this.pulseVal < 0.4) {
          this.pulseDir *= -1;
        }
        helperMat.opacity = this.pulseVal;
        const isOverlapping = !!this.selectionHelper.userData?.isOverlapping;
        const isOutside = !!this.selectionHelper.userData?.isOutsidePlot;
        helperMat.color.setHex(isOverlapping || isOutside ? 0xFF1133 : 0xFFFF00);
      }
      this.selectionHelper.update();
    }


    // 3. Dynamically scale snap point red dots with zoom / camera distance
    if (this.showSnapPoints && this.snapDots.length > 0) {
      const camPos = this.camera.position;
      const tempVec = new THREE.Vector3();
      for (let i = 0; i < this.snapDots.length; i++) {
        const dot = this.snapDots[i];
        if (dot.parent && dot.parent.visible && dot.parent.parent && dot.parent.parent.visible) {
          dot.getWorldPosition(tempVec);
          const dist = camPos.distanceTo(tempVec);
          const scale = Math.max(2.5, dist * 0.0075);
          dot.scale.set(scale, scale, scale);
        }
      }
    }

    // 3.1 Dynamically scale plot corner red dots with zoom / camera distance
    if (this.plotCornerHandles && this.plotCornerHandles.length > 0) {
      const camPos = this.camera.position;
      const tempVec = new THREE.Vector3();
      for (let i = 0; i < this.plotCornerHandles.length; i++) {
        const dot = this.plotCornerHandles[i];
        if (dot.parent && dot.parent.visible) {
          dot.getWorldPosition(tempVec);
          const dist = camPos.distanceTo(tempVec);
          const scale = Math.max(100, dist * 0.016);
          dot.scale.set(scale, scale, scale);
        }
      }
    }

    // 4. Update highlight helpers
    if (this.highlightHelpers) {
      this.highlightHelpers.forEach(helper => helper.update());
    }

    // 5. Update controls (Orbit damping, auto-rotation)
    this.controls.update();

    if (this.isGizmoAttached() && this._isZooming) {
      this.ensureActiveGizmoVisible({ isZooming: true });
    }

    // 6. Render Scene (with smooth bloom blur on FX glowing lights)
    this.renderScene();
  }

  setGhostMode(enabled) {
    this.ghostMode = !!enabled;
    this.modulesGroup.traverse(child => {
      if (child.isMesh && child.material && !isTextureOrEffectMesh(child)) {
        const mats = Array.isArray(child.material) ? child.material : [child.material];
        mats.forEach(mat => {
          mat.transparent = this.ghostMode;
          mat.opacity = this.ghostMode ? 0.35 : 1.0;
          mat.depthWrite = !this.ghostMode;
        });
      }
    });
  }

  /**
   * The Actionable Decorators, processed in the order the panel shows them (getDecoratorSteps), each
   * on the result of the ones above it:
   * - Layers: the order the kinds of module are placed in. With a pattern layout below it, the kinds
   *   it lists are stacked in it, the first at the bottom, and the pattern arranges only the others,
   *   on top; a pattern above it arranges them all. Without a pattern, category clusters.
   * - Alignment Anchor: moves the station to the anchor as one piece, as it stands or as the Layers or
   *   the pattern above it lay it out (anchorStation). It never rearranges the modules.
   * - A pattern layout (Radial Pattern, Row Pattern, Spinal Tap): lays the station out in the middle
   *   of the plot, replacing whatever placement is above it.
   * - Cross Spine and Add Structures: once all of these are done, wherever its card is, adds crosses that join the
   *   modules where they then stand (addStructures). Cross Spine moves those that do not line up with it to its
   *   arms, and they go back when it is taken out.
   * A placement that a later decorator replaces is not worked out. Nothing in Blueprint mode, and
   * without decorators every module stays where it is (only crosses a layout added leave).
   * With Docks in the Layers, wherever that card is, the docks are placed before all of these, by
   * their own settings, and none of these moves them (placeDocksFirst). With Cross Spine and only Docks in
   * the Layers, without a pattern, the docks and piers are all that is placed (docksAlone).
   */
  processDecorators(steps = getDecoratorSteps()) {
    // (the station is arranged and measured without the added crosses; they go in anew at the end)
    this.removeAddedCrosses();
    if (isBlueprintModeActive() || !this.modulesGroup || this.modulesGroup.children.length === 0) return;
    if (steps.length === 0) {
      this.heldDocks = null;
      this.updatePlotBoxViolations();
      return;
    }
    let placing = null, moveTo = null;
    for (const step of steps) {
      if (isPatternDecorator(step.decoratorId)) { placing = 'pattern'; moveTo = null; }
      else if (step.decoratorId === 'alignment-anchor') moveTo = step;
      else if (step.decoratorId === 'layers') placing ||= 'clusters';
      else if (step.decoratorId !== 'order-of-layout' && !isStructureDecorator(step.decoratorId)) {
        this.applyDisplayPlacementBehavior(step.decoratorId, step.key, step.name);
      }
    }
    console.log(`[StationViewer] Processing decorators in order: ${steps.map(s => s.name).join(' > ')}`);

    if (!this.docksAlone(steps)) this.docksStood = null;
    // A pattern layout turned the modules; the clusters start from the blueprint's rotations
    if (this.lastLayoutArgs?.key === 'pattern' && placing === 'clusters' && !this.docksAlone(steps)) this.restoreBlueprintRotations();
    if (placing === 'pattern') this.applyLayoutBehavior('pattern', 'Station Pattern');
    else if (this.docksAlone(steps)) {
      const docks = this.modulesGroup.children.filter(m => m.userData?.macro && isDockOrPierModule(m));
      if (!docks.every(m => this.docksStood?.has(m))) this.docksStood = new Map(docks.map(m => [m, { position: m.position.clone(), quaternion: m.quaternion.clone() }]));
      this.placeDocksFirst('', true);
    }
    else if (placing) this.applyLayoutBehavior('clusters', 'Category Clusters');
    else this.heldDocks = null;
    if (moveTo) this.anchorStation(moveTo.key);
    if (this.wantsAddedCrosses()) this.addStructures();
    this.updatePlotBoxViolations();
  }

  /** Whether the Layers only place the docks and piers, every other module left where it is: with Cross Spine, when they list nothing but Docks. */
  docksAlone(steps = getDecoratorSteps()) {
    const layers = steps.find(s => s.decoratorId === 'layers');
    return !!layers && isDocks1Present() && steps.some(s => s.decoratorId === CROSS_SPINE) && !steps.some(s => isPatternDecorator(s.decoratorId)) &&
      layers.elements.every(e => /dock/i.test(e.category || e.elementName || ''));
  }

  /**
   * Moves the whole station, as it stands, to an Alignment Anchor: Ground Floor: down to the plot's
   * floor; Origin: its middle to (0, 0, 0); Bounding Center and Compact Core: its middle to the
   * plot's; X-Reflection: to the plot's -X side. Never past the plot's walls. Docks placed first stay
   * where they are, and the rest goes only as far as it is clear of them and their lanes.
   * @param {string} anchorKey the anchor element's behaviorKey
   */
  anchorStation(anchorKey) {
    const modules = this.movableModules();
    if (!modules.length) return;
    const pb = getPlotBoundingBox(this.currentPlotConfig || getCurrentPlotConfig());
    const boxes = modules.map(m => this.getModuleWorldBoundingBox(m));
    const key = (anchorKey || '').toLowerCase();
    const move = { x: 0, y: 0, z: 0 };
    for (const [axis, lo, hi, middle] of [['x', pb.minX, pb.maxX, pb.centerX], ['y', pb.minY, pb.maxY, pb.centerY], ['z', pb.minZ, pb.maxZ, pb.centerZ]]) {
      const min = Math.min(...boxes.map(b => b.min[axis])), max = Math.max(...boxes.map(b => b.max[axis]));
      if (key.includes('origin')) move[axis] = -(min + max) / 2;
      else if (key.includes('center') || key.includes('compact')) move[axis] = middle - (min + max) / 2;
      else if ((key.includes('ground') && axis === 'y') || (key.includes('mirror') && axis === 'x')) move[axis] = lo - min;
      move[axis] = Math.max(lo - min, Math.min(hi - max, move[axis]));
    }
    const docks = this.heldDocksSpace(pb);
    if (docks.length) {
      const at = { x: 0, y: 0, z: 0 };
      const meets = (d) => boxes.filter(b => docks.some(o => ['x', 'y', 'z'].every(k => Math.min(b.max[k] + d[k], o.max[k]) - Math.max(b.min[k] + d[k], o.min[k]) > 0.5))).length;
      const now = meets(at);
      for (const axis of ['y', 'x', 'z']) {
        let part = 1;
        while (part > 0 && meets({ ...at, [axis]: move[axis] * part }) > now) part = Math.max(0, part - 0.02);
        at[axis] = move[axis] * part;
      }
      Object.assign(move, at);
    }
    for (const m of modules) {
      m.position.set(m.position.x + move.x, m.position.y + move.y, m.position.z + move.z);
      m.updateMatrixWorld(true);
    }
    this.updatePlotBoxViolations();
  }

  /** Every module turned as in the blueprint (its position kept). */
  restoreBlueprintRotations() {
    for (const m of this.modulesGroup.children) {
      const r = m.userData?.originalRotation;
      if (r) m.rotation.copy(computeModuleGroupRotation(r.yaw, r.pitch, r.roll));
    }
  }

  applyDisplayPlacementBehavior(valueId, behaviorKey, behaviorValue, activeEntries = null) {
    if (!this.modulesGroup || this.modulesGroup.children.length === 0) return;

    console.log(`[StationViewer] Applying display & placement behavior: ${valueId} -> ${behaviorValue} (${behaviorKey})`);

    const key = (behaviorKey || '').toLowerCase();
    const val = (behaviorValue || '').toLowerCase();

    switch (valueId) {
      case 'order-of-layout':
        this.applyOrderOfLayoutBehavior(key, val);
        break;
      case 'layers':
        this.applyLayersBehavior(key, val, activeEntries);
        break;
      case 'alignment-anchor':
        this.processDecorators();
        break;
      case 'display-shading':
        this.applyShadingBehavior(key, val);
        break;
      case 'station-pattern':
      case 'row-pattern':
      case 'spinal-tap':
        this.applyLayoutBehavior('pattern', 'Station Pattern');
        break;
      case 'cross-spine':
      case 'missing-crosses':
        this.processDecorators();
        break;
      default:
        this.applyCustomDisplayBehavior(valueId, key, val);
        break;
    }
  }

  applyOrderOfLayoutBehavior(key, name) {
    if (key.includes('blueprint') || name.includes('blueprint')) {
      this.applyLayoutBehavior('blueprint', 'Blueprint');
      return;
    }
    if (getDecoratorSteps().length === 0) return;
    if (this.lastLayoutArgs && !this.lastLayoutArgs.key.includes('blueprint')) {
      this.applyLayoutBehavior(this.lastLayoutArgs.key, this.lastLayoutArgs.name);
    } else {
      this.applyLayoutBehavior('clusters', 'Category Clusters');
    }
  }

  applyLayoutBehavior(key, name) {
    this.placeDocksFirst((key || '').toLowerCase());
    this.placeLayout(key, name);
    // Any placement (not plain Blueprint, which clears lastLayoutArgs) keeps the pier zones clear
    if (this.lastLayoutArgs) this.settlePierZonesAfterLayout();
    this.keepHeldDocks();
  }

  /**
   * With Docks in the Layers: places the docks, from where the blueprint has them, by the Docks layer's
   * own settings (Vertical, Perimeter), as if the station had nothing else, each pier with its mount.
   * They are then held (heldDocks): whatever other decorators there are arrange the other modules
   * around them. The same docks and settings always give the same places. Without Docks there, or in
   * Blueprint mode, no docks are held.
   * @param {string} [layoutKey] the layout that follows
   * @param {boolean} [alone] only the docks and piers: the mounts stay with the other modules
   */
  placeDocksFirst(layoutKey = '', alone = false) {
    this.heldDocks = null;
    if (isBlueprintModeActive() || layoutKey.includes('blueprint') || !isDocks1Present()) return;
    const modules = this.modulesGroup?.children || [];
    const docks = modules.filter(m => m.userData?.macro && isDockOrPierModule(m));
    if (!docks.length) return;
    const mounts = new Map();
    for (const pier of alone ? [] : docks.filter(isPierModule)) {
      const mount = modules.find(m => !mounts.has(m) && !docks.includes(m) && followsPier(m, pier, this));
      if (mount) mounts.set(mount, pier);
    }
    const all = [...docks, ...mounts.keys()];
    for (const m of all) {
      const { originalPosition: p, originalRotation: r } = m.userData;
      if (p) m.position.copy(p);
      if (r) m.rotation.copy(computeModuleGroupRotation(r.yaw, r.pitch, r.roll));
      m.updateMatrixWorld(true);
    }
    // The docks' placements work on a viewer's modules: this viewer, with only these
    const only = Object.create(this, {
      modulesGroup: { value: { children: all, updateMatrixWorld() {} } },
      updatePlotBoxViolations: { value() {} },
      renderScene: { value() {} }
    });
    const perimeter = getDocksPerimeterSelections();
    if (perimeter.size > 0) applyDocksPerimeterPlacement(perimeter, only);
    else applyDocksVerticalOrientation(getDocksVerticalOrientation(), only);
    // (a mount that did not come with its pier is one of the others)
    const onPier = (m) => {
      const a = this.getModuleWorldBoundingBox(m), b = this.getModuleWorldBoundingBox(mounts.get(m));
      return ['x', 'y', 'z'].every(k => a.min[k] - b.max[k] < 200 && b.min[k] - a.max[k] < 200);
    };
    this.heldDocks = new Map(all.filter(m => !mounts.has(m) || onPier(m)).map(m => [m, { position: m.position.clone(), quaternion: m.quaternion.clone() }]));
  }

  /** The modules a decorator may place: all but the docks placed first. */
  movableModules() {
    return this.modulesGroup.children.filter(m => !this.heldDocks?.has(m));
  }

  /** The space of the docks placed first, as boxes: their own, and their piers' lanes out of the plot. */
  heldDocksSpace(pb) {
    return [...(this.heldDocks?.keys() || [])].filter(m => m.visible !== false)
      .flatMap(m => [this.getModuleWorldBoundingBox(m), ...(isPierModule(m) ? getPierProngCorridors(m, pb, this) : [])]);
  }

  /** Every dock placed first exactly where it was placed. */
  keepHeldDocks() {
    for (const [m, at] of this.heldDocks || []) {
      m.position.copy(at.position);
      m.quaternion.copy(at.quaternion);
      m.updateMatrixWorld(true);
    }
  }

  /**
   * After a Layout placement moved the modules: piers' lanes out of the plot through the nearest wall
   * (tilted piers levelled), every module's own BB inside the plot, then the docks settled among
   * themselves and the remaining modules placed one at a time around them, each checked against the
   * docks, every pier's exclusion zones and the modules placed before it (placeModulesAroundDocks).
   * A final clearPierProngCorridors pass leaves no module or pier in any pier's exclusion zones. The
   * docks layouts end the same way. With Docks Perimeter options checked (Stacked, Spread, Lanes)
   * the docks' Perimeter placement is applied instead, so a layout keeps e.g. the stacked piers.
   */
  settlePierZonesAfterLayout() {
    const modules = this.modulesGroup?.children;
    if (!modules || modules.length === 0) return;
    // With Perimeter options checked (e.g. Stacked), the docks go back to the perimeter after the
    // layout; that placement settles the other modules around them and clears the pier zones itself
    // Docks follow the Docks-1 Orientation: the Perimeter placement when an option is checked, else
    // the Vertical level; either one settles the other modules around them and clears the zones
    // The Station Pattern layout places the piers itself (at its spoke ends, turned as in the
    // blueprint): only the pier zones are cleared and the mounts carried
    if (this.lastLayoutArgs?.key === 'pattern') {
      const pb = getPlotBoundingBox(this.currentPlotConfig || getCurrentPlotConfig());
      for (const m of modules) if (m.userData) delete m.userData.perimeterStacked;
      const isFixed = (m) => !!this.heldDocks?.has(m);
      clearPierProngCorridors(modules, pb, this, { isFixed });
      // (docks placed first have theirs)
      if (!this.heldDocks) this.carryPierMounts();
      this.updatePlotBoxViolations();
      return;
    }
    if (this.heldDocks) {
      // The docks are placed: the others around them, out of the pier zones
      const pb = getPlotBoundingBox(this.currentPlotConfig || getCurrentPlotConfig());
      const isFixed = (m) => this.heldDocks.has(m);
      keepModulesInsidePlot(this.movableModules(), pb, this);
      placeModulesAroundDocks(modules, pb, this, { isFixed });
      clearPierProngCorridors(modules, pb, this, { isFixed });
      // (those place around docks: what is on a mount that came with its pier makes way too)
      const mounts = [...this.heldDocks.keys()].filter(m => !isDockOrPierModule(m)).map(m => this.getModuleWorldBoundingBox(m));
      const known = new Map();
      for (const m of mounts.length ? this.movableModules() : []) {
        const b = this.getModuleWorldBoundingBox(m);
        if (m.visible !== false && mounts.some(o => ['x', 'y', 'z'].every(k => Math.min(b.max[k], o.max[k]) - Math.max(b.min[k], o.min[k]) > 0.5))) moveModulesClear([m], modules, pb, this, { gap: 15, known });
      }
      this.updatePlotBoxViolations();
      return;
    }
    if (isDocks1Present() && modules.some(m => m && m.visible !== false && isDockOrPierModule(m))) {
      const perimeterSelections = getDocksPerimeterSelections();
      if (perimeterSelections.size > 0) applyDocksPerimeterPlacement(perimeterSelections, this);
      else applyDocksVerticalOrientation(getDocksVerticalOrientation(), this);
      return;
    }
    const plotBounds = getPlotBoundingBox(this.currentPlotConfig || getCurrentPlotConfig());
    // The layout re-placed every module: no Perimeter stack is left to keep
    for (const m of modules) if (m.userData) delete m.userData.perimeterStacked;
    orientPierLanesOutward(modules, plotBounds, this);
    keepModulesInsidePlot(modules, plotBounds, this);
    placeModulesAroundDocks(modules, plotBounds, this);
    clearPierProngCorridors(modules, plotBounds, this);
    this.carryPierMounts();
    this.updatePlotBoxViolations();
  }

  /**
   * After a layout: each pier's mount (followsPier: the structural module the plan connects it to) goes back
   * onto its pier, in the pose the blueprint gives them relative to each other (userData
   * originalPosition / originalRotation), however the layout moved or turned the pier. A pier with
   * several such modules carries the first; a module carried by one pier is not carried again.
   * Then anything the carried mounts land on moves off them (a snap group as one block, the
   * shortest move clear of every module and pier zone: moveModulesClear); piers, other mounts and
   * modules `isFixed` accepts are left. Positions and rotations are written to the plan.
   * @param {{ gap?: number, isFixed?: (mod: object) => boolean }} [options]
   * @returns {Array<object>} the mounts moved
   */
  carryPierMounts({ gap = 15, isFixed = () => false } = {}) {
    const mods = this.modulesGroup?.children;
    if (!mods || mods.length === 0) return [];
    const visible = mods.filter(m => m && m.visible !== false);
    const piers = visible.filter(m => isPierModule(m));
    if (piers.length === 0) return [];
    const blueprintPose = (m) => {
      const o = m.userData;
      if (!o?.originalPosition || !o?.originalRotation) return null;
      const q = new THREE.Quaternion().setFromEuler(computeModuleGroupRotation(o.originalRotation.yaw, o.originalRotation.pitch, o.originalRotation.roll));
      return new THREE.Matrix4().compose(o.originalPosition, q, new THREE.Vector3(1, 1, 1));
    };
    const carried = new Set();
    const moved = [];
    for (const pier of piers) {
      const mount = visible.find(m => !carried.has(m) && followsPier(m, pier, this));
      if (!mount) continue;
      carried.add(mount);
      const pp = blueprintPose(pier), mp = blueprintPose(mount);
      if (!pp || !mp) continue;
      pier.updateMatrix();
      const target = pier.matrix.clone().multiply(pp.invert().multiply(mp));
      const pos = new THREE.Vector3(), q = new THREE.Quaternion(), scale = new THREE.Vector3();
      target.decompose(pos, q, scale);
      if (mount.position.distanceTo(pos) < 0.5 && mount.quaternion.angleTo(q) < 1e-4) continue;
      mount.position.copy(pos);
      mount.quaternion.copy(q);
      mount.updateMatrixWorld(true);
      moved.push(mount);
    }
    if (moved.length === 0) return moved;
    // What the mounts landed on moves off them
    const pCfg = this.currentPlotConfig || getCurrentPlotConfig();
    if (pCfg && pCfg.enabled !== false) {
      const pb = getPlotBoundingBox(pCfg);
      const box = (m) => this.getModuleWorldBoundingBox(m);
      const hit = (a, b) => Math.min(a.max.x, b.max.x) - Math.max(a.min.x, b.min.x) > 1e-3 &&
        Math.min(a.max.y, b.max.y) - Math.max(a.min.y, b.min.y) > 1e-3 &&
        Math.min(a.max.z, b.max.z) - Math.max(a.min.z, b.min.z) > 1e-3;
      const done = new Set();
      for (const mount of moved) {
        const mb = box(mount);
        for (const o of visible) {
          if (o === mount || done.has(o) || carried.has(o) || isPierModule(o) || isFixed(o) || !hit(mb, box(o))) continue;
          const g = o.userData?.snapGroup;
          const unit = g === undefined ? [o] : visible.filter(m => m.userData?.snapGroup === g);
          if (unit.some(m => carried.has(m) || isFixed(m))) continue;
          unit.forEach(m => done.add(m));
          moveModulesClear(unit, mods, pb, this, { gap });
        }
      }
    }
    // The plan follows (the modules moved off them are synced by moveModulesClear)
    for (const m of mods) {
      const planMod = this.currentPlan?.modules?.find(pm => pm.index === m.userData?.index);
      if (!planMod || !moved.includes(m)) continue;
      planMod.position = { x: Math.round(m.position.x), y: Math.round(m.position.y), z: Math.round(-m.position.z) };
      const r = this.getModuleCalculatedRotation(m.userData.index);
      if (r) planMod.rotation = { yaw: r.yaw, pitch: r.pitch, roll: r.roll };
    }
    return moved;
  }

  /**
   * The Station Pattern elements in the decorator pipeline, as placeStationPattern's features.
   * @returns {{ spokes: boolean, helix: boolean, symmetry: boolean, ring: boolean, any: boolean }}
   */
  getStationPatternFeatures() {
    const keys = (getActiveActionableElements() || []).filter(e => isPatternDecorator(e.decoratorId)).map(e => (e.behaviorKey || e.elementId || '').toLowerCase());
    const f = {
      spokes: keys.some(k => k.includes('spoke')),
      helix: keys.some(k => k.includes('helix') || k.includes('twist')),
      symmetry: keys.some(k => k.includes('symmetr')),
      ring: keys.some(k => k.includes('ring')),
      linear: keys.some(k => k.includes('linear') && !k.includes('fresh')),
      linearFresh: keys.some(k => k.includes('fresh')),
      spineUpright: keys.some(k => k.includes('spine-upright')),
      spineLying: keys.some(k => k.includes('spine-lying'))
    };
    f.any = f.spokes || f.helix || f.symmetry || f.ring || f.linear || f.linearFresh || f.spineUpright || f.spineLying;
    return f;
  }

  /**
   * The loaded blueprint's patterns (detectStationPatterns), measured from every module's blueprint
   * pose (userData originalPosition / originalRotation, in plan coordinates), so a layout does not
   * change them. Cached per plan.
   * @returns {object|null}
   */
  getStationPatterns() {
    // (without the crosses added)
    const mods = (this.modulesGroup?.children || []).filter(m => !m.userData?.addedCross);
    if (mods.length === 0) return null;
    if (this._stationPatterns && this._stationPatterns.plan === this.currentPlan && this._stationPatterns.count === mods.length) return this._stationPatterns.value;
    const value = detectStationPatterns(mods.map(m => this.stationPatternItem(m)));
    this._stationPatterns = { plan: this.currentPlan, count: mods.length, value };
    return value;
  }

  /** A module's box, unturned, in plan axes: its size, and its middle from the module's origin. */
  moduleBoxUnturned(m) {
    const was = m.rotation.clone();
    m.rotation.copy(computeModuleGroupRotation(0, 0, 0));
    m.updateMatrixWorld(true);
    const b = this.getModuleWorldBoundingBox(m), at = m.getWorldPosition(new THREE.Vector3());
    m.rotation.copy(was);
    m.updateMatrixWorld(true);
    // (to the cm: the same wherever the module is, so that alike modules always sort alike)
    const cm = (v) => Math.round(v * 100) / 100;
    return {
      size: { x: cm(b.max.x - b.min.x), y: cm(b.max.y - b.min.y), z: cm(b.max.z - b.min.z) },
      centre: { x: cm((b.min.x + b.max.x) / 2 - at.x), y: cm((b.min.y + b.max.y) / 2 - at.y), z: cm(-((b.min.z + b.max.z) / 2 - at.z)) }
    };
  }

  /** A module as station-pattern.js takes it: blueprint pose in plan coordinates. */
  stationPatternItem(m) {
    const op = m.userData?.originalPosition || m.position;
    const or = m.userData?.originalRotation || { yaw: 0, pitch: 0, roll: 0 };
    const planMod = (this.currentPlan?.modules || []).find(pm => pm.index === m.userData?.index);
    return {
      key: m,
      index: m.userData?.index,
      // (the module this one connects to in the plan: a pier's mount)
      predecessor: planMod?.predecessor || null,
      macro: m.userData?.macro || '',
      category: getModuleCategory(m.userData?.macro || '') || 'structure',
      isPier: isPierModule(m),
      position: { x: op.x, y: op.y, z: -op.z },
      rotation: { yaw: or.yaw || 0, pitch: or.pitch || 0, roll: or.roll || 0 }
    };
  }

  /**
   * The Station Pattern layout: placeStationPattern with the pipeline's pattern elements and the
   * blueprint's patterns (A600's where the blueprint lacks one), the axis at the plot's middle and
   * the station centred in its height. With the Layers decorator above the pattern, the kinds it lists
   * are not the pattern's: they are stacked under it (placeLayersBlock). Docks placed first (placeDocksFirst)
   * are neither's: the station is laid out in the space they and their lanes leave, over the whole
   * height, or, where it does not fit in that, above or below them over the whole plot. Returns false
   * when no pattern element is in the pipeline.
   */
  placeStationPatternLayout() {
    const features = this.getStationPatternFeatures();
    if (!features.any || this.modulesGroup.children.length === 0) return false;
    if (!this.movableModules().length) return true;
    const pb = getPlotBoundingBox(this.currentPlotConfig || getCurrentPlotConfig());
    const spaces = this.spacesForPattern(pb);
    let laid = this.layPatternIn(spaces[0], features, pb);
    if (spaces.length > 1 && laid.amiss > 0) {
      const { amiss } = laid;
      laid = this.layPatternIn(spaces[1], features, pb);
      if (laid.amiss >= amiss) laid = this.layPatternIn(spaces[0], features, pb);
    }
    laid.finish();
    return true;
  }

  /**
   * Where a pattern layout may go, the first the best: the plot, or, with docks placed first, the
   * square around its middle that is clear of them and their lanes at every height, and the whole
   * width above or below them. Each as { bb (as getPlotBoundingBox's), reach }.
   */
  spacesForPattern(pb) {
    const reach = Math.max(2000, Math.min(pb.maxX - pb.minX, pb.maxZ - pb.minZ) / 2 - 500);
    const docks = this.heldDocksSpace(pb);
    if (!docks.length) return [{ bb: pb, reach }];
    const off = (lo, hi, at) => Math.max(0, lo - at, at - hi);
    const clear = Math.min(...docks.map(b => Math.max(off(b.min.x, b.max.x, pb.centerX), off(b.min.z, b.max.z, pb.centerZ)))) - 50;
    const low = Math.min(...docks.map(b => b.min.y)) - 50, high = Math.max(...docks.map(b => b.max.y)) + 50;
    const band = low - pb.minY >= pb.maxY - high ? { ...pb, maxY: low } : { ...pb, minY: high };
    band.centerY = (band.minY + band.maxY) / 2; band.heightY = band.maxY - band.minY;
    return [
      ...(clear >= 1500 ? [{ bb: pb, reach: Math.min(reach, clear) }] : []),
      ...(band.heightY >= 3000 ? [{ bb: band, reach }] : [])
    ].concat(clear < 1500 && band.heightY < 3000 ? [{ bb: pb, reach: Math.max(2000, Math.min(reach, clear)) }] : []);
  }

  /**
   * Lays the station (all but the docks placed first) out in one space (spacesForPattern's).
   * @returns {{ amiss: number, finish: () => void }} amiss: how many modules are now outside the plot
   *   or in the docks' space; finish: finds those a place
   */
  layPatternIn({ bb, reach }, features, pb) {
    const modules = this.movableModules();
    const patterns = this.getStationPatterns();
    const plotConfig = this.currentPlotConfig || getCurrentPlotConfig();
    const items = modules.map(m => ({ ...this.stationPatternItem(m), size: this.getModuleInitialSize(m) }));
    const categoryOrder = layersSteerPattern() ? getListedLayerCategories() : [];
    const { listed, rest } = splitByLayers(items, categoryOrder);
    // The kinds in the Layers first, on the plot's floor; the pattern has the room above them
    const room = { ...bb };
    if (listed.length) {
      room.minY = Math.min(bb.maxY - 1000, this.layLayersBlock(listed, categoryOrder, bb, reach) + 100);
      room.centerY = (room.minY + room.maxY) / 2;
    }
    // (the spines and levels set the modules' real boxes side by side; many models have theirs off their origin)
    if (features.spineUpright || features.spineLying) for (const it of rest) Object.assign(it, this.moduleBoxUnturned(it.key));
    const lay = (f, within) => (rest.length ? this.layStationPattern(rest, patterns, f, within, reach) : new Map());
    let poses = lay(features, room);
    // Too tall for the room left: again, that much lower (the blueprint's own rows, which would be
    // kept as they are: as fresh rows)
    for (let k = 0, lower = { ...room }; k < 5 && listed.length && rest.length; k++) {
      const { min, max } = this.heightOf(rest.map(it => it.key));
      const excess = max - min - (room.maxY - room.minY);
      if (excess <= 0) break;
      lower = { ...lower, maxY: lower.maxY - Math.max(excess, 500) };
      poses = lay({ ...features, linearFresh: features.linear || features.linearFresh }, lower);
    }
    const docks = this.heldDocksSpace(pb);
    const inDocks = (b) => docks.some(o => ['x', 'y', 'z'].every(k => Math.min(b.max[k], o.max[k]) - Math.max(b.min[k], o.min[k]) > 0.5));
    const outside = (b) => ['X', 'Y', 'Z'].some(k => b.min[k.toLowerCase()] < pb['min' + k] - 0.5 || b.max[k.toLowerCase()] > pb['max' + k] + 0.5);
    const laid = modules.map(m => this.getModuleWorldBoundingBox(m));
    return { amiss: laid.filter(b => outside(b) || inDocks(b)).length, finish: () => {
      // What a big plan still pushes past the plot (the pattern needs more room than the plot has)
      // comes back just inside the edge, then off whatever it lands on (moveModulesClear: the nearest
      // clear place, out of every pier zone). Those modules leave the pattern; the rest keep it.
      if (plotConfig && plotConfig.enabled !== false) {
        this.stationPatternOverflow = [];
        const known = new Map();
        for (const m of modules) {
          if (!poses.get(m)?.flexible || !m.parent) continue;
          const b = this.getModuleWorldBoundingBox(m);
          const d = { x: 0, y: 0, z: 0 };
          for (const [k, lo, hi] of [['x', room.minX, room.maxX], ['y', room.minY, room.maxY], ['z', room.minZ, room.maxZ]]) {
            if (b.max[k] - b.min[k] > hi - lo) continue;
            if (b.min[k] < lo) d[k] = lo - b.min[k] + 1;
            else if (b.max[k] > hi) d[k] = hi - b.max[k] - 1;
          }
          if (!d.x && !d.y && !d.z) continue;
          m.position.x += d.x; m.position.y += d.y; m.position.z += d.z;
          m.updateMatrixWorld(true);
          known.delete(m);
          moveModulesClear([m], this.modulesGroup.children, room, this, { gap: 15, known });
          this.stationPatternOverflow.push(m);
        }
      }
      if (listed.length) this.joinLayersAndPattern(listed.map(it => it.key), rest.map(it => it.key), bb);
      // What is in the space of the docks placed first makes way for them (as does what the space they
      // leave could not hold)
      let gaveWay = 0;
      const known = new Map();
      for (const m of docks.length ? modules : []) {
        if (!m.parent) continue;
        const b = this.getModuleWorldBoundingBox(m);
        if (!inDocks(b) && !outside(b)) continue;
        if (keepModulesInsidePlot([m], pb, this)) known.delete(m);
        moveModulesClear([m], this.modulesGroup.children, pb, this, { gap: 15, known });
        gaveWay++;
      }
      // Piers the layout placed (not the blueprint's): each one whose docking corridors are blocked,
      // or that blocks another pier's, goes with its mount to the nearest spot where neither is so
      const ownPlace = new Set(listed.map(it => it.key));
      const free = (m) => ownPlace.has(m) || poses.get(m)?.pierSlot;
      const piers = modules.filter(isPierModule);
      this.stationPatternPiersMoved = this.clearLaidOutPierCorridors(piers.filter(free), bb);
      // (a pier on the pattern's own spoke stays on it: only up or down, off the Layers' block)
      if (listed.length) this.stationPatternPiersMoved += this.clearLaidOutPierCorridors(piers.filter(m => !free(m)), bb, { sideways: 0 });
    } };
  }

  /**
   * Places the modules of the kinds the Layers list (placeLayersBlock) at the plot's middle, the
   * lowest on its floor. Returns the height (scene y) of the highest one's top.
   */
  layLayersBlock(listed, categoryOrder, bb, maxRadius) {
    for (const it of listed) Object.assign(it, this.moduleBoxUnturned(it.key));
    const { poses } = placeLayersBlock(listed, { categoryOrder, maxRadius });
    for (const [m, p] of poses) {
      m.position.set(bb.centerX + p.x, bb.minY + p.y, bb.centerZ - p.z);
      m.rotation.copy(computeModuleGroupRotation(p.yaw, p.pitch, p.roll));
      m.updateMatrixWorld(true);
    }
    const span = this.heightOf(listed.map(it => it.key));
    for (const { key: m } of listed) { m.position.y += bb.minY - span.min; m.updateMatrixWorld(true); }
    return span.max + bb.minY - span.min;
  }

  /** The lowest and highest y of the modules' boxes. */
  heightOf(mods) {
    const boxes = mods.map(m => this.getModuleWorldBoundingBox(m));
    return { min: Math.min(...boxes.map(b => b.min.y)), max: Math.max(...boxes.map(b => b.max.y)) };
  }

  /** Brings the pattern's modules down onto the Layers' block, and the two together to the plot's mid height. */
  joinLayersAndPattern(block, pattern, bb, gap = 100) {
    const lift = (mods, d) => { for (const m of mods) { m.position.y += d; m.updateMatrixWorld(true); } };
    const low = this.heightOf(block);
    if (pattern.length) lift(pattern, low.max + gap - this.heightOf(pattern).min);
    const all = this.heightOf([...block, ...pattern]);
    const d = bb.centerY - (all.min + all.max) / 2;
    lift([...block, ...pattern], all.max - all.min <= bb.maxY - bb.minY ? d : 0);
  }

  /**
   * Moves each given pier, with its mount (followsPier), to the nearest spot (500 m steps, the
   * nearest first) where: both are inside the plot and overlap nothing else; none of the pier's
   * docking corridors (getPierClampTunnelShapes) holds a module other than its own mount (or a pier
   * piersIgnoreEachOther lets in); and neither is in another pier's corridor. A pier already clear
   * stays; one with no such spot near enough stays where it was.
   * @param {Array<object>} piers
   * @param {object} pb the plot's bounding box
   * @param {{ sideways?: number }} [options] how far along X and Z it may move (m)
   * @returns {number} how many piers moved
   */
  clearLaidOutPierCorridors(piers, pb, { sideways = 6000 } = {}) {
    if (!piers.length) return 0;
    const mods = this.modulesGroup.children.filter(m => m.visible !== false);
    this.modulesGroup.updateMatrixWorld(true);
    const hits = (a, b) => Math.min(a.max.x, b.max.x) - Math.max(a.min.x, b.min.x) > 0.5 &&
      Math.min(a.max.y, b.max.y) - Math.max(a.min.y, b.min.y) > 0.5 && Math.min(a.max.z, b.max.z) - Math.max(a.min.z, b.min.z) > 0.5;
    const allPiers = mods.filter(m => isPierModule(m));
    const mountOf = new Map(allPiers.map(p => [p, mods.find(m => followsPier(m, p, this))]));
    const lets = (m, pier) => m === pier || m === mountOf.get(pier) || isPierMount(m, pier, this) || (isPierModule(m) && piersIgnoreEachOther(m, pier));
    const tunnels = new Map(allPiers.map(p => [p, getPierClampTunnelShapes(p, pb, this) || []]));
    const blocks = (pier, boxes) => tunnels.get(pier).some(t => t.pieces.some(pc => boxes.some(([m, b]) => !lets(m, pier) && hits(pc, b))));
    // the offsets to try, nearest first (sideways and up or down, within a few km)
    const offsets = [];
    for (let dx = -sideways; dx <= sideways; dx += 500) for (let dz = -sideways; dz <= sideways; dz += 500) for (let dy = -6000; dy <= 6000; dy += 500) offsets.push(new THREE.Vector3(dx, dy, dz));
    offsets.sort((a, b) => a.length() - b.length());
    let moved = 0;
    // (one with no clear spot is tried once more after the others have moved)
    const queue = [...piers], retried = new Set();
    for (const pier of queue) {
      const group = [pier, mountOf.get(pier)].filter(Boolean);
      const others = mods.filter(m => !group.includes(m)).map(m => [m, this.getModuleWorldBoundingBox(m)]);
      const clear = () => {
        const gb = group.map(m => [m, this.getModuleWorldBoundingBox(m)]);
        if (gb.some(([m, b]) => this.isModuleOutsidePlot(m, pb, b))) return false;
        if (gb.some(([, b]) => others.some(([o, ob]) => !isPierMount(o, pier, this) && hits(b, ob)))) return false;
        tunnels.set(pier, getPierClampTunnelShapes(pier, pb, this) || []);
        if (blocks(pier, others)) return false;
        return !allPiers.some(p => p !== pier && blocks(p, gb.filter(([m]) => !lets(m, p))));
      };
      if (clear()) continue;
      const start = group.map(m => m.position.clone());
      const moveBy = (d) => group.forEach((m, i) => { m.position.copy(start[i]).add(d); m.updateMatrixWorld(true); });
      const spot = offsets.find(d => { moveBy(d); return clear(); });
      if (spot) moved++;
      else {
        moveBy(new THREE.Vector3());
        tunnels.set(pier, getPierClampTunnelShapes(pier, pb, this) || []);
        if (!retried.has(pier)) { retried.add(pier); queue.push(pier); }
      }
    }
    return moved;
  }

  /**
   * One placement of the Station Pattern layout at a given reach: placeStationPattern, the station
   * centred in the plot, then the slide pass with the real world boxes. Returns the poses.
   */
  layStationPattern(items, patterns, features, bb, maxRadius) {
    const modules = items.map(it => it.key);
    const poses = placeStationPattern(items, patterns, features, {
      gap: 50,
      // the whole station's height (placeStationPattern leaves room for what goes below the base)
      maxHeight: Math.max(2000, (bb.maxY - bb.minY) - 1000),
      maxRadius
    });
    let minY = Infinity, maxY = -Infinity;
    for (const it of items) {
      const p = poses.get(it.key);
      if (!p) continue;
      const h = (it.size?.y || 0) / 2;
      minY = Math.min(minY, p.y - h); maxY = Math.max(maxY, p.y + h);
    }
    const baseY = Number.isFinite(minY) ? bb.centerY - (minY + maxY) / 2 : bb.centerY;
    for (const m of modules) {
      const p = poses.get(m);
      if (!p) continue;
      // plan → scene: z is mirrored
      m.position.set(bb.centerX + p.x, baseY + p.y, bb.centerZ - p.z);
      m.rotation.copy(computeModuleGroupRotation(p.yaw, p.pitch, p.roll));
      m.updateMatrixWorld(true);
    }
    // The real world boxes: a module not taken from the blueprint that still overlaps one placed
    // before it (innermost first) slides outward from the axis (on the axis: up) until clear
    const gap = 15;
    const boxes = new Map(modules.map(m => [m, v3box(this.getModuleWorldBoundingBox(m))]));
    const hits = (a, b) => Math.min(a.max.x, b.max.x) - Math.max(a.min.x, b.min.x) > -gap + 1e-6 &&
      Math.min(a.max.y, b.max.y) - Math.max(a.min.y, b.min.y) > 1e-6 && Math.min(a.max.z, b.max.z) - Math.max(a.min.z, b.min.z) > -gap + 1e-6;
    const flexible = (m) => poses.get(m)?.flexible;
    const radial = (m) => Math.hypot(m.position.x - bb.centerX, m.position.z - bb.centerZ);
    const placed = modules.filter(m => !flexible(m)).map(m => boxes.get(m));
    // (a pose may say which way and in what order: the rows layout slides across its rows)
    const order = (m) => poses.get(m)?.slideOrder ?? radial(m);
    for (const m of modules.filter(flexible).sort((a, b) => order(a) - order(b))) {
      const r = radial(m), s = poses.get(m)?.slide;
      const u = s ? { x: s.x, y: s.y, z: -s.z } : r > 1 ? { x: (m.position.x - bb.centerX) / r, y: 0, z: (m.position.z - bb.centerZ) / r } : { x: 0, y: 1, z: 0 };
      const b = boxes.get(m);
      let moved = 0;
      for (let k = 0; k < 400; k++) {
        const o = placed.find(x => hits(b, x));
        if (!o) break;
        const need = [];
        if (Math.abs(u.x) > 1e-6) need.push(((u.x > 0 ? o.max.x - b.min.x : b.max.x - o.min.x) + gap) / Math.abs(u.x));
        if (Math.abs(u.z) > 1e-6) need.push(((u.z > 0 ? o.max.z - b.min.z : b.max.z - o.min.z) + gap) / Math.abs(u.z));
        if (Math.abs(u.y) > 1e-6) need.push(((u.y > 0 ? o.max.y - b.min.y : b.max.y - o.min.y) + gap) / Math.abs(u.y));
        const t = Math.max(1, Math.min(...need));
        for (const k2 of ['x', 'y', 'z']) { b.min[k2] += u[k2] * t; b.max[k2] += u[k2] * t; }
        moved += t;
      }
      if (moved) { m.position.x += u.x * moved; m.position.y += u.y * moved; m.position.z += u.z * moved; m.updateMatrixWorld(true); }
      placed.push(b);
    }
    return poses;
  }

  /**
   * One layout of the station: 'pattern' (the pipeline's Radial Pattern, Row Pattern or Spinal Tap elements),
   * 'blueprint' (every module back in its blueprint pose, and no layout kept), or, with neither,
   * the modules clustered by category around the plot's middle, in the Layers order.
   */
  placeLayout(key, name) {
    this.removeAddedCrosses();
    const modules = this.modulesGroup.children;
    if (modules.length === 0) return;

    if (key === 'pattern') {
      this.lastLayoutArgs = { key, name };
      if (this.placeStationPatternLayout()) return;
      // No pattern element left in the pipeline: the category clusters
    }

    if ((key || '').toLowerCase().includes('blueprint')) {
      this.lastLayoutArgs = null;
      modules.forEach(mod => {
        if (mod.userData && mod.userData.originalPosition) {
          mod.position.copy(mod.userData.originalPosition);
        }
        if (mod.userData && mod.userData.originalRotation) {
          mod.rotation.copy(computeModuleGroupRotation(
            mod.userData.originalRotation.yaw,
            mod.userData.originalRotation.pitch,
            mod.userData.originalRotation.roll
          ));
        }
      });
      return;
    }

    this.lastLayoutArgs = { key: 'clusters', name: 'Category Clusters' };
    this.placeCategoryClusters();
  }

  /** The modules clustered by category on a ring around the plot's middle, in the Layers order. */
  placeCategoryClusters() {
    const modules = this.movableModules();
    const plotConfig = this.currentPlotConfig || getCurrentPlotConfig();
    const layerOrder = getLayerPlacementCategoryOrder();
    const categories = {};
    modules.forEach(mod => {
      const cat = getModuleCategory(mod.userData.macro) || 'structure';
      if (!categories[cat]) categories[cat] = [];
      categories[cat].push(mod);
    });

    // Select which category of modules to place first using the order of Layout, Layers!
    const catKeys = [];
    layerOrder.forEach(cat => {
      if (categories[cat] && categories[cat].length > 0) {
        catKeys.push(cat);
      }
    });
    Object.keys(categories).forEach(cat => {
      if (!catKeys.includes(cat) && categories[cat].length > 0) {
        catKeys.push(cat);
      }
    });
    const catCount = catKeys.length;

    // Compute footprint radius for each category cluster using initial bounding box sizes
    const clusterRadii = {};
    let maxClusterRadius = 250;
    catKeys.forEach(cat => {
      const catMods = categories[cat];
      let totalFootprint = 0;
      catMods.forEach(m => {
        const s = this.getModuleInitialSize(m);
        totalFootprint += Math.max(s.x, s.z);
      });
      const r = Math.max(200, (totalFootprint / Math.PI) * 0.7);
      clusterRadii[cat] = r;
      if (r > maxClusterRadius) maxClusterRadius = r;
    });

    // Scale overall orbit radius so clusters stay strictly inside the current plot bounds
    const bb = getPlotBoundingBox(plotConfig);
    const minX = bb.minX;
    const maxX = bb.maxX;
    const minZ = bb.minZ;
    const maxZ = bb.maxZ;
    const maxHalfSpanX = Math.max(300, (maxX - minX) / 2 - maxClusterRadius);
    const maxHalfSpanZ = Math.max(300, (maxZ - minZ) / 2 - maxClusterRadius);
    const maxAllowedOrbit = Math.min(maxHalfSpanX, maxHalfSpanZ);
    const overallOrbitRadius = Math.min(maxAllowedOrbit, Math.max(300, maxClusterRadius * 2.0));

    const centerX = bb.centerX;
    const centerY = bb.centerY;
    const centerZ = bb.centerZ;

    catKeys.forEach((cat, catIdx) => {
      // Place each cluster in order of Layout, Layers
      const angle = (catIdx / catCount) * Math.PI * 2;
      const cx = centerX + Math.cos(angle) * overallOrbitRadius;
      const cz = centerZ + Math.sin(angle) * overallOrbitRadius;
      const catMods = categories[cat];

      // Default orbital layout within cluster
      catMods.forEach((mod, modIdx) => {
        const s = this.getModuleInitialSize(mod);
        const modFootprint = Math.max(s.x, s.z);
        const subAngle = (modIdx / catMods.length) * Math.PI * 2;
        const subRad = 80 + Math.floor(modIdx / 4) * (modFootprint + 50);
        const yOffset = (modIdx % 3) * (s.y * 0.3);
        mod.position.set(cx + Math.cos(subAngle) * subRad, centerY + yOffset, cz + Math.sin(subAngle) * subRad);
      });

      // Clamp each module in this category cluster to ensure it is not outside current plot size
      catMods.forEach(mod => {
        const s = this.getModuleInitialSize(mod);
        clampModulePositionToPlot(mod.position, s, plotConfig);
      });
    });

    ensureNoBoundingBoxOverlaps(modules, plotConfig, {
      gap: 15,
      getModuleSize: (m) => this.getModuleInitialSize(m),
      applyToObjects: true
    });
  }

  applyShadingBehavior(key, name) {
    if (key.includes('solid') || name.includes('solid')) {
      this.toggleWireframe(false);
      this.setGhostMode(false);
    } else if (key.includes('color') || name.includes('color')) {
      this.setColorized(true);
      this.toggleWireframe(false);
      this.setGhostMode(false);
    } else if (key.includes('wire') || name.includes('wire')) {
      this.toggleWireframe(true);
    } else if (key.includes('dims') || name.includes('dimension')) {
      this.setShowDimensions(true);
    } else if (key.includes('ghost') || name.includes('x-ray')) {
      this.setGhostMode(true);
    }
  }

  applyLayersBehavior(key, name) {
    console.log(`[StationViewer] Layers behavior: "${name}" (${key})`);
    if (this.modulesGroup.children.length === 0) return;
    this.highlightLayer(key, name);
    if (getDecoratorSteps().length === 0) return;
    if (this.docksAlone()) { this.processDecorators(); return; }

    // When Layers order or behavior changes, re-apply active layout to place modules in updated Layers category order
    if (this.lastLayoutArgs) {
      // Re-placed (applyLayoutBehavior also keeps every BB inside the plot and the pier zones clear)
      this.applyLayoutBehavior(this.lastLayoutArgs.key, this.lastLayoutArgs.name);
    } else if (isDocks1Present() && (!isBlueprintModeActive() || isDocksVerticalAppliedToCurrentPlan())) {
      const perimeterSelections = getDocksPerimeterSelections();
      if (perimeterSelections.size > 0) {
        applyDocksPerimeterPlacement(perimeterSelections, this);
      } else {
        applyDocksVerticalOrientation(getDocksVerticalOrientation(), this);
      }
    }
  }

  /** Highlights the modules of the category a Layers element names. */
  highlightLayer(key, name) {
    let targetCat = null;
    const lower = (name || key || '').toLowerCase();
    if (lower.includes('dock')) targetCat = 'docks';
    else if (lower.includes('storage')) targetCat = 'storage';
    else if (lower.includes('prod')) targetCat = 'production';
    else if (lower.includes('hab')) targetCat = 'habitation';
    else if (lower.includes('defense') || lower.includes('defence')) targetCat = 'defence';
    else if (lower.includes('struct')) targetCat = 'structure';

    if (targetCat) {
      this.highlightModulesByFilter(targetCat);
    }
  }

  setDocksVerticalOrientation(val) {
    return setDocksVerticalOrientation(val, this);
  }

  applyDocksVerticalOrientation(val) {
    return applyDocksVerticalOrientation(val, this);
  }

  getDocksPerimeterSelections() {
    return getDocksPerimeterSelections();
  }

  setDocksPerimeterSelections(selections) {
    return setDocksPerimeterSelections(selections, this);
  }

  applyDocksPerimeterPlacement(selections) {
    return applyDocksPerimeterPlacement(selections, this);
  }

  applyCustomDisplayBehavior(valueId, key, name) {
    console.log(`[StationViewer] Custom display behavior activated: [${valueId}] "${name}" (${key})`);
  }

  /**
   * Update and redisplay the station plot boundary box in the main display.
   * Modifiable inputs X, Z and Y with each unit representing 1 km (1000m).
   * Displays a centered box according to + and - extents along X, Z, and Y.
   * 
   * @param {object} plotConfig - { x: { plus, minus }, z: { plus, minus }, y: { plus, minus }, enabled }
   */
  updatePlotBox(plotConfig) {
    if (!plotConfig) return;
    this.currentPlotConfig = plotConfig;

    if (this.stationPlotGroup) {
      this.scene.remove(this.stationPlotGroup);
      this.stationPlotGroup.traverse(child => {
        if (child.geometry) child.geometry.dispose();
        if (child.material) {
          if (Array.isArray(child.material)) child.material.forEach(m => m.dispose());
          else child.material.dispose();
        }
      });
      this.stationPlotGroup = null;
    }

    if (plotConfig.enabled === false) {
      this.renderScene();
      return;
    }

    const { widthX, heightY, depthZ, centerX, centerY, centerZ } = getPlotBoundingBox(plotConfig);

    this.stationPlotGroup = new THREE.Group();
    this.stationPlotGroup.name = 'stationPlotGroup';

    // 1. Holographic semi-transparent volumetric box
    const boxGeo = new THREE.BoxGeometry(widthX, heightY, depthZ);
    const boxMat = new THREE.MeshBasicMaterial({
      color: 0x00F5FF,
      transparent: true,
      opacity: 0.035,
      side: THREE.DoubleSide,
      depthWrite: false
    });
    const boxMesh = new THREE.Mesh(boxGeo, boxMat);
    boxMesh.name = 'plot_box_mesh';
    this.stationPlotGroup.add(boxMesh);

    // 2. High-contrast perimeter edges
    const edgesGeo = new THREE.EdgesGeometry(boxGeo);
    const edgesMat = new THREE.LineBasicMaterial({
      color: 0x00F5FF,
      transparent: true,
      opacity: 0.85,
      linewidth: 2,
      depthWrite: false
    });
    const edgesLine = new THREE.LineSegments(edgesGeo, edgesMat);
    edgesLine.name = 'plot_edges_line';
    this.stationPlotGroup.add(edgesLine);

    // 3. Futuristic corner brackets
    const cornerSize = Math.min(widthX, depthZ, heightY) * 0.08;
    if (cornerSize > 30) {
      const cornerMat = new THREE.LineBasicMaterial({
        color: 0x39FF14, // Neon cyber green corner markers
        transparent: true,
        opacity: 0.95,
        linewidth: 2
      });
      const cornerGeo = new THREE.BufferGeometry();
      const cornerPts = [];
      const halfW = widthX / 2;
      const halfH = heightY / 2;
      const halfD = depthZ / 2;
      const signs = [-1, 1];

      for (const sx of signs) {
        for (const sy of signs) {
          for (const sz of signs) {
            const px = sx * halfW;
            const py = sy * halfH;
            const pz = sz * halfD;
            cornerPts.push(px, py, pz, px - sx * cornerSize, py, pz);
            cornerPts.push(px, py, pz, px, py - sy * cornerSize, pz);
            cornerPts.push(px, py, pz, px, py, pz - sz * cornerSize);
          }
        }
      }
      cornerGeo.setAttribute('position', new THREE.Float32BufferAttribute(cornerPts, 3));
      const cornerLines = new THREE.LineSegments(cornerGeo, cornerMat);
      cornerLines.name = 'plot_corner_lines';
      this.stationPlotGroup.add(cornerLines);
    }

    // 4. Base floor boundary crosslines
    const floorGridGeo = new THREE.BufferGeometry();
    const halfW = widthX / 2;
    const halfH = heightY / 2;
    const halfD = depthZ / 2;
    const floorPts = [
      -halfW, -halfH, 0,  halfW, -halfH, 0,
      0, -halfH, -halfD,  0, -halfH, halfD
    ];
    floorGridGeo.setAttribute('position', new THREE.Float32BufferAttribute(floorPts, 3));
    const floorGridMat = new THREE.LineBasicMaterial({
      color: 0x00F5FF,
      transparent: true,
      opacity: 0.35
    });
    const floorCross = new THREE.LineSegments(floorGridGeo, floorGridMat);
    floorCross.name = 'plot_floor_cross';
    this.stationPlotGroup.add(floorCross);

    // 5. Red corner dots at each of the 8 corners for interactive sizing gizmo
    this.plotCornerHandles = [];
    const cornerSphereGeo = new THREE.SphereGeometry(1, 16, 16);
    const cornerMat = new THREE.MeshBasicMaterial({
      color: 0xFF0033, // Vivid red
      depthTest: false,
      transparent: true,
      opacity: 0.95
    });

    const baseScale = Math.max(100, Math.min(widthX, heightY, depthZ) * 0.025);

    for (const sx of [-1, 1]) {
      for (const sy of [-1, 1]) {
        for (const sz of [-1, 1]) {
          const dot = new THREE.Mesh(cornerSphereGeo, cornerMat.clone());
          dot.name = `plot_corner_dot_${sx}_${sy}_${sz}`;
          dot.position.set(sx * halfW, sy * halfH, sz * halfD);
          dot.scale.set(baseScale, baseScale, baseScale);
          dot.renderOrder = 999;
          dot.visible = !!this.arePlotCornersVisible;
          dot.userData = {
            isPlotCorner: true,
            sx,
            sy,
            sz
          };
          this.stationPlotGroup.add(dot);
          this.plotCornerHandles.push(dot);
        }
      }
    }

    // Position centered box
    this.stationPlotGroup.position.set(centerX, centerY, centerZ);
    this.stationPlotGroup.renderOrder = 4;

    this.scene.add(this.stationPlotGroup);
    this.applyPlotBoxVisibility();
    this.updatePlotBoxViolations();

    // In Blueprint mode, or without decorators, perform NO placement logic (no re-align, no re-layout, no clamping, no overlap shifts)
    if (isBlueprintModeActive() || getDecoratorSteps().length === 0) {
      this.renderScene();
      return;
    }

    // The Actionable Decorators, in order, for the updated plot size
    this.processDecorators();

    // Immediately redisplay the main display
    this.renderScene();
  }

  findSnapDotNearPointer(event) {
    if (!this.snapDots || this.snapDots.length === 0) return null;
    const visibleDots = this.snapDots.filter(d => d.visible && d.parent?.visible);
    if (visibleDots.length === 0) return null;
    const rect = this.renderer?.domElement?.getBoundingClientRect();
    if (!rect) return null;

    const mouse = new THREE.Vector2(
      ((event.clientX - rect.left) / rect.width) * 2 - 1,
      -((event.clientY - rect.top) / rect.height) * 2 + 1
    );
    this.raycaster.setFromCamera(mouse, this.camera);
    const intersects = this.raycaster.intersectObjects(visibleDots, false);
    if (intersects.length > 0) {
      return intersects[0].object;
    }

    const pointerX = event.clientX;
    const pointerY = event.clientY;
    const tempWorld = new THREE.Vector3();
    const tempScreen = new THREE.Vector3();
    let closestDot = null;
    let minDistanceSq = 16 * 16;

    for (const dot of visibleDots) {
      dot.getWorldPosition(tempWorld);
      tempScreen.copy(tempWorld).project(this.camera);
      if (tempScreen.z > -1 && tempScreen.z < 1) {
        const sx = ((tempScreen.x + 1) / 2) * rect.width + rect.left;
        const sy = ((-tempScreen.y + 1) / 2) * rect.height + rect.top;
        const distSq = (pointerX - sx) * (pointerX - sx) + (pointerY - sy) * (pointerY - sy);
        if (distSq < minDistanceSq) {
          minDistanceSq = distSq;
          closestDot = dot;
        }
      }
    }
    return closestDot;
  }

  destroy() {
    cancelAnimationFrame(this.animationFrameId);
    if (this.boundOnWindowResize) window.removeEventListener('resize', this.boundOnWindowResize);
    if (this.containerResizeObserver) this.containerResizeObserver.disconnect();
    if (this.boundOnPointerDown && this.renderer) {
      this.renderer.domElement.removeEventListener('pointerdown', this.boundOnPointerDown);
    }
    if (this.boundOnPointerMove) {
      window.removeEventListener('pointermove', this.boundOnPointerMove);
    }
    if (this.boundOnPointerUp) {
      window.removeEventListener('pointerup', this.boundOnPointerUp);
    }
    if (this.boundOnWheel && this.renderer?.domElement) {
      this.renderer.domElement.removeEventListener('wheel', this.boundOnWheel, { capture: true });
    }
    if (this.boundOnTouchMove && this.renderer?.domElement) {
      this.renderer.domElement.removeEventListener('touchmove', this.boundOnTouchMove);
    }
    if (this._zoomTimeout) {
      clearTimeout(this._zoomTimeout);
      this._zoomTimeout = null;
    }
    if (this.renderer) {
      this.renderer.dispose();
    }
    if (this.floatingHudTimeout) {
      clearTimeout(this.floatingHudTimeout);
      this.floatingHudTimeout = null;
    }
    const hud = document.getElementById('floating-plot-size-hud');
    if (hud) hud.remove();

    if (this.stationPlotGroup) {
      this.scene.remove(this.stationPlotGroup);
      this.stationPlotGroup.traverse(child => {
        if (child.geometry) child.geometry.dispose();
        if (child.material) {
          if (Array.isArray(child.material)) child.material.forEach(m => m.dispose());
          else child.material.dispose();
        }
      });
      this.stationPlotGroup = null;
    }
    this.plotCornerHandles = [];
    if (this.snapPointGeometry) this.snapPointGeometry.dispose();
    if (this.snapPointMaterial) this.snapPointMaterial.dispose();
    this.snapDots = [];
    this.animatedTextures = [];
    this.animatedParts = [];
    this.haltedModuleAnimations = new Set();
    this.componentsToggledModuleIndex = null;
    if (this.transformControls) {
      this.transformControls.dispose();
      this.scene.remove(getTransformControlsHelper(this.transformControls));
      this.transformControls = null;
    }
    if (this.transformControlsRotate) {
      this.transformControlsRotate.dispose();
      this.scene.remove(getTransformControlsHelper(this.transformControlsRotate));
      this.transformControlsRotate = null;
    }
    if (this.selectionBoxEl) {
      this.selectionBoxEl.remove();
      this.selectionBoxEl = null;
    }
    if (this.multiSelectPivot) {
      this.scene.remove(this.multiSelectPivot);
      this.multiSelectPivot = null;
    }
    this.clearMultiSelection();
    this.deselect();
  }
}

export function isPierModule(macroOrModule) {
  if (!macroOrModule) return false;
  const macro = typeof macroOrModule === 'string'
    ? macroOrModule
    : (macroOrModule.userData?.macro || macroOrModule.macro || macroOrModule.name || '');
  const m = String(macro).toLowerCase();
  return m.includes('pier') || (typeof isPierHarbor === 'function' && isPierHarbor(m));
}

export function isGeometryInvisibleComponent(child, isPier = false) {
  if (!child) return false;
  if (child.userData && (child.userData.isGeometryInvisible || child.userData.isBBox)) return true;

  let curr = child;
  while (curr) {
    if (curr.userData && (curr.userData.isGeometryInvisible || curr.userData.isBBox)) return true;
    if (curr.userData && curr.userData.partName) {
      const pn = String(curr.userData.partName).toLowerCase();
      if (pn.includes('geometryinvisible') || pn.includes('bounding_box') || pn.includes('bbox')) return true;
    }
    if (curr.name) {
      const cn = String(curr.name).toLowerCase();
      if (cn.includes('geometryinvisible') || cn.includes('geometry_invisible')) return true;
      if (isPier && (cn.includes('bounding_box') || cn.includes('boundingbox') || cn.includes('bbox') || cn.includes('invisible'))) return true;
    }
    curr = curr.parent;
  }

  const namesToCheck = [];
  if (child.name) namesToCheck.push(child.name.toLowerCase());
  if (child.parent && child.parent.name) namesToCheck.push(child.parent.name.toLowerCase());
  if (child.userData) {
    if (child.userData.partName) namesToCheck.push(String(child.userData.partName).toLowerCase());
    if (child.userData.sourceUrl) namesToCheck.push(String(child.userData.sourceUrl).toLowerCase());
  }
  if (child.material) {
    if (Array.isArray(child.material)) {
      child.material.forEach(m => { if (m.name) namesToCheck.push(m.name.toLowerCase()); });
    } else if (child.material.name) {
      namesToCheck.push(child.material.name.toLowerCase());
    }
  }

  const invisibleKeywords = ['geometryinvisible', 'geometry_invisible', 'invisible'];
  if (isPier) {
    invisibleKeywords.push('bounding_box', 'boundingbox', 'bbox', 'collision', 'collision_box', 'collisionbox');
  }

  return namesToCheck.some(name => invisibleKeywords.some(kw => name.includes(kw)));
}

function isTextureOrEffectMesh(child) {
  if (!child || !child.isMesh) return false;
  if (child.userData && (child.userData.isSnapPoint || child.userData.isGeometryInvisible || child.userData.isBBox)) return true;
  if (isGeometryInvisibleComponent(child)) return true;
  
  const namesToCheck = [];
  if (child.name) namesToCheck.push(child.name.toLowerCase());
  if (child.parent && child.parent.name) namesToCheck.push(child.parent.name.toLowerCase());
  if (child.userData) {
    if (child.userData.partName) namesToCheck.push(String(child.userData.partName).toLowerCase());
    if (child.userData.sourceUrl) namesToCheck.push(String(child.userData.sourceUrl).toLowerCase());
  }
  if (child.material) {
    if (Array.isArray(child.material)) {
      child.material.forEach(m => {
        if (m.name) namesToCheck.push(m.name.toLowerCase());
      });
    } else if (child.material.name) {
      namesToCheck.push(child.material.name.toLowerCase());
    }
  }

  const textureEffectKeywords = [
    'decal', 'fx_', 'light', 'exhaust', 'flare', 'glow', 
    'sprite', 'alpha', 'anim_', 'arrow', 'cross', 'elevator',
    'poslight', 'sign', 'billboard', 'lens', 'corona',
    'bbox', 'boundingbox', 'bounding_box', 'collision', 'collision_box', 'collisionbox',
    'geometryinvisible', 'geometry_invisible', 'invisible'
  ];

  return namesToCheck.some(name => 
    textureEffectKeywords.some(keyword => name.includes(keyword))
  );
}
