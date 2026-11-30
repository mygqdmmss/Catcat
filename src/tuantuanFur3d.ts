import * as THREE from 'three';

export type CollieRing = readonly [z: number, centerY: number, xRadius: number, yRadius: number];
type Coat = 'merle' | 'face' | 'ear' | 'white' | 'shadow' | 'silver' | 'lining' | 'nose' | 'nostril'
  | 'lip' | 'iris' | 'pupil' | 'sclera' | 'glint';
type Region = 'body' | 'chest' | 'tail' | 'head' | 'ear';
const swatches: Record<Coat, string> = {
  merle: '#776e6c', face: '#776e6c', ear: '#635857', white: '#faf7ed', shadow: '#55494a', silver: '#92898a',
  lining: '#856e70', nose: '#604145', nostril: '#34272b', lip: '#503b3f',
  iris: '#755345', pupil: '#2c2527', sclera: '#e2d7cf', glint: '#fffaf1',
};

function material(coat: Coat): THREE.ShaderMaterial {
  const defines: Record<string, number> = {};
  if (coat === 'merle' || coat === 'face' || coat === 'ear') defines.MERLE = 1;
  if (coat === 'ear') defines.EAR = 1;
  if (['merle','face','ear','white','silver','shadow'].includes(coat)) defines.FUR = 1;
  if (coat === 'face') defines.FACE = 1;
  if (coat === 'nose' || coat === 'iris' || coat === 'pupil') defines.GLOSS = 1;
  return new THREE.ShaderMaterial({
    defines,
    uniforms: {
      base: { value: new THREE.Color(swatches[coat]) },
      charcoal: { value: new THREE.Color('#51474a') },
      silver: { value: new THREE.Color('#a09695') },
      ivory: { value: new THREE.Color(swatches.white) },
    },
    vertexShader: `
      varying vec3 local, norm, towardEye;
      varying vec3 localNormal;
      void main() {
        local = position;
        localNormal = normal;
        vec4 eye = modelViewMatrix * vec4(position,1.);
        norm = normalMatrix * normal;
        towardEye = -eye.xyz;
        gl_Position = projectionMatrix * eye;
      }`,
    fragmentShader: `
      uniform vec3 base, charcoal, silver, ivory;
      varying vec3 local, norm, towardEye;
      varying vec3 localNormal;
      float hash(vec3 p) {
        p = fract(p * .3183099 + vec3(.13,.37,.72));
        p += dot(p,p.yzx+19.19);
        return fract((p.x+p.y)*p.z);
      }
      float noise3(vec3 p) {
        vec3 i=floor(p), f=fract(p);
        f=f*f*(3.-2.*f);
        return mix(mix(mix(hash(i),hash(i+vec3(1,0,0)),f.x),
                       mix(hash(i+vec3(0,1,0)),hash(i+vec3(1,1,0)),f.x),f.y),
                   mix(mix(hash(i+vec3(0,0,1)),hash(i+vec3(1,0,1)),f.x),
                       mix(hash(i+vec3(0,1,1)),hash(i+vec3(1,1,1)),f.x),f.y),f.z);
      }
      void main() {
        vec3 p=local, c=base;
        #ifdef MERLE
          // Broad broken islands with soft feathered edges, visible even at desktop scale.
          vec3 q=p*vec3(4.8,5.,3.5)+vec3(7.1,8.3,2.);
          float broken=.58*noise3(q)+.29*noise3(q*2.8)+.13*noise3(q*7.3);
          float strands=noise3(p*vec3(43.,39.,15.));
          c=mix(silver,base,smoothstep(.30,.54,broken));
          c=mix(c,charcoal,smoothstep(.48,.58,broken+.10*(strands-.5)));
          #ifdef EAR
            float fold=smoothstep(.30,.93,localNormal.z)*smoothstep(.018,.095,p.y);
            c=mix(c,charcoal,.62+.24*fold);
          #endif
          #ifdef FACE
            vec2 eye=(vec2(abs(p.x),p.y)-vec2(.235,.101))/vec2(.148,.105);
            float mask=(1.-smoothstep(.58,1.55,length(eye)))*smoothstep(.04,.23,p.z);
            c=mix(c,charcoal,.65*mask);
            float muzzle=smoothstep(.286,.43,p.z);
            float width=.087+.060*smoothstep(.00,.28,p.y)+.050*muzzle;
            float drift=.013*sin(p.z*8.5+.4)+.008*(strands-.5);
            float blaze=1.-smoothstep(width-.010,width+.012,abs(p.x-drift));
            blaze*=smoothstep(-.29,-.13,p.z+.35*p.y);
            float jaw=(1.-smoothstep(-.20,-.11,p.y))*.56*smoothstep(.08,.29,p.z);
            c=mix(c,ivory,max(blaze,max(muzzle,jaw)));
          #endif
        #endif
        #ifdef FUR
          vec3 stroke=vec3(1.3*p.x+.16*p.z,.30*p.y+.09*p.x,.80*p.z-.15*p.y);
          float fiber=noise3(stroke*102.);
          c*=1.+.17*(fiber-.5)*(1.-smoothstep(.018,.06,length(fwidth(p))));
        #endif
        vec3 n=normalize(norm), v=normalize(towardEye), light=normalize(vec3(-.42,.73,.64));
        float key=max(0.,dot(n,light)), rim=pow(1.-max(0.,dot(n,v)),3.);
        c*=.56+.39*key+.062*max(0.,n.x)+.04*rim;
        #ifdef GLOSS
          c+=vec3(.052,.045,.041)*pow(max(0.,dot(n,normalize(light+v))),19.);
        #endif
        gl_FragColor=vec4(c,1.);
        #include <colorspace_fragment>
      }`,
  });
}

/** Model-space sections across the dog's longitudinal axis. Both profile and normals stay
 * continuous between skull and muzzle, or between hip, ribs and the narrower shoulder. */
function sectionGeometry(rings: readonly CollieRing[]): THREE.BufferGeometry {
  const curve = (yRadius: boolean) => new THREE.CatmullRomCurve3(
    rings.map(([z,y,rx,ry]) => new THREE.Vector3(z,y,yRadius ? ry : rx)),
    false, 'catmullrom', .34,
  );
  const width = curve(false), height = curve(true);
  const sides = 40, sections = (rings.length-1)*4;
  const vertices: number[] = [], indices: number[] = [];
  for (let i=0; i<=sections; ++i) {
    const a=width.getPoint(i/sections), b=height.getPoint(i/sections);
    for (let j=0; j<sides; ++j) {
      const angle=j*2*Math.PI/sides;
      vertices.push(Math.max(.001,a.z)*Math.cos(angle),a.y+Math.max(.001,b.z)*Math.sin(angle),a.x);
      if (i===sections) continue;
      const k=i*sides+j, l=i*sides+(j+1)%sides;
      indices.push(k,l,k+sides,l,l+sides,k+sides);
    }
  }
  const geo=new THREE.BufferGeometry();
  geo.setAttribute('position',new THREE.Float32BufferAttribute(vertices,3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

export class CollieKit {
  private readonly sphere = new THREE.SphereGeometry(1,32,24);
  private readonly geometries = new Set<THREE.BufferGeometry>([this.sphere]);
  private readonly materials = new Map<Coat,THREE.ShaderMaterial>();
  private readonly strandMaterials = new Map<Coat,THREE.ShaderMaterial>();

  mesh(parent: THREE.Object3D, coat: Coat, geo: THREE.BufferGeometry): THREE.Mesh {
    this.geometries.add(geo);
    let mat=this.materials.get(coat);
    if (!mat) { mat=material(coat); this.materials.set(coat,mat); }
    const mesh=new THREE.Mesh(geo,mat);
    parent.add(mesh);
    return mesh;
  }

  oval(parent: THREE.Object3D, coat: Coat, x: number, y: number, z: number, rx: number, ry: number, rz: number): THREE.Mesh {
    const mesh=this.mesh(parent,coat,this.sphere);
    mesh.position.set(x,y,z);
    mesh.scale.set(rx,ry,rz);
    return mesh;
  }

  loft(parent: THREE.Object3D, coat: Coat, rings: readonly CollieRing[]): THREE.Mesh {
    return this.mesh(parent,coat,sectionGeometry(rings));
  }

  line(parent: THREE.Object3D, coat: Coat, points: THREE.Vector3[], width: number): void {
    const path=new THREE.CatmullRomCurve3(points);
    this.mesh(parent,coat,new THREE.TubeGeometry(path,16,width,6,false));
  }

  /** Narrow, tapered locks lie along the surface. At the silhouette they break the smooth
   * mesh edge in the direction the coat actually grows, particularly on the ruff and brush. */
  feather(mesh: THREE.Mesh, coat: Coat, region: Region): void {
    const geo=mesh.geometry, pos=geo.getAttribute('position'), normals=geo.getAttribute('normal');
    const tint=geo.getAttribute('color');
    const indices=geo.getIndex();
    if (!indices) return;
    const density={body:1800,chest:2350,tail:2300,head:2300,ear:3400}[region];
    const baseLength={body:.062,chest:.135,tail:.135,head:.018,ear:.072}[region];
    let seed=731+indices.count;
    const random=() => { seed=(Math.imul(seed,1664525)+1013904223)>>>0; return seed/4294967296; };
    const a=new THREE.Vector3(), b=new THREE.Vector3(), c=new THREE.Vector3();
    const ab=new THREE.Vector3(), ac=new THREE.Vector3(), cross=new THREE.Vector3();
    const nA=new THREE.Vector3(), nB=new THREE.Vector3(), nC=new THREE.Vector3();
    const root=new THREE.Vector3(), n=new THREE.Vector3(), flow=new THREE.Vector3(), sideways=new THREE.Vector3();
    const strandPoint=new THREE.Vector3();
    const p:number[]=[], ns:number[]=[], triangles:number[]=[];
    for(let i=0;i<indices.count;i+=3){
      const ia=indices.getX(i),ib=indices.getX(i+1),ic=indices.getX(i+2);
      a.fromBufferAttribute(pos,ia); b.fromBufferAttribute(pos,ib); c.fromBufferAttribute(pos,ic);
      ab.subVectors(b,a); ac.subVectors(c,a);
      const amount=cross.crossVectors(ab,ac).length()*.5*density;
      const count=Math.floor(amount)+(random()<amount%1?1:0);
      nA.fromBufferAttribute(normals,ia); nB.fromBufferAttribute(normals,ib); nC.fromBufferAttribute(normals,ic);
      for(let j=0;j<count;j++){
        let u=random(),v=random();
        if(u+v>1){u=1-u;v=1-v;}
        if(tint?.itemSize===4){
          const white=tint.getW(ia)*(1-u-v)+tint.getW(ib)*u+tint.getW(ic)*v;
          if((coat==='white') !== (white>=.5)) continue;
        }
        root.copy(a).addScaledVector(ab,u).addScaledVector(ac,v);
        n.copy(nA).multiplyScalar(1-u-v).addScaledVector(nB,u).addScaledVector(nC,v).normalize();
        const cheek=THREE.MathUtils.smoothstep(Math.abs(root.x),.13,.31)
          *(1-THREE.MathUtils.smoothstep(root.z,-.04,.23))*(1-THREE.MathUtils.smoothstep(root.y,.03,.22));
        if(region==='head' && (root.z>.30 || (root.z>.13 && root.y>.055))) continue;
        const length=(baseLength+(region==='head'?.098*cheek:0))*(.56+.73*random());
        const side=Math.sign(root.x);
        if(region==='head' || region==='ear') flow.set(side*(region==='ear'?.63:.30),-.54,-.70);
        else if(region==='chest') flow.set(side*.18,-1,-.15);
        else if(region==='tail') flow.set(side*.11,-.58,-.94);
        else flow.set(side*.12,-.34,-.95);
        flow.addScaledVector(n,-flow.dot(n)).normalize();
        sideways.crossVectors(n,flow).normalize();
        flow.addScaledVector(sideways,(random()-.5)*.30).normalize();
        const halfWidth=length*(.037+.035*random());
        const lift=length*(region==='chest' || region==='ear'?.34:.24);
        const at=p.length/3;
        const vertex=(along:number,out:number,spread:number) => {
          const pt=strandPoint.copy(root).addScaledVector(flow,length*along).addScaledVector(n,out*lift)
            .addScaledVector(sideways,halfWidth*spread);
          p.push(pt.x,pt.y,pt.z); ns.push(n.x,n.y,n.z);
        };
        vertex(0,-.13,-.66);vertex(0,-.13,.66);
        vertex(.43,.66,-1);vertex(.43,.66,1);vertex(1,.84,0);
        triangles.push(at,at+2,at+1,at+1,at+2,at+3,at+2,at+4,at+3);
      }
    }
    const locks=new THREE.BufferGeometry();
    locks.setAttribute('position',new THREE.Float32BufferAttribute(p,3));
    locks.setAttribute('normal',new THREE.Float32BufferAttribute(ns,3));
    locks.setIndex(triangles);
    this.geometries.add(locks);
    let mat=this.strandMaterials.get(coat);
    if(!mat){mat=material(coat);mat.side=THREE.DoubleSide;this.strandMaterials.set(coat,mat);}
    mesh.add(new THREE.Mesh(locks,mat));
  }

  dispose(): void {
    for (const g of this.geometries) g.dispose();
    for (const m of this.materials.values()) m.dispose();
    for (const m of this.strandMaterials.values()) m.dispose();
    this.geometries.clear();
    this.materials.clear();
    this.strandMaterials.clear();
  }
}
