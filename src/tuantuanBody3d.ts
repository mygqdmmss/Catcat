import * as THREE from 'three';
import type { CollieKit } from './tuantuanFur3d';

type Coat = 'merle' | 'white' | 'shadow' | 'silver';
type Rings = Parameters<CollieKit['loft']>[2];
type Brush = (z: number, angle: number) => { white: number; shade: number; lift: number; feather: number };
const ease = THREE.MathUtils.smoothstep;

// Paint on the actual coat and lift its section around a few flowing locks.
// No intersection line between two ellipsoids at the shoulder, sock or tail tip.
function brushCoat(mesh: THREE.Mesh, whiteCoat: THREE.MeshBasicMaterial, brush: Brush): void {
  const geom = mesh.geometry;
  const pos = geom.getAttribute('position');
  const rgba = new Float32Array(pos.count * 4);
  const feathers = new Float32Array(pos.count);
  const ivory = new THREE.Color('#faf5e9');
  let begin = 0;
  while (begin < pos.count) {
    let end = begin + 1, bottom = pos.getY(begin), top = bottom;
    const z = pos.getZ(begin);
    while (end < pos.count && Math.abs(pos.getZ(end) - z) < .00001) {
      bottom = Math.min(bottom, pos.getY(end));
      top = Math.max(top, pos.getY(end));
      end++;
    }
    const cy = (bottom + top) * .5, ry = Math.max(.001, (top - bottom) * .5);
    const rx = Math.max(.001, Math.abs(pos.getX(begin)));
    for (let i = begin; i < end; i++) {
      const x = pos.getX(i), y = pos.getY(i) - cy;
      const angle = Math.atan2(y / ry, x / rx);
      const { white, shade, lift, feather } = brush(z, angle);
      pos.setXYZ(i, x * (1 + lift), cy + y * (1 + lift), z);
      rgba.set([ivory.r * shade, ivory.g * shade, ivory.b * shade, white], i * 4);
      feathers[i] = feather;
    }
    begin = end;
  }
  pos.needsUpdate = true;
  geom.computeVertexNormals();
  geom.setAttribute('color', new THREE.BufferAttribute(rgba, 4));
  geom.setAttribute('feather', new THREE.BufferAttribute(feathers, 1));
  mesh.add(new THREE.Mesh(geom, whiteCoat));
}

/** Dog faces +Z. Limb pivots are ordered fore-left, fore-right, hind-left, hind-right. */
export function buildTuantuanBody(root: THREE.Group, kit: CollieKit): {
  legs: THREE.Group[];
  tail: THREE.Group;
} {
  // The withers and rump sit higher than the loin; the underside tucks up
  // behind the deep ribcage. A single surface carries the merle across the back.
  const torso = kit.loft(root, 'merle', [
    [-1.85, -.43, .025, .04], [-1.77, -.45, .19, .22],
    [-1.62, -.46, .30, .33], [-1.47, -.46, .34, .34],
    [-1.28, -.45, .31, .30], [-1.08, -.45, .28, .285],
    [-.88, -.47, .30, .32], [-.70, -.47, .325, .35],
    [-.57, -.455, .337, .374], [-.46, -.43, .329, .396],
    [-.35, -.39, .305, .412], [-.26, -.345, .289, .404],
    [-.15, -.265, .264, .36], [-.04, -.20, .222, .30],
    [.045, -.17, .174, .23], [.107, -.185, .122, .152],
    [.147, -.203, .056, .075], [.166, -.196, .007, .012],
  ]);
  const whiteCoat = new THREE.MeshBasicMaterial({
    vertexColors: true, transparent: true, depthWrite: false,
    polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1,
  });
  // Vary the density across flowing locks. The short wrist fur and the long
  // neck feathering have different texture even where both pieces are ivory.
  whiteCoat.onBeforeCompile = shader => {
    shader.vertexShader = 'attribute float feather; varying float featherAmt; varying vec3 furPos;\n' +
      shader.vertexShader.replace('#include <begin_vertex>',
        '#include <begin_vertex>\nfeatherAmt=feather; furPos=position;');
    shader.fragmentShader = `
      varying float featherAmt;
      varying vec3 furPos;
      float tuftHash(vec2 i) { return fract(sin(dot(i,vec2(34.3,79.1)))*4375.14); }
      float tuftNoise(vec2 p) {
        vec2 i=floor(p), f=fract(p); f=f*f*(3.-2.*f);
        return mix(mix(tuftHash(i),tuftHash(i+vec2(1,0)),f.x),
                   mix(tuftHash(i+vec2(0,1)),tuftHash(i+vec2(1,1)),f.x),f.y);
      }
    ` + shader.fragmentShader.replace('#include <color_fragment>', `
      #include <color_fragment>
      float across=furPos.z-.46*furPos.y+.38*abs(furPos.x)+.045*sin(8.*furPos.y+4.*furPos.z);
      float along=furPos.y+.45*furPos.z;
      float clump=tuftNoise(vec2(26.*across,4.*along));
      float hairs=tuftNoise(vec2(88.*across+1.8*clump,10.*along));
      diffuseColor.rgb*=1.+featherAmt*(.25*(clump-.50)+.16*(hairs-.50));
    `);
  };
  torso.geometry.addEventListener('dispose', () => whiteCoat.dispose());
  brushCoat(torso, whiteCoat, (z, angle) => {
    const sides = Math.abs(Math.cos(angle)), up = Math.sin(angle);
    // The bib runs lower at the breastbone. The dark saddle reaches further
    // forward at the shoulder, with the white mane combed diagonally over it.
    const flow = angle + 1.65 * z + .16 * Math.sin(2.2 * angle - 3 * z);
    const locks = (.5 + .5 * Math.cos(7 * flow)) ** 2;
    const fine = .5 + .5 * Math.cos(14 * flow + .9);
    const edge = -.485 + .20 * sides - .075 * Math.max(0, -up) - .055 * locks;
    const white = ease(z, edge - .032, edge + .031);
    const layer = ease(z, -.56, -.28) * (1 - ease(z, .055, .17));
    const overlap = .5 + .5 * Math.cos(27 * z + 1.7 * Math.sin(2 * angle));
    return {
      white,
      shade: .81 + .11 * up - layer * (.115 * locks + .07 * overlap + .027 * fine),
      lift: layer * (.088 * locks + .032 * fine + .023 * overlap),
      feather: .55 + .45 * layer,
    };
  });
  // Both colours grow from the same skin; its vertex alpha is the white coat mask.
  kit.feather(torso, 'merle', 'body');
  kit.feather(torso, 'white', 'chest');

  // A downward loft reads its rings as [distance down, forward offset, half
  // width, half depth]. This gives actual wrist and hock bends in silhouette.
  function down(parent: THREE.Group, coat: Coat, x: number, y: number, z: number,
    rings: Rings, outward = 0): THREE.Mesh {
    const mesh = kit.loft(parent, coat, rings);
    mesh.position.set(x, y, z);
    mesh.rotation.order = 'ZXY';
    mesh.rotation.set(Math.PI / 2, 0, outward, 'ZXY');
    return mesh;
  }

  const legs: THREE.Group[] = [];
  for (const hind of [false, true]) {
    for (const side of [-1, 1]) {
      const leg = new THREE.Group();
      // A slight natural stagger keeps both light feet readable from the side.
      const z = (hind ? -1.49 : -.41) + side * (hind ? .055 : .035);
      leg.position.set(side * (hind ? .225 : .182), -.425, z);
      root.add(leg);
      legs.push(leg);
      if (hind) {
        // Broad haunch, stifle forward, heel behind. Do not straighten these
        // into a second pair of forelegs when the greeting pose animates.
        down(leg, 'merle', 0, 0, 0, [
          [-.14, -.012, .065, .11], [-.03, -.012, .13, .185],
          [.13, .012, .153, .21], [.29, .084, .137, .178],
          [.43, .135, .104, .115], [.54, .088, .082, .101],
          [.65, -.018, .065, .077], [.72, -.083, .044, .056],
          [.75, -.105, .016, .021],
        ]);
        down(leg, 'white', 0, 0, 0, [
          [.55, .074, .046, .047], [.62, .008, .065, .069],
          [.72, -.084, .066, .076], [.78, -.12, .062, .067],
          [.86, -.12, .056, .056], [.976, -.099, .055, .06],
          [1.010, -.071, .052, .057],
        ]);
      } else {
        const foreleg = down(leg, 'merle', 0, 0, 0, [
          [-.13, 0, .04, .07], [-.035, 0, .085, .098],
          [.12, -.01, .096, .118], [.27, -.045, .095, .119],
          [.42, -.084, .085, .09], [.58, -.075, .066, .069],
          [.76, -.044, .058, .058], [.88, -.025, .058, .060],
          [.976, -.008, .052, .06], [1.01, .012, .052, .055],
        ]);
        brushCoat(foreleg, whiteCoat, (drop, angle) => ({
          white: ease(drop, .29 - .075 * Math.sin(angle), .49 - .075 * Math.sin(angle)),
          shade: .81 + .085 * Math.sin(angle) + .06 * ease(drop, .45, .83),
          lift: 0, feather: .20,
        }));
        // The scapula sits under the ribcage. The elbow emerges gradually
        // toward the planted paw, without a separate shoulder-cap silhouette.
        const upper = foreleg.geometry.getAttribute('position');
        for (let i = 0; i < upper.count; i++) {
          upper.setX(i, upper.getX(i) - side * .052 * (1 - ease(upper.getZ(i), .21, .54)));
        }
        upper.needsUpdate = true;
        foreleg.geometry.computeVertexNormals();
      }
      const footZ = hind ? -.041 : .035;
      kit.oval(leg, 'white', 0, -1.005, footZ, .079, .058, .126);
      for (const toe of [-1, 1]) {
        kit.oval(leg, 'white', toe * .029, -1.025, footZ + .069, .043, .031, .071);
      }
    }
  }

  const tail = new THREE.Group();
  tail.position.set(0, -.36, -1.68);
  root.add(tail);
  // Long, low and feathered. The grey brush is carried below the topline;
  // the substantial white tip lifts slightly, like the outdoor reference.
  const plume = kit.loft(tail, 'merle', [
    [-1.14, -.70, .009, .021], [-1.10, -.727, .06, .087],
    [-1.035, -.747, .099, .13], [-.94, -.759, .128, .165],
    [-.844, -.75, .139, .183], [-.735, -.707, .14, .187],
    [-.63, -.64, .139, .20], [-.53, -.55, .15, .211],
    [-.42, -.435, .145, .19], [-.31, -.29, .128, .17],
    [-.20, -.17, .112, .143], [-.095, -.065, .095, .116],
    [0, 0, .088, .10], [.075, .023, .048, .065],
  ]);
  brushCoat(plume, whiteCoat, (z, angle) => {
    const locks = Math.cos(angle * 6 - z * 3) * .5 + .5;
    const full = ease(-z, .27, .75);
    return {
      white: ease(-z, .66 - .04 * locks, .77 - .04 * locks),
      shade: .85 + .08 * Math.sin(angle) - .06 * locks,
      lift: full * (.085 * locks + .04 * Math.max(0, -Math.sin(angle))),
      feather: .70,
    };
  });
  kit.feather(plume, 'merle', 'tail');
  kit.feather(plume, 'white', 'tail');
  return { legs, tail };
}
