interface Vector { x: number; y: number; z: number }
interface SurfacePoint { position: Vector; normal: Vector; tint: number }
export interface TorusCell { character: string; color: string }

const surface: SurfacePoint[] = [];
const shades = '.,:;=+*#%@';
const purple = [153, 99, 255] as const;
const blue = [71, 157, 255] as const;

// Sample an actual torus once; rotate both its surface and normals each frame.
for (let ring = 0; ring < Math.PI * 2; ring += 0.045) {
  for (let tube = 0; tube < Math.PI * 2; tube += 0.11) {
    const radius = 1 + 0.36 * Math.cos(tube);
    surface.push({
      position: { x: radius * Math.cos(ring), y: radius * Math.sin(ring), z: 0.36 * Math.sin(tube) },
      normal: { x: Math.cos(tube) * Math.cos(ring), y: Math.cos(tube) * Math.sin(ring), z: Math.sin(tube) },
      tint: (Math.cos(ring) + 1) / 2,
    });
  }
}

export function renderTorus(angle: number, width: number, height: number): TorusCell[][] {
  const cells = Array.from({ length: height }, () => Array.from({ length: width }, () => ({ character: ' ', color: '#000000' })));
  const depth = new Float64Array(width * height);
  const camera = 4.7;
  const scale = (height - 1) * 0.5 * (camera - 0.9) / 1.45;
  const yawCos = Math.cos(angle);
  const yawSin = Math.sin(angle);
  const tilt = 0.3 + Math.sin(angle * 0.5) * 0.15;
  const tiltCos = Math.cos(tilt);
  const tiltSin = Math.sin(tilt);
  const rotate = (point: Vector): Vector => {
    const x = yawCos * point.x + yawSin * point.z;
    const z = -yawSin * point.x + yawCos * point.z;
    return { x, y: tiltCos * point.y - tiltSin * z, z: tiltSin * point.y + tiltCos * z };
  };

  for (const point of surface) {
    const position = rotate(point.position);
    const inverseDepth = 1 / (camera - position.z);
    // Terminal cells are approximately twice as tall as they are wide.
    const x = Math.round((width - 1) / 2 + position.x * scale * 2 * inverseDepth);
    const y = Math.round((height - 1) / 2 + position.y * scale * inverseDepth);
    if (x < 0 || x >= width || y < 0 || y >= height) continue;
    const index = y * width + x;
    if (inverseDepth <= depth[index]!) continue;
    depth[index] = inverseDepth;

    const normal = rotate(point.normal);
    const diffuse = Math.max(0, normal.x * -0.36 + normal.y * -0.48 + normal.z * 0.8);
    const specular = Math.pow(Math.max(0, normal.x * -0.2 + normal.y * -0.27 + normal.z * 0.942), 24);
    const light = Math.min(1, 0.22 + diffuse * 0.65 + specular * 0.45);
    const color = purple.map((channel, i) => {
      const material = channel + (blue[i]! - channel) * point.tint;
      return Math.min(255, Math.round(material * light + 255 * specular * 0.18)).toString(16).padStart(2, '0');
    }).join('');
    cells[y]![x] = { character: shades[Math.min(shades.length - 1, Math.floor(light * shades.length))]!, color: `#${color}` };
  }
  return cells;
}
