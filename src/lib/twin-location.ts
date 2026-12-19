/**
 * Where am I, and how do I get back? (#706)
 *
 * Pure helpers behind the twin's location readout. They exist as plain functions — not
 * inside the React component — because the thing worth testing is the arithmetic and the
 * parsing, and a component test would only prove that a div rendered.
 *
 * The motivating problem is not navigation, it is REPRODUCIBILITY: "I can't walk up the
 * stairs of the more detailed GLB imports" is not actionable without knowing which
 * building. A coordinate the player can copy out of the game turns a report into something
 * a test harness can be pointed at.
 */

/** Minimal shape needed to name a nearby landmark; matches `WarehouseModelEntry`. */
export interface NearbyEntry {
  slug: string;
  title: string;
  x: number;
  z: number;
}

export interface Nearest {
  entry: NearbyEntry;
  /** Horizontal distance, metres. */
  distance: number;
}

/**
 * Closest landmark to an ENU point, or null when there are none.
 *
 * Plain linear scan: `chatt` places 129 models and this runs a few times a second at most.
 * A spatial index here would be complexity with no measurable payoff.
 */
export function nearestLandmark(
  entries: readonly NearbyEntry[],
  x: number,
  z: number
): Nearest | null {
  let best: Nearest | null = null;
  for (const entry of entries) {
    const dx = entry.x - x;
    const dz = entry.z - z;
    const distance = Math.hypot(dx, dz);
    if (!best || distance < best.distance) best = { entry, distance };
  }
  return best;
}

/** Six decimal places ≈ 0.11 m — finer than the player can stand, and stable to read. */
export function formatLatLon(lat: number, lon: number): string {
  return `${lat.toFixed(6)}, ${lon.toFixed(6)}`;
}

/** Deep link to the exact point on OpenStreetMap, where the source data lives. */
export function osmUrl(lat: number, lon: number): string {
  return `https://www.openstreetmap.org/?mlat=${lat.toFixed(6)}&mlon=${lon.toFixed(6)}#map=19/${lat.toFixed(6)}/${lon.toFixed(6)}`;
}

/**
 * Parse `?at=lat,lon`, returning null for anything malformed.
 *
 * STRICT ON PURPOSE. This value becomes a spawn point. A silently-coerced `NaN` would put
 * the player outside the world with no error — the same class of failure as the `?? 0`
 * spawn height that shipped the player 33 m underground twice (#651). Null means "ignore
 * the parameter and spawn normally", which is always recoverable.
 */
export function parseAtParam(
  search: string
): { lat: number; lon: number } | null {
  const raw = new URLSearchParams(search).get('at');
  if (!raw) return null;
  const parts = raw.split(',');
  if (parts.length !== 2) return null;
  // `Number('')` is 0, not NaN, so an empty half ("35.0,") would silently become longitude
  // zero — a spawn point in the Gulf of Guinea. Reject blanks before converting.
  if (parts.some((p) => p.trim() === '')) return null;
  const lat = Number(parts[0]);
  const lon = Number(parts[1]);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  if (lat < -90 || lat > 90 || lon < -180 || lon > 180) return null;
  return { lat, lon };
}

/**
 * A full camera pose: where the camera is, which way it faces, and its lens.
 *
 * `h` is metres in the twin's own vertical frame — the SAME numbers the ground sampler and
 * the walk controller use — not height above sea level. `heading` is a compass bearing in
 * degrees (0 = north, 90 = east), `pitch` is degrees above the horizon (negative looks
 * down) and `fov` is the vertical field of view in degrees.
 */
export interface CameraPose {
  lat: number;
  lon: number;
  h: number;
  heading: number;
  pitch: number;
  fov: number;
}

const DEG = 180 / Math.PI;

/**
 * The twin's ENU frame has +x east and +z SOUTH, and the three.js camera looks down -z at
 * yaw 0, so yaw 0 faces north and a positive yaw turns the view to the WEST. A compass
 * bearing runs the other way, hence the sign flip.
 */
export function yawToHeading(yaw: number): number {
  const deg = (-yaw * DEG) % 360;
  return deg < 0 ? deg + 360 : deg;
}

export function headingToYaw(heading: number): number {
  return -heading / DEG;
}

/** The `?pose=` payload: `lat,lon,h,heading,pitch,fov`, at the precision a person can use. */
export function formatPoseParam(p: CameraPose): string {
  return [
    p.lat.toFixed(6),
    p.lon.toFixed(6),
    p.h.toFixed(1),
    p.heading.toFixed(1),
    p.pitch.toFixed(1),
    p.fov.toFixed(1),
  ].join(',');
}

/**
 * Parse `?pose=lat,lon,h,heading,pitch,fov`, returning null for anything malformed.
 *
 * Strict for the same reason `parseAtParam` is: the value becomes where the camera spawns,
 * and a silently coerced NaN or blank-as-zero puts it outside the world. Null means
 * "ignore the parameter and spawn normally". The ranges also keep a hand-edited link from
 * producing an impossible lens (fov 0 or 180) or a camera in space.
 */
export function parsePoseParam(search: string): CameraPose | null {
  const raw = new URLSearchParams(search).get('pose');
  if (!raw) return null;
  const parts = raw.split(',');
  if (parts.length !== 6) return null;
  if (parts.some((p) => p.trim() === '')) return null;
  const [lat, lon, h, heading, pitch, fov] = parts.map(Number);
  if (![lat, lon, h, heading, pitch, fov].every(Number.isFinite)) return null;
  if (lat < -90 || lat > 90 || lon < -180 || lon > 180) return null;
  if (h < -500 || h > 10000) return null;
  if (heading < 0 || heading > 360) return null;
  if (pitch < -90 || pitch > 90) return null;
  if (fov < 5 || fov > 120) return null;
  return { lat, lon, h, heading: heading % 360, pitch, fov };
}

export interface MarkerInput {
  lat: number;
  lon: number;
  /** ENU metres, for driving a controller straight at the spot. */
  x: number;
  z: number;
  near?: string | null;
  note?: string;
  /** Path prefix of the running app, e.g. `/geoLARP`. */
  basePath?: string;
  /** Site slug, e.g. `chatt`. */
  slug: string;
  /** The camera's full pose. When present the marker also carries it, and its return link
   *  reopens that exact camera (`?pose=`) instead of just that spot (`?at=`). */
  pose?: CameraPose;
}

/**
 * The paste-ready block a marker produces.
 *
 * Deliberately plain text rather than JSON: it is written to be pasted into a chat message
 * and read by a person, and it carries BOTH the lat/long (which a human and a map
 * understand) and the raw ENU metres (which the physics harness consumes directly).
 */
export function markerBlock({
  lat,
  lon,
  x,
  z,
  near,
  note,
  basePath = '',
  slug,
  pose,
}: MarkerInput): string {
  const lines = [
    `found: ${note?.trim() || 'spot'}`,
    formatLatLon(lat, lon),
    `ENU ${x.toFixed(1)}, ${z.toFixed(1)}`,
  ];
  if (near) lines.push(`near: ${near}`);
  if (pose) {
    lines.push(
      `camera: height ${pose.h.toFixed(1)} m, heading ${pose.heading.toFixed(1)}°, ` +
        `pitch ${pose.pitch.toFixed(1)}°, fov ${pose.fov.toFixed(1)}°`
    );
    lines.push(
      `return: ${basePath}/${slug}/?diorama&walk&pose=${formatPoseParam(pose)}`
    );
  } else {
    lines.push(
      `return: ${basePath}/${slug}/?diorama&walk&at=${lat.toFixed(6)},${lon.toFixed(6)}`
    );
  }
  return lines.join('\n');
}
