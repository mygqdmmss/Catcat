import * as THREE from 'three';
import { buildTuantuanBody } from './tuantuanBody3d';
import { buildTuantuanHead } from './tuantuanHead3d';
import { CollieKit } from './tuantuanFur3d';

const DURATION = 4_700;
const smooth = THREE.MathUtils.smoothstep;
const mix = THREE.MathUtils.lerp;

/** Tuantuan leans in from the edge of the resident cat's existing camera frame. */
export class TuantuanVisit3D {
  private root: THREE.Group | null = null;
  private readonly head = new THREE.Group();
  private kit: CollieKit | null = null;
  private tip!: THREE.Object3D;
  private jaw!: THREE.Group;
  private ears: THREE.Group[] = [];
  private eyes: THREE.Group[] = [];
  private legs: THREE.Group[] = [];
  private tail!: THREE.Group;
  private readonly goal = new THREE.Vector3();
  private readonly actual = new THREE.Vector3();
  private readonly point = new THREE.Vector3();
  private readonly rot = new THREE.Quaternion();
  private readonly tilt = new THREE.Euler();
  private framedCamera: THREE.PerspectiveCamera | null = null;
  private originalZoom = 1;
  private originalOffset = 0;
  private started = -1;
  private disposed = false;

  constructor(private readonly scene: THREE.Scene) {}

  get active(): boolean { return this.started >= 0; }

  start(nowMs = performance.now()): boolean {
    if (this.disposed || this.active) return false;
    if (!this.root) {
      this.kit = new CollieKit();
      this.root = new THREE.Group();
      this.root.name = 'Tuantuan';
      this.root.scale.setScalar(1.17);
      this.root.visible = false;
      this.scene.add(this.root);
      this.root.add(this.head);
      this.head.position.set(0,.026,.035);
      const face = buildTuantuanHead(this.head,this.kit);
      this.tip=face.tip; this.jaw=face.jaw; this.ears=face.ears; this.eyes=face.eyes;
      const body = buildTuantuanBody(this.root,this.kit);
      this.legs=body.legs; this.tail=body.tail;
    }
    this.started=nowMs;
    return true;
  }

  cancel(): void {
    this.started=-1;
    if (this.root) this.root.visible=false;
    if (this.framedCamera) {
      this.framedCamera.zoom=this.originalZoom;
      this.framedCamera.filmOffset=this.originalOffset;
      this.framedCamera.updateProjectionMatrix();
      this.framedCamera=null;
    }
  }

  dispose(): void {
    this.cancel();
    this.disposed=true;
    this.root?.removeFromParent();
    this.kit?.dispose();
  }

  update(camera: THREE.PerspectiveCamera, residentNose: THREE.Object3D, nowMs = performance.now()): void {
    const root=this.root;
    if (!root || !this.active) return;
    const t=Math.max(0,nowMs-this.started);
    if (t>=DURATION) { this.cancel(); return; }
    if (!this.framedCamera) {
      this.framedCamera=camera;
      this.originalZoom=camera.zoom;
      this.originalOffset=camera.filmOffset;
    }
    // Widen the same pet viewport briefly; both silhouettes and the board stay in frame.
    const framing=smooth(t,0,950)*(1-smooth(t,3580,DURATION));
    camera.zoom=this.originalZoom*(1-.36*framing);
    const halfWidth=Math.tan(THREE.MathUtils.degToRad(camera.fov*.5))*camera.aspect/camera.zoom;
    camera.filmOffset=this.originalOffset+.33*framing*camera.getFilmWidth()*halfWidth;
    camera.updateProjectionMatrix();
    camera.updateWorldMatrix(true,false);
    residentNose.getWorldPosition(this.goal);
    this.point.copy(this.goal).project(camera);
    const contactX=this.point.x;
    const peekX=Math.max(.45,Math.min(.76,contactX+.70));
    const off=Math.max(1.80,peekX+1.12);
    if (t<800) this.point.x=mix(off,peekX,smooth(t,0,800));
    else if (t<1170) this.point.x=peekX;
    else if (t<2250) this.point.x=mix(peekX,contactX,smooth(t,1170,2250));
    else if (t<2790) this.point.x=contactX;
    else if (t<3880) this.point.x=mix(contactX,peekX,smooth(t,2790,3880));
    else this.point.x=mix(peekX,off,smooth(t,3880,DURATION));

    const close=smooth(t,1180,2250)*(1-smooth(t,2790,3880));
    const walking=t<800 ? Math.sin(Math.PI*t/800) : t<1170 ? 0
      : t<2250 ? Math.sin(Math.PI*(t-1170)/1080) : t<2790 ? 0
      : Math.sin(Math.PI*(t-2790)/(DURATION-2790));
    const stride=t/130;
    this.point.y+=(1-close)*(.066+.014*walking*Math.cos(stride*2));
    this.point.unproject(camera);

    // The head turns first. The long body stays in profile at the edge, giving both
    // animals room while the white blaze turns from three-quarter view into silhouette.
    root.quaternion.copy(camera.getWorldQuaternion(this.rot));
    this.tilt.set(.025,mix(-.91,-.86,close),0,'YXZ');
    root.quaternion.multiply(this.rot.setFromEuler(this.tilt));
    this.head.rotation.order='YXZ';
    this.head.rotation.y=mix(.70,-.405,close);
    this.head.rotation.x=mix(-.075,.085,close);
    this.head.rotation.z=.070*(1-close)-.025*close;
    const earLift=Math.sin(Math.PI*smooth(t,690,1140));
    this.ears[0].rotation.z=.03+.13*earLift;
    this.ears[1].rotation.z=-.055-.07*earLift;
    this.ears[1].rotation.x=-.09;
    const blink=Math.sin(Math.PI*smooth(t,2330,2580));
    for(const eye of this.eyes) eye.scale.y=1-.86*blink;
    this.jaw.rotation.x=.024*(1-close);
    for(let i=0;i<this.legs.length;i++){
      const diagonal=i===0 || i===3 ? 1 : -1;
      this.legs[i].rotation.x=diagonal*.115*walking*Math.sin(stride);
    }
    this.tail.rotation.y=(.16+.10*close)*Math.sin(t/197);
    this.tail.rotation.x=.045*Math.sin(t/317);
    root.visible=true;
    this.tip.getWorldPosition(this.actual);
    root.position.add(this.goal.copy(this.point).sub(this.actual));
  }
}
