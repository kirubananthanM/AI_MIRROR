import * as THREE from "three";

import {
    OrbitControls
} from "three/addons/controls/OrbitControls.js";

import {
    GLTFLoader
} from "three/addons/loaders/GLTFLoader.js";


// ==========================================================
// CONFIGURATION
// ==========================================================

const MODEL_URL = "./human_rigged.glb";

const WS_URL = "ws://127.0.0.1:8765";

// false: the avatar behaves like a person standing in front of you
//        (your RIGHT arm -> avatar's RIGHT arm, which appears on the
//        screen's left).
// true : the avatar behaves like a mirror (your right arm -> the arm on
//        the screen's right).  Press "M" at runtime to toggle.
let MIRROR = false;

// Scale MediaPipe depth (z). MediaPipe z is the least reliable axis.
// 1.0 = trust it fully, 0.7 = flatten depth a little.
const DEPTH_SCALE = 1.0;

// Stop arms from passing through the torso.
const BODY_COLLISION = true;

// Lower the pelvis when both feet rise (squats / crouching) so the
// avatar's feet stay on the floor.
const GROUND_SNAP = true;

// Torso collision volume (an elliptic cylinder around the spine).
// Values are for a 3.05 units tall avatar and are scaled automatically.
const COLLISION = {
    radiusX: 0.28,   // half body width
    radiusZ: 0.22,   // half body depth
    centerZ: 0.0,    // front/back offset of the body centre
    armRadius: 0.06, // thickness kept between arm centre-line and body
    top: 0.42,       // above/below the spine bone_2 (in reference units)
    bottom: -0.62,
    fade: 0.12
};

const REFERENCE_MODEL_HEIGHT = 3.05;

// How much the pelvis leans with the spine (0 = stays upright).
const HIPS_LEAN_FOLLOW = 0.35;

// Typical "nose is lower than the ears" tilt of a neutral face.
// Press "C" while looking straight ahead to calibrate it exactly.
const HEAD_NEUTRAL_PITCH = 0.35;

// How much the collar bone follows the raised arm (0 = rigid shoulder).
// This keeps the shoulder mesh from pinching when you lift an arm.
const CLAVICLE_FOLLOW = 0.3;
const CLAVICLE_MAX_ANGLE = 0.45;   // radians (~26 degrees)

// Easing back to the rest pose when a body part is not visible.
const REST_RETURN_RATE = 2.5;

// No pose message for this long -> ease the avatar back to the rest pose.
const STALE_MS = 400;


// ==========================================================
// RIG DESCRIPTION  (matches human_rigged.glb)
// ==========================================================
//
//  bone_0   hips / pelvis
//  bone_1-3 spine, spine1, chest
//  bone_4   neck            bone_5  head
//
//  RIGHT (model -X)          LEFT (model +X)
//  bone_6   clavicle         bone_22 clavicle
//  bone_7   UPPER ARM        bone_23 UPPER ARM   (pivot = shoulder)
//  bone_8   FOREARM          bone_24 FOREARM     (pivot = elbow)
//  bone_9   HAND             bone_25 HAND        (pivot = wrist)
//  bone_38  thigh            bone_42 thigh
//  bone_39  shin             bone_43 shin
//  bone_40  foot             bone_44 foot
//  bone_41  toe              bone_45 toe

const BONES = {

    hips: "bone_0",
    spine: ["bone_1", "bone_2", "bone_3"],
    neck: "bone_4",
    head: "bone_5",

    R: {
        clav: "bone_6",
        upper: "bone_7",
        fore: "bone_8",
        hand: "bone_9",
        handTips: ["bone_13", "bone_16", "bone_19"],
        thigh: "bone_38",
        shin: "bone_39",
        foot: "bone_40",
        toe: "bone_41"
    },

    L: {
        clav: "bone_22",
        upper: "bone_23",
        fore: "bone_24",
        hand: "bone_25",
        handTips: ["bone_29", "bone_32", "bone_35"],
        thigh: "bone_42",
        shin: "bone_43",
        foot: "bone_44",
        toe: "bone_45"
    }
};

// MediaPipe landmark indices as [person's LEFT, person's RIGHT].
const LM = {
    nose: 0,
    ear: [7, 8],
    shoulder: [11, 12],
    elbow: [13, 14],
    wrist: [15, 16],
    pinky: [17, 18],
    index: [19, 20],
    hip: [23, 24],
    knee: [25, 26],
    ankle: [27, 28],
    foot: [31, 32]
};

// Avatar side "L" is the +X side of the model.
function idx(name, side) {

    let useLeft = side === "L";

    if (MIRROR) useLeft = !useLeft;

    return LM[name][useLeft ? 0 : 1];
}


// ==========================================================
// GLOBAL STATE
// ==========================================================

let scene, camera, renderer, controls;

let model;
let skeletonHelper;
let socket;

let rig = null;

let rotationStrength = 0.85;
let visibilityThreshold = 0.45;

let latestPose = null;
let latestPoseTime = 0;

let lastFrame = performance.now();
let fps = 0;

let groundOffset = 0;

const neutralHead = new THREE.Quaternion().setFromAxisAngle(
    new THREE.Vector3(1, 0, 0),
    HEAD_NEUTRAL_PITCH
);
let lastHeadFrame = new THREE.Quaternion();

const $ = id => document.getElementById(id);

const UP = new THREE.Vector3(0, 1, 0);

const smooth01 = x => x * x * (3 - 2 * x);

const midpoint = (a, b) =>
    a.clone().add(b).multiplyScalar(0.5);


// ==========================================================
// THREE.JS SCENE
// ==========================================================

function initializeScene() {

    const container = $("stage");

    scene = new THREE.Scene();
    scene.background = new THREE.Color(0x0b1422);

    camera = new THREE.PerspectiveCamera(
        35,
        container.clientWidth / container.clientHeight,
        0.01,
        100
    );

    camera.position.set(0, 1.5, 5);

    renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setSize(container.clientWidth, container.clientHeight);
    renderer.outputColorSpace = THREE.SRGBColorSpace;

    container.appendChild(renderer.domElement);

    controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.target.set(0, 1.2, 0);

    scene.add(new THREE.HemisphereLight(0xffffff, 0x536078, 2));

    const directional = new THREE.DirectionalLight(0xffffff, 2.2);
    directional.position.set(3, 5, 4);
    scene.add(directional);

    scene.add(
        new THREE.GridHelper(5, 20, 0x40516b, 0x26364c)
    );

    new ResizeObserver(() => {

        camera.aspect =
            container.clientWidth / container.clientHeight;

        camera.updateProjectionMatrix();

        renderer.setSize(
            container.clientWidth,
            container.clientHeight
        );

    }).observe(container);

    const clock = new THREE.Clock();

    function animate() {

        requestAnimationFrame(animate);

        const dt = Math.min(clock.getDelta(), 0.1);

        updateAvatar(dt);

        controls.update();

        renderer.render(scene, camera);
    }

    animate();
}


// ==========================================================
// RIG CAPTURE
// ==========================================================

const boneByName = new Map();

function findBone(name) {
    return boneByName.get(name) || null;
}

const wpos = name =>
    findBone(name).getWorldPosition(new THREE.Vector3());


/**
 * Record everything we need to know about a bone in its REST pose.
 *
 *  localDir : unit direction (in the bone's own space) from this
 *             bone's joint to the next joint (child bone, or the
 *             centre of several child bones for the hand).
 *  length   : distance to that next joint (model units).
 */
function makeRecord(name, childNames = []) {

    const bone = findBone(name);

    if (!bone) {
        throw new Error("Bone not found in GLB: " + name);
    }

    const localDir = new THREE.Vector3();

    let length = 0;

    if (childNames.length) {

        for (const childName of childNames) {
            localDir.add(findBone(childName).position);
        }

        localDir.multiplyScalar(1 / childNames.length);

        length = localDir.length();

        localDir.normalize();
    }

    return {
        name,
        bone,
        localDir,
        length,
        restLocalQ: bone.quaternion.clone(),
        restPos: bone.position.clone(),
        restWorldQ: bone.getWorldQuaternion(new THREE.Quaternion())
    };
}


function captureRig() {

    boneByName.clear();

    model.traverse(object => {
        if (object.isBone) boneByName.set(object.name, object);
    });

    model.updateMatrixWorld(true);

    const box = new THREE.Box3().setFromObject(model);

    const scale = (box.max.y - box.min.y) / REFERENCE_MODEL_HEIGHT;

    const build = side => {

        const n = BONES[side];

        const restUpperDir = wpos(n.fore).sub(wpos(n.upper)).normalize();

        return {
            clav: makeRecord(n.clav, [n.upper]),
            // rest direction of the upper arm, in the chest's rest frame
            restUpperDirInChest: restUpperDir
                .applyQuaternion(
                    findBone(BONES.spine[2]).getWorldQuaternion(
                        new THREE.Quaternion()
                    ).invert()
                ),
            upper: makeRecord(n.upper, [n.fore]),
            fore: makeRecord(n.fore, [n.hand]),
            hand: makeRecord(n.hand, n.handTips),
            thigh: makeRecord(n.thigh, [n.shin]),
            shin: makeRecord(n.shin, [n.foot]),
            foot: makeRecord(n.foot, [n.toe]),
            restAnkleY: wpos(n.foot).y
        };
    };

    rig = {
        scale,

        hips: makeRecord(BONES.hips),
        spine: BONES.spine.map(name => makeRecord(name)),
        neck: makeRecord(BONES.neck),
        head: makeRecord(BONES.head),

        L: build("L"),
        R: build("R")
    };

    // Rest-pose torso frames (same definition that is used for the
    // live MediaPipe data, so they cancel out when the user stands
    // in a neutral pose).
    rig.restTorso = torsoFrames(
        wpos(BONES.L.thigh),
        wpos(BONES.R.thigh),
        wpos(BONES.L.upper),
        wpos(BONES.R.upper)
    );

    rig.restShoulderQ = frameQuat(
        wpos(BONES.L.upper).sub(wpos(BONES.R.upper)),
        UP
    );

    // Parent-first processing order.
    rig.order = [
        rig.hips, ...rig.spine, rig.neck, rig.head,
        ...["L", "R"].flatMap(s => [
            rig[s].clav, rig[s].upper, rig[s].fore, rig[s].hand,
            rig[s].thigh, rig[s].shin, rig[s].foot
        ])
    ];

    console.log("Rig captured. Model scale:", scale.toFixed(3));
}


// ==========================================================
// MEDIAPIPE -> THREE.JS
// ==========================================================
//
// MediaPipe world:  x = image right, y = DOWN, z = away from camera
//                   (smaller z = closer to the camera)
// Avatar (faces +Z, i.e. looks at the camera):
//                   x = right of screen, y = UP, z = towards camera

function convertCoordinate(point) {

    return new THREE.Vector3(
        (MIRROR ? -point.x : point.x),
        -point.y,
        -point.z * DEPTH_SCALE
    );
}


function makePose(points) {

    const cache = new Array(points.length);

    const pose = {

        pos(i) {
            return cache[i] || (cache[i] = convertCoordinate(points[i]));
        },

        vis(i) {
            return points[i]?.visibility ?? 1;
        },

        ok(...indices) {
            return indices.every(i => pose.vis(i) >= visibilityThreshold);
        },

        // Unit direction from landmark a to landmark b.
        dir(a, b) {
            const d = pose.pos(b).clone().sub(pose.pos(a));
            return d.lengthSq() < 1e-8 ? null : d.normalize();
        }
    };

    return pose;
}


// ==========================================================
// ORIENTATION FRAMES (hips / chest / head)
// ==========================================================

/**
 * Quaternion of the orthonormal frame
 *   X = xAxis, Y = (as close to upHint as possible), Z = forward
 */
function frameQuat(xAxis, upHint) {

    const x = xAxis.clone().normalize();

    const z = new THREE.Vector3().crossVectors(x, upHint);

    if (z.lengthSq() < 1e-8) return new THREE.Quaternion();

    z.normalize();

    const y = new THREE.Vector3().crossVectors(z, x).normalize();

    return new THREE.Quaternion().setFromRotationMatrix(
        new THREE.Matrix4().makeBasis(x, y, z)
    );
}


/**
 * hipsQ  : pelvis orientation   (hip line + slightly leaning spine)
 * chestQ : chest orientation    (shoulder line + spine direction)
 */
function torsoFrames(hipL, hipR, shoulderL, shoulderR) {

    const spineUp = midpoint(shoulderL, shoulderR)
        .sub(midpoint(hipL, hipR))
        .normalize();

    const hipsUp = UP.clone()
        .lerp(spineUp, HIPS_LEAN_FOLLOW)
        .normalize();

    return {
        hipsQ: frameQuat(hipL.clone().sub(hipR), hipsUp),
        chestQ: frameQuat(shoulderL.clone().sub(shoulderR), spineUp)
    };
}


// ==========================================================
// BONE DRIVING HELPERS
// ==========================================================

function parentWorldQuaternion(rec) {
    return rec.bone.parent.getWorldQuaternion(new THREE.Quaternion());
}


/**
 * Swing rotation in the PARENT's space.
 *
 * The bone is rotated by the shortest arc that carries its REST
 * direction (expressed in the parent's current frame) onto the
 * wanted world direction.  Because everything is expressed relative
 * to the parent, only THIS bone moves when the user bends a joint
 * and the rotation is applied on top of the parent's real, current
 * orientation  ->  no whole-arm swinging, no twisting.
 */
function swingLocal(rec, worldDir) {

    const parentInv = parentWorldQuaternion(rec).invert();

    const wanted = worldDir.clone().applyQuaternion(parentInv);

    const current = rec.localDir.clone()
        .applyQuaternion(rec.restLocalQ);

    return new THREE.Quaternion()
        .setFromUnitVectors(current, wanted)
        .multiply(rec.restLocalQ);
}


/**
 * Rotation given as a world-space delta applied on the rest
 * orientation:  world = delta * restWorld
 */
function deltaLocal(rec, deltaQ) {

    const desiredWorld = deltaQ.clone().multiply(rec.restWorldQ);

    return parentWorldQuaternion(rec)
        .invert()
        .multiply(desiredWorld);
}


/** Move a bone toward a target (time based) and refresh matrices. */
function drive(rec, targetLocalQ, alpha) {

    rec.bone.quaternion.slerp(targetLocalQ, alpha);

    rec.bone.updateWorldMatrix(false, true);
}


// ==========================================================
// BODY COLLISION (keeps arms out of the torso)
// ==========================================================

const torsoFrame = {
    inv: new THREE.Matrix4(),
    rot: new THREE.Quaternion()
};

const _tp = new THREE.Vector3();
const _push = new THREE.Vector3();

function updateTorsoFrame() {

    const bone = rig.spine[1].bone;   // bone_2

    bone.updateWorldMatrix(true, false);

    torsoFrame.inv.copy(bone.matrixWorld).invert();

    bone.getWorldQuaternion(torsoFrame.rot);
}


/** If a world point is inside the torso, write the push-out vector. */
function torsoPush(worldPoint, out) {

    _tp.copy(worldPoint).applyMatrix4(torsoFrame.inv);

    const s = rig.scale;
    const C = COLLISION;

    const y = _tp.y / s;

    let w = 1;

    if (y > C.top) w = 1 - (y - C.top) / C.fade;
    else if (y < C.bottom) w = 1 - (C.bottom - y) / C.fade;

    if (w <= 0) return false;

    w = smooth01(Math.min(w, 1));

    const ax = (C.radiusX + C.armRadius) * s * w;
    const bz = (C.radiusZ + C.armRadius) * s * w;

    const x = _tp.x;
    const z = _tp.z - C.centerZ * s;

    const r = Math.hypot(x / ax, z / bz);

    if (r >= 1) return false;

    let nx, nz;

    if (r < 1e-4) {
        nx = 0;
        nz = bz;
    } else {
        nx = x / r;
        nz = z / r;
    }

    out.set(nx - x, 0, nz - z).applyQuaternion(torsoFrame.rot);

    return true;
}


/**
 * Direction of a limb segment after pushing it out of the torso.
 * `samples` are the fractions along the segment that are tested.
 */
function resolveDirection(start, dir, length, samples) {

    if (!BODY_COLLISION) return dir;

    const end = start.clone().addScaledVector(dir, length);

    for (let iteration = 0; iteration < 3; iteration++) {

        let moved = false;

        for (const t of samples) {

            const p = start.clone().lerp(end, t);

            if (torsoPush(p, _push)) {

                end.addScaledVector(_push, 1 / t);

                moved = true;
            }
        }

        if (!moved) break;

        end.sub(start).setLength(length).add(start);
    }

    return end.sub(start).normalize();
}


// ==========================================================
// POSE APPLICATION
// ==========================================================

function followRate() {
    return 4 + 26 * THREE.MathUtils.clamp(rotationStrength, 0, 1.2);
}


function poseTorso(P, a, aRest) {

    const R = rig;

    const hipsOk = P.ok(idx("hip", "L"), idx("hip", "R"));
    const shOk = P.ok(idx("shoulder", "L"), idx("shoulder", "R"));

    const identity = new THREE.Quaternion();

    let dHips = identity;
    let dChest = identity;

    if (hipsOk && shOk) {

        const t = torsoFrames(
            P.pos(idx("hip", "L")), P.pos(idx("hip", "R")),
            P.pos(idx("shoulder", "L")), P.pos(idx("shoulder", "R"))
        );

        dHips = t.hipsQ.clone()
            .multiply(R.restTorso.hipsQ.clone().invert());

        dChest = t.chestQ.clone()
            .multiply(R.restTorso.chestQ.clone().invert());

    } else if (shOk) {

        // Upper body only (hips out of frame): the pelvis stays still and
        // the chest follows the shoulder line.
        dChest = frameQuat(
            P.pos(idx("shoulder", "L")).clone()
                .sub(P.pos(idx("shoulder", "R"))),
            UP
        ).multiply(R.restShoulderQ.clone().invert());
    }

    const tracked = shOk;
    const alpha = tracked ? a : aRest;

    // pelvis
    drive(R.hips, deltaLocal(R.hips, dHips), alpha);

    // spine: blend from the pelvis rotation up to the chest rotation
    R.spine.forEach((rec, i) => {

        const t = (i + 1) / R.spine.length;

        const delta = dHips.clone().slerp(dChest, t);

        drive(rec, deltaLocal(rec, delta), alpha);
    });

    // neck + head
    const earL = idx("ear", "L");
    const earR = idx("ear", "R");

    let dHead = dChest;
    let headTracked = tracked;

    if (P.ok(0, earL, earR)) {

        const xAxis = P.pos(earL).clone().sub(P.pos(earR));

        const forward = P.pos(0).clone()
            .sub(midpoint(P.pos(earL), P.pos(earR)));

        const upHint = forward.clone().cross(xAxis);

        const headQ = frameQuat(xAxis, upHint);

        lastHeadFrame.copy(headQ);

        dHead = headQ.clone().multiply(neutralHead.clone().invert());

        headTracked = true;
    }

    const headAlpha = headTracked ? a : aRest;

    drive(
        R.neck,
        deltaLocal(R.neck, dChest.clone().slerp(dHead, 0.5)),
        headAlpha
    );

    drive(R.head, deltaLocal(R.head, dHead), headAlpha);

    updateTorsoFrame();
}


/**
 * The collar bone follows the arm a little (shrug / lift), which
 * keeps the shoulder mesh natural when the arm goes up or forward.
 */
function poseClavicle(A, armDir, a) {

    const chest = rig.spine[2].bone;

    const chestInv = chest.getWorldQuaternion(new THREE.Quaternion())
        .invert();

    const wanted = armDir.clone().applyQuaternion(chestInv);

    const delta = new THREE.Quaternion()
        .setFromUnitVectors(A.restUpperDirInChest, wanted);

    const part = new THREE.Quaternion().slerp(delta, CLAVICLE_FOLLOW);

    const angle = 2 * Math.acos(Math.min(1, Math.abs(part.w)));

    if (angle > CLAVICLE_MAX_ANGLE) {
        part.identity().slerp(delta, CLAVICLE_FOLLOW)
            .slerp(new THREE.Quaternion(), 1 - CLAVICLE_MAX_ANGLE / angle);
    }

    drive(A.clav, part.multiply(A.clav.restLocalQ), a);
}


function poseArm(side, P, a, aRest) {

    const A = rig[side];

    const iSh = idx("shoulder", side);
    const iEl = idx("elbow", side);
    const iWr = idx("wrist", side);
    const iIx = idx("index", side);
    const iPk = idx("pinky", side);

    // ---------------- upper arm: shoulder -> elbow ----------------

    const upperOk = P.ok(iSh, iEl);

    if (upperOk) {

        let dir = P.dir(iSh, iEl);

        if (dir) {

            poseClavicle(A, dir, a);

            const shoulder = A.upper.bone.getWorldPosition(
                new THREE.Vector3()
            );

            dir = resolveDirection(
                shoulder, dir, A.upper.length, [0.6, 1.0]
            );

            drive(A.upper, swingLocal(A.upper, dir), a);
        }

    } else {
        drive(A.clav, A.clav.restLocalQ, aRest);
        drive(A.upper, A.upper.restLocalQ, aRest);
    }

    // ---------------- forearm: elbow -> wrist ---------------------
    // Only the forearm bone rotates when the elbow bends: the
    // upper arm (and therefore the shoulder and elbow points) are
    // not touched by this step.

    const foreOk = P.ok(iEl, iWr);

    if (foreOk) {

        let dir = P.dir(iEl, iWr);

        if (dir) {

            const elbow = A.fore.bone.getWorldPosition(
                new THREE.Vector3()
            );

            dir = resolveDirection(
                elbow, dir, A.fore.length, [0.5, 1.0]
            );

            drive(A.fore, swingLocal(A.fore, dir), a);
        }

    } else {
        drive(A.fore, A.fore.restLocalQ, aRest);
    }

    // ---------------- hand: wrist -> middle of the fingers --------

    const handOk = foreOk && P.ok(iIx, iPk);

    if (handOk) {

        const knuckles = midpoint(P.pos(iIx), P.pos(iPk));

        const handDir = knuckles.sub(P.pos(iWr));

        const foreDir = P.dir(iEl, iWr);

        if (handDir.lengthSq() > 1e-8 && foreDir) {

            // Pose-landmark hands are noisy: stay close to the forearm.
            handDir.normalize()
                .multiplyScalar(0.6)
                .addScaledVector(foreDir, 0.4)
                .normalize();

            drive(A.hand, swingLocal(A.hand, handDir), a * 0.7);
        }

    } else {
        drive(A.hand, A.hand.restLocalQ, aRest);
    }
}


function poseLeg(side, P, a, aRest) {

    const L = rig[side];

    const iHip = idx("hip", side);
    const iKnee = idx("knee", side);
    const iAnkle = idx("ankle", side);
    const iFoot = idx("foot", side);

    const set = (rec, from, to, extraOk = true) => {

        if (P.ok(from, to) && extraOk) {

            const dir = P.dir(from, to);

            if (dir) drive(rec, swingLocal(rec, dir), a);

        } else {
            drive(rec, rec.restLocalQ, aRest);
        }
    };

    set(L.thigh, iHip, iKnee);
    set(L.shin, iKnee, iAnkle);
    set(L.foot, iAnkle, iFoot);

    return P.ok(iHip, iKnee, iAnkle);
}


function snapToGround(legsTracked, a) {

    if (!GROUND_SNAP) return;

    const R = rig.R.foot.bone;
    const L = rig.L.foot.bone;

    let target = 0;

    if (legsTracked) {

        const yR = R.getWorldPosition(new THREE.Vector3()).y - groundOffset;
        const yL = L.getWorldPosition(new THREE.Vector3()).y - groundOffset;

        const lifted = Math.min(
            yR - rig.R.restAnkleY,
            yL - rig.L.restAnkleY
        );

        target = -THREE.MathUtils.clamp(
            lifted, 0, 0.45 * REFERENCE_MODEL_HEIGHT * rig.scale
        );
    }

    groundOffset += (target - groundOffset) * Math.min(1, a * 0.5);

    rig.hips.bone.position.y = rig.hips.restPos.y + groundOffset;

    rig.hips.bone.updateWorldMatrix(false, true);
}


function applyPose(points, dt) {

    if (!rig || !points || points.length < 33) return;

    const k = followRate();

    const a = 1 - Math.exp(-k * dt);

    const aRest = 1 - Math.exp(-REST_RETURN_RATE * dt);

    const P = makePose(points);

    model.updateMatrixWorld(true);

    poseTorso(P, a, aRest);

    poseArm("L", P, a, aRest);
    poseArm("R", P, a, aRest);

    const legL = poseLeg("L", P, a, aRest);
    const legR = poseLeg("R", P, a, aRest);

    snapToGround(legL && legR, a);
}


function easeToRest(dt) {

    if (!rig) return;

    const aRest = 1 - Math.exp(-REST_RETURN_RATE * dt);

    for (const rec of rig.order) {

        rec.bone.quaternion.slerp(rec.restLocalQ, aRest);
    }

    groundOffset *= 1 - aRest;

    rig.hips.bone.position.y = rig.hips.restPos.y + groundOffset;

    model.updateMatrixWorld(true);
}


function updateAvatar(dt) {

    if (!rig || dt <= 0) return;

    const fresh =
        latestPose &&
        performance.now() - latestPoseTime < STALE_MS;

    if (fresh) applyPose(latestPose, dt);
    else easeToRest(dt);
}


// ==========================================================
// COORDINATE PANEL
// ==========================================================

function updateCoordinates(points) {

    $("count").textContent = `${points.length} / 33`;

    const rows = [
        ["Nose", 0],
        ["Left Shoulder", 11], ["Right Shoulder", 12],
        ["Left Elbow", 13], ["Right Elbow", 14],
        ["Left Wrist", 15], ["Right Wrist", 16],
        ["Left Hip", 23], ["Right Hip", 24],
        ["Left Knee", 25], ["Right Knee", 26],
        ["Left Ankle", 27], ["Right Ankle", 28]
    ];

    $("coords").innerHTML = rows.map(([name, index]) => {

        const p = points[index];

        return `
            <div class="coord">
                <span>${name}</span>
                <span>${p.x.toFixed(3)}</span>
                <span>${p.y.toFixed(3)}</span>
                <span>${p.z.toFixed(3)}</span>
            </div>`;

    }).join("");

    const now = performance.now();

    const currentFPS = 1000 / Math.max(1, now - lastFrame);

    lastFrame = now;

    fps = fps ? fps * 0.85 + currentFPS * 0.15 : currentFPS;

    $("fps").textContent = fps.toFixed(0);

    $("poseStatus").textContent = "Detected";
}


// ==========================================================
// WEBSOCKET
// ==========================================================

function connectWebSocket() {

    socket = new WebSocket(WS_URL);

    socket.onopen = () => {

        $("connection").textContent = "● Python Backend Connected";

        $("connection").classList.add("online");

        console.log("WebSocket connected!");
    };

    socket.onclose = () => {

        $("connection").textContent = "● Backend Disconnected";

        $("connection").classList.remove("online");

        setTimeout(connectWebSocket, 1500);
    };

    socket.onerror = () => socket.close();

    socket.onmessage = event => {

        const data = JSON.parse(event.data);

        if (data.type !== "pose") return;

        if (data.landmarks && data.landmarks.length >= 33) {

            updateCoordinates(data.landmarks);

            // Just store it: the render loop applies it every frame
            // with time-based smoothing.
            latestPose = data.landmarks;
            latestPoseTime = performance.now();

        } else {

            $("poseStatus").textContent = "No Body Detected";
        }
    };
}


// ==========================================================
// LOAD MODEL
// ==========================================================

function loadModel() {

    const loader = new GLTFLoader();

    loader.load(

        MODEL_URL,

        gltf => {

            model = gltf.scene;

            model.traverse(object => {
                if (object.isMesh) object.frustumCulled = false;
            });

            // Centre the model at ground level
            const box = new THREE.Box3().setFromObject(model);

            const center = box.getCenter(new THREE.Vector3());

            model.position.x -= center.x;
            model.position.z -= center.z;
            model.position.y -= box.min.y;

            scene.add(model);

            captureRig();

            camera.position.set(
                0,
                Math.max(1.4, box.max.y * 0.58),
                Math.max(4.2, box.max.y * 1.8)
            );

            controls.target.set(0, box.max.y * 0.52, 0);

            controls.update();

            console.log("GLB loaded successfully!");
        },

        undefined,

        error => {

            console.error("GLB loading error:", error);

            alert(
                "Cannot load human_rigged.glb. " +
                "Check your project folder."
            );
        }
    );
}


// ==========================================================
// UI CONTROLS
// ==========================================================

// "strength" slider = how quickly the avatar follows you
// (low = smoother / laggier, high = snappier).
$("strength")?.addEventListener("input", event => {

    rotationStrength = Number(event.target.value);

    if ($("strengthOut")) {
        $("strengthOut").value = rotationStrength.toFixed(2);
    }
});

$("visibility")?.addEventListener("input", event => {

    visibilityThreshold = Number(event.target.value);

    if ($("visibilityOut")) {
        $("visibilityOut").value = visibilityThreshold.toFixed(2);
    }
});

$("showBones")?.addEventListener("change", event => {

    if (skeletonHelper) {
        scene.remove(skeletonHelper);
        skeletonHelper = null;
    }

    if (event.target.checked && model) {
        skeletonHelper = new THREE.SkeletonHelper(model);
        scene.add(skeletonHelper);
    }
});

$("reset")?.addEventListener("click", () => {

    if (!rig) return;

    for (const rec of rig.order) {
        rec.bone.quaternion.copy(rec.restLocalQ);
    }

    groundOffset = 0;

    rig.hips.bone.position.copy(rig.hips.restPos);

    model.updateMatrixWorld(true);

    console.log("Original rest pose restored.");
});

window.addEventListener("keydown", event => {

    if (event.target instanceof HTMLInputElement) return;

    const key = event.key.toLowerCase();

    // C: look straight at the camera and press C to calibrate the head
    if (key === "c") {
        neutralHead.copy(lastHeadFrame);
        console.log("Head neutral pose calibrated.");
    }

    // M: mirror mode on/off
    if (key === "m") {
        MIRROR = !MIRROR;
        console.log("Mirror mode:", MIRROR);
    }
});


// ==========================================================
// START
// ==========================================================

initializeScene();

loadModel();

connectWebSocket();

// Small hook for offline testing (no camera needed):
//   __avatar.step(landmarks33, seconds)   apply a pose synchronously
//   __avatar.feed(landmarks33)            behaves like a WebSocket frame
window.__avatar = {
    feed(points) {
        latestPose = points;
        latestPoseTime = performance.now();
    },
    step(points, seconds = 1, fpsHz = 60) {

        const dt = 1 / fpsHz;

        for (let t = 0; t < seconds; t += dt) applyPose(points, dt);
    },
    get model() { return model; },
    get rig() { return rig; },
    bone: name => findBone(name),
    setMirror: value => { MIRROR = value; }
};