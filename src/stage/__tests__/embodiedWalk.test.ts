import { describe, it, expect } from 'vitest';
import { PerspectiveCamera } from 'three';
import { chaseBackDir, makeWalkMove } from '../embodiedWalk';
import { Rig } from '../Rig';

// The camera's forward vector for cam.rotation.set(pitch, yaw, 0, 'YXZ')
// (see Rig._walk) — the reference the chase cam must sit OPPOSITE to.
function cameraForward(yaw: number, pitch: number) {
  const cp = Math.cos(pitch);
  return { x: -Math.sin(yaw) * cp, y: Math.sin(pitch), z: -Math.cos(yaw) * cp };
}

describe('chaseBackDir — third-person chase-cam placement', () => {
  const cases: Array<[number, number]> = [
    [0, 0],
    [Math.PI / 2, 0],
    [Math.PI, 0],
    [-Math.PI / 3, 0],
    [0, -0.15], // default gaze (slightly down)
    [1.2, -0.4],
    [-2.0, 0.5],
  ];

  it('is always a unit vector (cameraDistance raycast needs a unit dir)', () => {
    for (const [yaw, pitch] of cases) {
      const b = chaseBackDir(yaw, pitch);
      expect(Math.hypot(b.x, b.y, b.z)).toBeCloseTo(1, 6);
    }
  });

  it('is exactly the negation of the camera forward → player stays centred', () => {
    // camera = eye + back·chaseBackDir sits behind the player; the player then
    // lies at distance `back` straight along the camera forward = screen centre.
    for (const [yaw, pitch] of cases) {
      const f = cameraForward(yaw, pitch);
      const b = chaseBackDir(yaw, pitch);
      expect(b.x).toBeCloseTo(-f.x, 6);
      expect(b.y).toBeCloseTo(-f.y, 6);
      expect(b.z).toBeCloseTo(-f.z, 6);
    }
  });

  it('at level gaze sits directly behind at eye height (0,0,1 for yaw 0)', () => {
    const b = chaseBackDir(0, 0);
    expect(b.x).toBeCloseTo(0, 6);
    expect(b.y).toBeCloseTo(0, 6);
    expect(b.z).toBeCloseTo(1, 6);
  });

  it('looking DOWN lifts the camera (positive y) so it looks down at the body', () => {
    const b = chaseBackDir(0, -0.5); // pitch negative = looking down
    expect(b.y).toBeGreaterThan(0);
  });
});

/**
 * The walk and ride key map is a CONTRACT, and the fly camera shares the same keys (WASD,
 * Space, C, Shift). This pins the map so a change for the photo camera cannot quietly move a
 * walking or riding binding (the fly camera adds F, Q, H and the wheel; it takes none away).
 */
describe('walk/ride key map is unchanged by the fly camera', () => {
  function drive(keys: string[], opts: { fly?: boolean } = {}) {
    const cam = new PerspectiveCamera(72, 1.6, 1, 2400);
    const dom = {
      addEventListener() {},
      removeEventListener() {},
      requestPointerLock() {},
    } as unknown as HTMLElement;
    const rig = new Rig(cam, dom);
    rig.setMode('walk');
    rig.yaw = 0.7;
    let input: Record<string, unknown> = {};
    let steps = 0;
    const ctrl = {
      setInput: (i: Record<string, unknown>) => {
        input = i;
      },
      step: () => {
        steps++;
      },
      eyePosition: (o: { x: number; y: number; z: number }) => o,
      riding: false,
      facingYaw: 0,
      movedThisFrame: 0,
      grounded: true,
      groundSurfaceName: 'dirt',
      gait: 'walk',
      dustScale: 1,
      bobScale: 1,
      position: { x: 0, y: 0, z: 0 },
    };
    rig.walkMove = makeWalkMove(ctrl as never, {
      viewRef: { current: 'first' },
      stepAudio: () => false,
      emitDust: () => {},
      tickDust: () => {},
      applyCameraFeel: () => {},
    });
    for (const k of keys) rig.setVKey(k, true);
    if (opts.fly) rig.enterFly();
    rig.update(0.016);
    return { input, steps };
  }

  it('maps W/S, A/D, Space, Shift, C, X and B exactly as before', () => {
    const { input, steps } = drive([
      'KeyW',
      'KeyD',
      'Space',
      'ShiftLeft',
      'KeyC',
      'KeyX',
      'KeyB',
    ]);
    expect(steps).toBe(1);
    expect(input).toEqual({
      forward: 1,
      right: 1,
      jump: true,
      sprint: true,
      crouch: true,
      prone: true,
      mount: true,
      yaw: 0.7,
    });
    expect(drive(['KeyS', 'KeyA']).input).toMatchObject({
      forward: -1,
      right: -1,
    });
  });

  it('the keys the fly camera adds (F, Q, H) do nothing to walking or riding', () => {
    const idle = drive([]).input;
    expect(drive(['KeyF', 'KeyQ', 'KeyH']).input).toEqual(idle);
  });

  it('while flying the controller is never stepped, so the walker and the bike stay put', () => {
    expect(drive(['KeyW', 'KeyB'], { fly: true }).steps).toBe(0);
  });
});
