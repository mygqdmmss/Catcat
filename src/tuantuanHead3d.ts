import * as THREE from 'three';
import { CollieKit } from './tuantuanFur3d';

const point = (x:number,y:number,z:number) => new THREE.Vector3(x,y,z);

/** The pinna fans out from the crown, then turns forward and down at the last third. */
function foldedEar(side: number): THREE.BufferGeometry {
  const sections=[
    [0,-.054,-.026,.060,.035], [.013,-.009,-.029,.090,.048],
    [.039,.061,-.051,.102,.043], [.061,.124,-.066,.085,.039],
    [.076,.174,-.060,.062,.031], [.089,.195,-.042,.046,.026],
    [.104,.188,-.017,.038,.020], [.122,.158,.006,.031,.018],
    [.145,.126,.026,.015,.012], [.154,.112,.031,.003,.004],
  ];
  const sides=24, positions:number[]=[], indices:number[]=[];
  for (let i=0;i<sections.length;i++) {
    const [x,y,z,rx,rz]=sections[i];
    const prev=sections[Math.max(0,i-1)], next=sections[Math.min(sections.length-1,i+1)];
    const tangent=point(side*(next[0]-prev[0]),next[1]-prev[1],next[2]-prev[2]).normalize();
    const across=point(1,0,0).addScaledVector(tangent,-tangent.x).normalize();
    const thick=tangent.clone().cross(across).normalize();
    for(let j=0;j<sides;j++) {
      const a=2*Math.PI*j/sides;
      const pnt=point(side*x,y,z).addScaledVector(across,rx*Math.cos(a)).addScaledVector(thick,rz*Math.sin(a));
      positions.push(pnt.x,pnt.y,pnt.z);
      if(i===sections.length-1) continue;
      const p=i*sides+j, q=i*sides+(j+1)%sides;
      indices.push(p,q,p+sides,q,q+sides,p+sides);
    }
  }
  const geo=new THREE.BufferGeometry();
  geo.setAttribute('position',new THREE.Float32BufferAttribute(positions,3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

export function buildTuantuanHead(head:THREE.Group, kit:CollieKit) {
  const eyes:THREE.Group[]=[], ears:THREE.Group[]=[];
  // One continuous surface from the occiput to the white bridge and the end of the muzzle.
  const skull=kit.loft(head,'face',[
    [-.367,.025,.001,.001],[-.326,.025,.165,.183],[-.235,.034,.278,.241],
    [-.092,.050,.350,.268],[.050,.047,.351,.259],[.159,.033,.323,.245],
    [.240,.008,.292,.222],[.307,-.012,.248,.186],[.372,-.037,.192,.140],
    [.443,-.061,.160,.103],[.543,-.068,.131,.083],[.608,-.060,.102,.072],
    [.633,-.055,.062,.046],[.638,-.055,.001,.001],
  ]);
  const coat=skull.geometry.getAttribute('position');
  for(let i=0;i<coat.count;i++){
    const x=coat.getX(i), y=coat.getY(i), z=coat.getZ(i);
    const side=THREE.MathUtils.smoothstep(Math.abs(x),.16,.31);
    const cheek=side*(1-THREE.MathUtils.smoothstep(z,-.005,.22))
      *(1-THREE.MathUtils.smoothstep(y,-.13,.085))*THREE.MathUtils.smoothstep(z,-.34,-.19);
    coat.setXYZ(i,x*(1+.050*cheek),y-.085*cheek,z-.020*cheek);
  }
  skull.geometry.computeVertexNormals();
  kit.feather(skull,'face','head');
  const jaw=new THREE.Group();
  jaw.position.set(0,-.106,.246);
  head.add(jaw);
  kit.loft(jaw,'white',[[.002,-.015,.035,.015],[.080,-.046,.151,.039],
    [.191,-.053,.129,.030],[.278,-.041,.091,.024],[.342,-.026,.011,.006]]);
  const nose=kit.loft(head,'nose',[[.574,-.041,.051,.039],[.594,-.038,.088,.053],
    [.618,-.039,.091,.054],[.640,-.044,.078,.048],[.651,-.047,.048,.032],
    [.656,-.049,.001,.001]]);
  const noseVertices=nose.geometry.getAttribute('position');
  for(let i=0;i<noseVertices.count;i++) {
    noseVertices.setX(i,noseVertices.getX(i)*(1+.20*(noseVertices.getY(i)+.04)/.075));
  }
  nose.geometry.computeVertexNormals();
  const tip=new THREE.Object3D();
  tip.name='Tuantuan nose';
  tip.position.set(0,-.049,.656);
  head.add(tip);
  for(const side of [-1,1]) {
    const nostril=kit.oval(head,'nostril',side*.045,-.037,.645,.019,.010,.008);
    nostril.rotation.z=side*.30;
    nostril.rotation.y=side*.40;

    const eye=new THREE.Group();
    eye.position.set(side*.230,.093,.275);
    eye.rotation.y=side*.64;
    eye.rotation.z=side*.035;
    head.add(eye); eyes.push(eye);
    kit.oval(eye,'lip',0,0,0,.070,.047,.023);
    kit.oval(eye,'sclera',0,.002,.010,.062,.039,.020);
    // Brown iris with a sliver of the pale sclera showing when the dog glances sideways.
    kit.oval(eye,'iris',-.003,.003,.018,.055,.039,.020);
    kit.oval(eye,'pupil',-.005,.003,.032,.033,.030,.010);
    kit.oval(eye,'glint',-.021,.017,.042,.008,.007,.004);
    kit.line(eye,'shadow',[point(-.070,.006,.009),point(-.041,.038,.021),
      point(.003,.049,.023),point(.040,.038,.020),point(.068,.012,.013)],.004);

    const ear=new THREE.Group();
    ear.position.set(side*.224,.182,-.130);
    head.add(ear); ears.push(ear);
    const pinna=kit.mesh(ear,'ear',foldedEar(side));
    kit.feather(pinna,'ear','ear');
    kit.line(head,'lip',[point(side*.196,-.115,.311),point(side*.152,-.124,.37),
      point(side*.130,-.124,.44),point(side*.119,-.107,.53),point(side*.086,-.100,.60)],.004);
  }
  return {tip,eyes,ears,jaw};
}
