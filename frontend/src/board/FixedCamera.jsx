import { useEffect, useRef } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';

// Fix nézet: a játékos nem forgathatja a kamerát. A kamera a tábla azon oldala elé
// fordul, amelyiken a bábu áll (`side`: 0 = alsó, 1 = bal, 2 = felső, 3 = jobb), és a
// távolsága az ablakmérethez igazodik, hogy a teljes tábla mindig látszódjon.
// Érintőképernyőn rá lehet nagyítani a képre (két ujjal vagy dupla koppintással), és nagyítva
// egy ujjal mozgatni; ez csak a kész kép egy részét nagyítja, a nézőpont nem változik.
const TARGET = new THREE.Vector3(0, 0, -0.8);
// 22°-os, lapos rálátás: a tábla fölött látszik a horizont, a hegyek és a naplementés ég.
// Álló (telefonos) képernyőn a szélesség miatt a tábla kicsi lenne, fölötte sok üres éggel: ott
// meredekebben nézünk rá (legfeljebb 60°), így a tábla magasabb lesz, és jobban kitölti a képet.
const PITCH = THREE.MathUtils.degToRad(22);
const PORTRAIT_PITCH = THREE.MathUtils.degToRad(60);
const UP = new THREE.Vector3(0, 1, 0);

// 0 fekvő/négyzetes képernyőn, 1 álló telefonon (0,5-ös arány alatt)
function portraitAmount(aspect) {
  return THREE.MathUtils.clamp((1 - aspect) / 0.5, 0, 1);
}

const HALF = 6.7; // a fa keret fele
const CORNERS = [];
for (const x of [-HALF, HALF]) for (const z of [-HALF, HALF]) for (const y of [-0.5, 0.4]) CORNERS.push(new THREE.Vector3(x, y, z));

const MAX_W = 1.9; // NDC-ben (a teljes szélesség 2)
const PORTRAIT_MAX_W = 1.97; // álló képernyőn szinte a teljes szélesség
const MAX_H = 1.4; // a fennmaradó rész a háttéré (szálloda, felvonó, hegyek, ég)
const BOTTOM = -0.97;
const PORTRAIT_BOTTOM = -0.82;
const TURN_SPEED = 3; // nagyobb = gyorsabb fordulás

// nagyítás érintéssel
const MAX_ZOOM = 3;
const DOUBLE_TAP_ZOOM = 2.2;
const DOUBLE_TAP_MS = 320;
const TAP_SLOP = 12; // px: ennél kisebb elmozdulás még koppintás

const tmp = new THREE.Vector3();
const dir = new THREE.Vector3();
const target = new THREE.Vector3();

function boundsAt(camera, dist) {
  camera.position.copy(dir).multiplyScalar(dist).add(target);
  camera.lookAt(target);
  camera.updateMatrixWorld();
  const b = { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity };
  for (const c of CORNERS) {
    tmp.copy(c).project(camera);
    // a kamera mögé vagy a közeli vágósík elé került sarok: ilyen közelről biztosan nem fér ki a tábla
    if (tmp.z < -1 || tmp.z > 1) return { minX: -Infinity, maxX: Infinity, minY: -Infinity, maxY: Infinity };
    b.minX = Math.min(b.minX, tmp.x);
    b.maxX = Math.max(b.maxX, tmp.x);
    b.minY = Math.min(b.minY, tmp.y);
    b.maxY = Math.max(b.maxY, tmp.y);
  }
  return b;
}

// `view`: a nagyított kivágás (zoom, és a bal felső sarka a teljes képen, képpontban)
function fit(camera, size, yaw, view) {
  const aspect = size.width / size.height;
  const portrait = portraitAmount(aspect);
  const pitch = THREE.MathUtils.lerp(PITCH, PORTRAIT_PITCH, portrait);
  const maxW = THREE.MathUtils.lerp(MAX_W, PORTRAIT_MAX_W, portrait);
  dir.set(0, Math.sin(pitch), Math.cos(pitch)).applyAxisAngle(UP, yaw);
  target.copy(TARGET).applyAxisAngle(UP, yaw);
  camera.aspect = aspect;
  camera.clearViewOffset();
  camera.updateProjectionMatrix();

  let lo = 5;
  let hi = 300;
  for (let i = 0; i < 30; i++) {
    const mid = (lo + hi) / 2;
    const b = boundsAt(camera, mid);
    if (b.maxX - b.minX <= maxW && b.maxY - b.minY <= MAX_H) hi = mid;
    else lo = mid;
  }
  const b = boundsAt(camera, hi);

  // a tábla alja a képernyő aljához kerül, fölötte marad hely a tájnak;
  // álló képernyőn kicsit feljebb, hogy a dobás gomb ne takarja a tábla elejét
  const bottom = aspect < 1 ? PORTRAIT_BOTTOM : BOTTOM;
  const offsetY = ((bottom - b.minY) * size.height) / 2;
  const { zoom, x, y } = view;
  camera.setViewOffset(size.width, size.height, x, offsetY + y, size.width / zoom, size.height / zoom);
  camera.updateProjectionMatrix();
}

// a kivágás ne lógjon ki a teljes képből
function clampView(view, size) {
  view.zoom = THREE.MathUtils.clamp(view.zoom, 1, MAX_ZOOM);
  view.x = THREE.MathUtils.clamp(view.x, 0, size.width - size.width / view.zoom);
  view.y = THREE.MathUtils.clamp(view.y, 0, size.height - size.height / view.zoom);
}

// Két ujjal nagyítás (a két ujj közötti pont helyben marad), nagyítva egy ujjal mozgatás,
// dupla koppintásra ráközelítés a koppintás helyére, illetve vissza a teljes táblára.
// Az egérrel semmi sem változik. A rövid koppintás továbbra is a jelenetnek szól (kocka, kártya).
function useTouchZoom(element, sizeRef, viewRef, onChange) {
  useEffect(() => {
    if (!element) return undefined;
    const pointers = new Map();
    let gesture = null; // az aktuális mozdulat kezdete
    let lastTap = null;

    const local = (e) => {
      const r = element.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    };
    const startGesture = () => {
      const pts = [...pointers.values()];
      const view = { ...viewRef.current };
      if (pts.length >= 2) {
        const [a, b] = pts;
        gesture = {
          view,
          mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
          dist: Math.hypot(a.x - b.x, a.y - b.y) || 1,
        };
      } else if (pts.length === 1) {
        gesture = { view, start: { ...pts[0] } };
      } else gesture = null;
    };
    // a kivágás úgy, hogy a teljes kép `base` pontja a képernyő `screen` pontjára essen
    const place = (zoom, base, screen) => {
      const view = viewRef.current;
      view.zoom = zoom;
      view.x = base.x - screen.x / zoom;
      view.y = base.y - screen.y / zoom;
      clampView(view, sizeRef.current);
      onChange();
    };

    const down = (e) => {
      if (e.pointerType !== 'touch') return;
      const p = local(e);
      pointers.set(e.pointerId, { ...p, t: e.timeStamp, x0: p.x, y0: p.y });
      startGesture();
    };
    const move = (e) => {
      const p = pointers.get(e.pointerId);
      if (!p || !gesture) return;
      Object.assign(p, local(e));
      const pts = [...pointers.values()];
      const { view } = gesture;
      if (pts.length >= 2 && gesture.dist) {
        const [a, b] = pts;
        const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
        const zoom = view.zoom * (Math.hypot(a.x - b.x, a.y - b.y) / gesture.dist);
        const base = { x: view.x + gesture.mid.x / view.zoom, y: view.y + gesture.mid.y / view.zoom };
        place(zoom, base, mid);
      } else if (pts.length === 1 && gesture.start && view.zoom > 1) {
        const base = { x: view.x + gesture.start.x / view.zoom, y: view.y + gesture.start.y / view.zoom };
        place(view.zoom, base, p);
      }
    };
    const up = (e) => {
      const p = pointers.get(e.pointerId);
      if (!p) return;
      pointers.delete(e.pointerId);
      const tap = pointers.size === 0 && e.timeStamp - p.t < 300 && Math.hypot(p.x - p.x0, p.y - p.y0) < TAP_SLOP;
      if (tap) {
        if (lastTap && e.timeStamp - lastTap.t < DOUBLE_TAP_MS && Math.hypot(p.x - lastTap.x, p.y - lastTap.y) < 40) {
          const view = viewRef.current;
          if (view.zoom > 1.05) place(1, { x: 0, y: 0 }, { x: 0, y: 0 });
          else place(DOUBLE_TAP_ZOOM, { x: view.x + p.x / view.zoom, y: view.y + p.y / view.zoom }, p);
          lastTap = null;
        } else lastTap = { t: e.timeStamp, x: p.x, y: p.y };
      }
      startGesture(); // a megmaradt ujjal folytatódik a mozgatás
    };

    // a böngésző ne görgessen és ne nagyítsa az oldalt, amikor a jeleneten mozog az ujj
    const prevTouchAction = element.style.touchAction;
    element.style.touchAction = 'none';
    element.addEventListener('pointerdown', down);
    element.addEventListener('pointermove', move);
    element.addEventListener('pointerup', up);
    element.addEventListener('pointercancel', up);
    return () => {
      element.style.touchAction = prevTouchAction;
      element.removeEventListener('pointerdown', down);
      element.removeEventListener('pointermove', move);
      element.removeEventListener('pointerup', up);
      element.removeEventListener('pointercancel', up);
    };
  }, [element, sizeRef, viewRef, onChange]);
}

export default function FixedCamera({ side = 0 }) {
  const camera = useThree((s) => s.camera);
  const size = useThree((s) => s.size);
  const element = useThree((s) => s.gl.domElement);
  const yaw = useRef((-side * Math.PI) / 2);
  const goal = useRef(yaw.current);
  const last = useRef({ yaw: null, width: 0, height: 0, dirty: true });
  const view = useRef({ zoom: 1, x: 0, y: 0 });
  const sizeRef = useRef(size);
  sizeRef.current = size;
  const markDirty = useRef(() => {
    last.current.dirty = true;
  }).current;
  useTouchZoom(element, sizeRef, view, markDirty);

  useEffect(() => {
    // mindig a rövidebb irányba fordul (pl. a START-on át 3 -> 0 oldal)
    const diff = (-side * Math.PI) / 2 - goal.current;
    goal.current += Math.atan2(Math.sin(diff), Math.cos(diff));
    if (document.hidden) yaw.current = goal.current; // háttérben lévő fülön nem animálunk
  }, [side]);

  useFrame((_, delta) => {
    yaw.current += (goal.current - yaw.current) * (1 - Math.exp(-delta * TURN_SPEED));
    if (Math.abs(goal.current - yaw.current) < 1e-4) yaw.current = goal.current;

    const l = last.current;
    if (!l.dirty && l.yaw === yaw.current && l.width === size.width && l.height === size.height) return;
    // ablakméret-változáskor (pl. a telefon elforgatásakor) a kivágás is a képen belül maradjon
    clampView(view.current, size);
    fit(camera, size, yaw.current, view.current);
    last.current = { yaw: yaw.current, width: size.width, height: size.height, dirty: false };
  });

  return null;
}
