import * as React from 'react';
import { Canvas, useFrame } from '@react-three/fiber';
import * as THREE from 'three';

/**
 * The sealed exam paper inside its three locks (data-driven, drag to rotate).
 *  Ring 1 — Board release: 5 custodian beads, lit as unlock pieces arrive (3 needed).
 *  Ring 2 — Time key: 60 ticks that fill as release time approaches.
 *  Ring 3 — Opening committee: 5 seats, the Board Observer bead is violet.
 * When all three are satisfied and the paper is opened, the rings expand and the paper rises.
 */
export interface VaultSceneProps {
  officials: number;
  timeOk: boolean;
  timeProgress: number;
  committee: number;
  observer: boolean;
  opened: boolean;
}

const CYAN = new THREE.Color('#3ee0ff');
const EMERALD = new THREE.Color('#3ddc97');
const AMBER = new THREE.Color('#f5b544');
const VIOLET = new THREE.Color('#a593ff');
const DIM = new THREE.Color('#1d3442');

function Bead({
  position,
  color,
  lit,
}: {
  position: [number, number, number];
  color: THREE.Color;
  lit: boolean;
}) {
  return (
    <mesh position={position}>
      <sphereGeometry args={[0.075, 16, 16]} />
      <meshStandardMaterial
        color={lit ? color : DIM}
        emissive={lit ? color : DIM}
        emissiveIntensity={lit ? 1.6 : 0.15}
      />
    </mesh>
  );
}

function LockRing({
  radius,
  tilt,
  speed,
  satisfied,
  baseColor,
  children,
  openedRef,
}: {
  radius: number;
  tilt: [number, number, number];
  speed: number;
  satisfied: boolean;
  baseColor: THREE.Color;
  children?: React.ReactNode;
  openedRef: React.MutableRefObject<number>;
}) {
  const ref = React.useRef<THREE.Group>(null);
  const color = satisfied ? EMERALD : baseColor;
  useFrame((_, dt) => {
    if (!ref.current) return;
    ref.current.rotation.z += dt * speed * (1 + openedRef.current * 2.5);
    const s = 1 + openedRef.current * 0.38;
    ref.current.scale.setScalar(s);
  });
  return (
    <group rotation={tilt}>
      <group ref={ref}>
        <mesh>
          <torusGeometry args={[radius, 0.014, 12, 160]} />
          <meshStandardMaterial
            color={color}
            emissive={color}
            emissiveIntensity={satisfied ? 1.4 : 0.55}
            transparent
            opacity={0.9}
          />
        </mesh>
        <mesh>
          <torusGeometry args={[radius + 0.06, 0.004, 8, 160]} />
          <meshBasicMaterial color={color} transparent opacity={0.35} />
        </mesh>
        {children}
      </group>
    </group>
  );
}

function ringPoint(radius: number, i: number, n: number): [number, number, number] {
  const a = (i / n) * Math.PI * 2;
  return [Math.cos(a) * radius, Math.sin(a) * radius, 0];
}

function PaperStack({ openedRef }: { openedRef: React.MutableRefObject<number> }) {
  const ref = React.useRef<THREE.Group>(null);
  useFrame((state) => {
    if (!ref.current) return;
    const t = state.clock.elapsedTime;
    ref.current.position.y = Math.sin(t * 1.2) * 0.04 + openedRef.current * 0.55;
    ref.current.rotation.y = t * 0.25;
  });
  return (
    <group ref={ref}>
      {[0, 1, 2, 3, 4, 5].map((i) => (
        <mesh key={i} position={[0, -0.18 + i * 0.055, 0]} rotation={[0, (i - 2.5) * 0.035, 0]}>
          <boxGeometry args={[1.05, 0.03, 1.42]} />
          <meshStandardMaterial
            color="#e9f4f8"
            emissive="#3ee0ff"
            emissiveIntensity={0.05 + i * 0.01}
            roughness={0.6}
          />
        </mesh>
      ))}
      {/* printed lines on the top sheet */}
      {[0, 1, 2, 3, 4, 5, 6].map((i) => (
        <mesh key={`l${i}`} position={[-0.08, 0.137, -0.5 + i * 0.15]}>
          <boxGeometry args={[i % 3 === 0 ? 0.55 : 0.75, 0.002, 0.022]} />
          <meshBasicMaterial color="#3a5566" />
        </mesh>
      ))}
      {/* holographic seal */}
      <mesh position={[0.3, 0.16, 0.42]} rotation={[0, 0, 0]}>
        <cylinderGeometry args={[0.2, 0.2, 0.035, 48]} />
        <meshPhysicalMaterial
          color="#ffffff"
          metalness={0.85}
          roughness={0.18}
          iridescence={1}
          iridescenceIOR={1.6}
          iridescenceThicknessRange={[120, 900]}
          clearcoat={1}
        />
      </mesh>
    </group>
  );
}

function Particles({ openedRef }: { openedRef: React.MutableRefObject<number> }) {
  const ref = React.useRef<THREE.Points>(null);
  const geometry = React.useMemo(() => {
    const g = new THREE.BufferGeometry();
    const n = 420;
    const pos = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      const r = 2.6 + Math.random() * 1.6;
      const th = Math.random() * Math.PI * 2;
      const ph = Math.acos(2 * Math.random() - 1);
      pos[i * 3] = r * Math.sin(ph) * Math.cos(th);
      pos[i * 3 + 1] = r * Math.cos(ph) * 0.6;
      pos[i * 3 + 2] = r * Math.sin(ph) * Math.sin(th);
    }
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    return g;
  }, []);
  useFrame((_, dt) => {
    if (!ref.current) return;
    ref.current.rotation.y += dt * (0.03 + openedRef.current * 0.25);
    (ref.current.material as THREE.PointsMaterial).opacity = 0.35 + openedRef.current * 0.5;
  });
  return (
    <points ref={ref} geometry={geometry}>
      <pointsMaterial color={CYAN} size={0.025} transparent opacity={0.35} sizeAttenuation />
    </points>
  );
}

function Scene(
  props: VaultSceneProps & { drag: React.MutableRefObject<{ x: number; y: number }> },
) {
  const root = React.useRef<THREE.Group>(null);
  const openedRef = React.useRef(0);
  const allLocks = props.officials >= 3 && props.timeOk && props.committee >= 3 && props.observer;
  useFrame((state, dt) => {
    openedRef.current = THREE.MathUtils.damp(openedRef.current, props.opened ? 1 : 0, 2.2, dt);
    if (!root.current) return;
    const t = state.clock.elapsedTime;
    root.current.rotation.y = THREE.MathUtils.damp(
      root.current.rotation.y,
      props.drag.current.x + t * 0.12,
      4,
      dt,
    );
    root.current.rotation.x = THREE.MathUtils.damp(
      root.current.rotation.x,
      0.32 + props.drag.current.y,
      4,
      dt,
    );
  });
  const ticks = 60;
  const litTicks = Math.round(Math.max(0, Math.min(1, props.timeProgress)) * ticks);
  return (
    <>
      <ambientLight intensity={0.35} />
      <pointLight position={[4, 5, 4]} intensity={40} color="#3ee0ff" />
      <pointLight position={[-5, -2, -3]} intensity={28} color="#a593ff" />
      <pointLight position={[0, 3, -5]} intensity={12} color={allLocks ? '#3ddc97' : '#f5b544'} />
      <group ref={root}>
        <PaperStack openedRef={openedRef} />

        <LockRing
          radius={1.45}
          tilt={[Math.PI / 2, 0, 0]}
          speed={0.22}
          satisfied={props.officials >= 3}
          baseColor={CYAN}
          openedRef={openedRef}
        >
          {[0, 1, 2, 3, 4].map((i) => (
            <Bead
              key={i}
              position={ringPoint(1.45, i, 5)}
              color={EMERALD}
              lit={i < props.officials}
            />
          ))}
        </LockRing>

        <LockRing
          radius={1.8}
          tilt={[Math.PI / 2.6, 0.5, 0]}
          speed={-0.14}
          satisfied={props.timeOk}
          baseColor={AMBER}
          openedRef={openedRef}
        >
          {Array.from({ length: ticks }, (_, i) => {
            const [x, y] = ringPoint(1.8, i, ticks);
            const a = (i / ticks) * Math.PI * 2;
            const lit = props.timeOk || i < litTicks;
            return (
              <mesh key={i} position={[x, y, 0]} rotation={[0, 0, a]}>
                <boxGeometry args={[i % 5 === 0 ? 0.12 : 0.06, 0.012, 0.012]} />
                <meshBasicMaterial color={lit ? (props.timeOk ? EMERALD : AMBER) : DIM} />
              </mesh>
            );
          })}
        </LockRing>

        <LockRing
          radius={2.15}
          tilt={[Math.PI / 1.7, -0.45, 0.2]}
          speed={0.09}
          satisfied={props.committee >= 3 && props.observer}
          baseColor={VIOLET}
          openedRef={openedRef}
        >
          {[0, 1, 2, 3, 4].map((i) => (
            <Bead
              key={i}
              position={ringPoint(2.15, i, 5)}
              color={i === 2 ? VIOLET : EMERALD}
              lit={
                i === 2
                  ? props.observer
                  : [0, 1, 3, 4].indexOf(i) < props.committee - (props.observer ? 1 : 0)
              }
            />
          ))}
        </LockRing>

        <mesh>
          <icosahedronGeometry args={[2.75, 2]} />
          <meshBasicMaterial color={CYAN} wireframe transparent opacity={0.05} />
        </mesh>
        <Particles openedRef={openedRef} />
      </group>
      <primitive
        object={new THREE.PolarGridHelper(3.4, 12, 6, 64, '#12303d', '#0c2230')}
        position={[0, -1.9, 0]}
      />
    </>
  );
}

function hasWebGL(): boolean {
  try {
    const c = document.createElement('canvas');
    return Boolean(c.getContext('webgl2') ?? c.getContext('webgl'));
  } catch {
    return false;
  }
}

function StaticVault(props: VaultSceneProps) {
  const ring = (r: number, ok: boolean, label: string) => (
    <g>
      <circle
        cx="160"
        cy="160"
        r={r}
        fill="none"
        stroke={ok ? '#3ddc97' : '#3ee0ff'}
        strokeWidth="1.5"
        strokeDasharray="4 6"
      />
      <text
        x="160"
        y={160 - r - 6}
        textAnchor="middle"
        fontSize="9"
        fill={ok ? '#3ddc97' : '#8ea6b4'}
      >
        {label}
      </text>
    </g>
  );
  return (
    <svg
      viewBox="0 0 320 320"
      className="h-full w-full"
      role="img"
      aria-label="Sealed exam paper with three locks"
    >
      {ring(70, props.officials >= 3, 'BOARD RELEASE')}
      {ring(105, props.timeOk, 'TIME KEY')}
      {ring(140, props.committee >= 3 && props.observer, 'OPENING COMMITTEE')}
      <rect
        x="130"
        y="135"
        width="60"
        height="50"
        rx="4"
        fill="#e9f4f8"
        opacity={props.opened ? 1 : 0.75}
      />
    </svg>
  );
}

export default function VaultScene(props: VaultSceneProps) {
  const drag = React.useRef({ x: 0, y: 0 });
  const start = React.useRef<{ x: number; y: number; dx: number; dy: number } | null>(null);
  const [webgl] = React.useState(() => typeof document !== 'undefined' && hasWebGL());
  if (!webgl) return <StaticVault {...props} />;
  return (
    <div
      className="h-full w-full cursor-grab active:cursor-grabbing"
      onPointerDown={(e) => {
        start.current = { x: e.clientX, y: e.clientY, dx: drag.current.x, dy: drag.current.y };
        (e.target as Element).setPointerCapture?.(e.pointerId);
      }}
      onPointerMove={(e) => {
        if (!start.current) return;
        drag.current.x = start.current.dx + (e.clientX - start.current.x) * 0.01;
        drag.current.y = Math.max(
          -0.6,
          Math.min(0.6, start.current.dy + (e.clientY - start.current.y) * 0.006),
        );
      }}
      onPointerUp={() => (start.current = null)}
      onPointerLeave={() => (start.current = null)}
    >
      <Canvas
        camera={{ position: [0, 1.4, 6.4], fov: 40 }}
        dpr={[1, 2]}
        gl={{ antialias: true, alpha: true }}
      >
        <Scene {...props} drag={drag} />
      </Canvas>
    </div>
  );
}
