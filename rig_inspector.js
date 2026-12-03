
// import * as THREE from
//     "https://cdn.jsdelivr.net/npm/three@0.160.0/build/three.module.js";

// import { OrbitControls } from
//     "https://cdn.jsdelivr.net/npm/three@0.160.0/examples/jsm/controls/OrbitControls.js";

// import { GLTFLoader } from
//     "https://cdn.jsdelivr.net/npm/three@0.160.0/examples/jsm/loaders/GLTFLoader.js";
import * as THREE from "three";

import { OrbitControls } from
    "three/addons/controls/OrbitControls.js";

import { GLTFLoader } from
    "three/addons/loaders/GLTFLoader.js";

// ========================================
// 1. BASIC THREE.JS SETUP
// ========================================

const viewer = document.getElementById("viewer");
const status = document.getElementById("status");

const scene = new THREE.Scene();

scene.background = new THREE.Color(0x111827);

const camera = new THREE.PerspectiveCamera(
    45,
    viewer.clientWidth / viewer.clientHeight,
    0.01,
    1000
);

camera.position.set(3, 2, 5);

const renderer = new THREE.WebGLRenderer({
    antialias: true
});

renderer.setPixelRatio(window.devicePixelRatio);
renderer.setSize(viewer.clientWidth, viewer.clientHeight);

viewer.appendChild(renderer.domElement);


// ========================================
// 2. LIGHTING
// ========================================

const ambientLight = new THREE.AmbientLight(
    0xffffff,
    1.5
);

scene.add(ambientLight);

const directionalLight = new THREE.DirectionalLight(
    0xffffff,
    2
);

directionalLight.position.set(5, 10, 7);

scene.add(directionalLight);


// ========================================
// 3. CAMERA CONTROLS
// ========================================

const controls = new OrbitControls(
    camera,
    renderer.domElement
);

controls.enableDamping = true;


// ========================================
// 4. GRID
// ========================================

const grid = new THREE.GridHelper(
    10,
    20,
    0x64748b,
    0x334155
);

scene.add(grid);


// ========================================
// 5. GLOBAL VARIABLES
// ========================================

let loadedModel = null;
let skeletonHelper = null;
let skeletonReport = [];


// ========================================
// 6. GLB MODEL LOADING
// ========================================

const loader = new GLTFLoader();

loader.load(
    "./human_rigged.glb",

    (gltf) => {

        loadedModel = gltf.scene;

        scene.add(loadedModel);

        loadedModel.updateMatrixWorld(true);

        // Add skeleton visualization
        skeletonHelper = new THREE.SkeletonHelper(
            loadedModel
        );

        skeletonHelper.material.color.set(0x00ff88);
        skeletonHelper.material.linewidth = 2;

        scene.add(skeletonHelper);

        // Find skeletal bones
        inspectSkeleton(loadedModel);

        // Frame camera around model
        frameModel(loadedModel);

        status.textContent =
            "Model loaded successfully.";

        console.log("GLB loaded:", gltf);

    },

    (progress) => {

        if (progress.total > 0) {

            const percent =
                (progress.loaded / progress.total) * 100;

            status.textContent =
                `Loading model: ${percent.toFixed(1)}%`;
        }
    },

    (error) => {

        console.error("GLB loading error:", error);

        status.textContent =
            "ERROR: Could not load human_rigged.glb. Check file location and browser console.";
    }
);


// ========================================
// 7. INSPECT SKELETON
// ========================================

function inspectSkeleton(model) {

    model.updateMatrixWorld(true);

    const bones = [];

    model.traverse((object) => {

        if (object.isBone) {
            bones.push(object);
        }
    });

    const skinnedMeshes = [];

    model.traverse((object) => {

        if (object.isSkinnedMesh) {
            skinnedMeshes.push(object);
        }
    });

    document.getElementById("modelInfo").textContent =
        `Total bones: ${bones.length}\n` +
        `Skinned meshes: ${skinnedMeshes.length}\n` +
        `Model name: ${model.name || "Unnamed"}`;

    console.log("TOTAL BONES:", bones.length);
    console.log("SKINNED MESHES:", skinnedMeshes.length);

    // Build bone details
    skeletonReport = bones.map((bone, index) => {

        const worldPosition = new THREE.Vector3();

        const worldQuaternion = new THREE.Quaternion();

        bone.getWorldPosition(worldPosition);

        bone.getWorldQuaternion(worldQuaternion);

        const parentBone = findNearestParentBone(bone);

        const childBones = bone.children.filter(
            child => child.isBone
        );

        const childDirections = childBones.map(child => {

            const childPosition = new THREE.Vector3();

            child.getWorldPosition(childPosition);

            const direction = new THREE.Vector3()
                .subVectors(childPosition, worldPosition);

            const length = direction.length();

            if (length > 0) {
                direction.normalize();
            }

            return {
                name: child.name,
                direction: vectorToObject(direction),
                length: Number(length.toFixed(5))
            };
        });

        return {

            index,

            name: bone.name || `Unnamed_Bone_${index}`,

            parentObject: bone.parent
                ? bone.parent.name
                : null,

            parentBone: parentBone
                ? parentBone.name
                : null,

            childBones: childBones.map(
                child => child.name
            ),

            localPosition: vectorToObject(
                bone.position
            ),

            worldPosition: vectorToObject(
                worldPosition
            ),

            localQuaternion: quaternionToObject(
                bone.quaternion
            ),

            worldQuaternion: quaternionToObject(
                worldQuaternion
            ),

            childDirections

        };

    });

    displayHierarchy(model);

    displayBoneTable(skeletonReport);

    console.table(
        skeletonReport.map(bone => ({
            index: bone.index,
            name: bone.name,
            parentBone: bone.parentBone,
            children: bone.childBones.join(", ")
        }))
    );

    console.log(
        "COMPLETE SKELETON REPORT:",
        skeletonReport
    );
}


// ========================================
// 8. FIND NEAREST PARENT BONE
// ========================================

function findNearestParentBone(bone) {

    let parent = bone.parent;

    while (parent) {

        if (parent.isBone) {
            return parent;
        }

        parent = parent.parent;
    }

    return null;
}


// ========================================
// 9. VECTOR CONVERSION
// ========================================

function vectorToObject(vector) {

    return {
        x: Number(vector.x.toFixed(5)),
        y: Number(vector.y.toFixed(5)),
        z: Number(vector.z.toFixed(5))
    };
}


// ========================================
// 10. QUATERNION CONVERSION
// ========================================

function quaternionToObject(quaternion) {

    return {
        x: Number(quaternion.x.toFixed(5)),
        y: Number(quaternion.y.toFixed(5)),
        z: Number(quaternion.z.toFixed(5)),
        w: Number(quaternion.w.toFixed(5))
    };
}


// ========================================
// 11. DISPLAY BONE HIERARCHY
// ========================================

function displayHierarchy(model) {

    const output = [];

    function traverse(object, depth) {

        if (object.isBone) {

            const prefix = "  ".repeat(depth);

            output.push(
                prefix + "├── " + object.name
            );

            object.children.forEach(child => {

                if (child.isBone) {
                    traverse(child, depth + 1);
                }

            });

        } else {

            object.children.forEach(child => {
                traverse(child, depth);
            });

        }
    }

    traverse(model, 0);

    document.getElementById("hierarchy").textContent =
        output.join("\n");
}


// ========================================
// 12. DISPLAY BONE TABLE
// ========================================

function displayBoneTable(report) {

    const table = document.getElementById("boneTable");

    table.innerHTML = "";

    report.forEach(bone => {

        const row = document.createElement("tr");

        const directions = bone.childDirections
            .map(item =>
                `${item.name}: ${formatVector(item.direction)}`
            )
            .join("\n");

        row.innerHTML = `
            <td>
                <span class="bone-name"></span>
                <br>
                <small>${bone.index}</small>
            </td>

            <td></td>

            <td></td>

            <td></td>

            <td></td>

            <td></td>
        `;

        row.cells[0].querySelector(".bone-name").textContent =
            bone.name;

        row.cells[0].querySelector(".bone-name").addEventListener(
            "click",
            () => focusBone(bone.name)
        );

        row.cells[1].textContent =
            bone.parentBone || "None";

        row.cells[2].textContent =
            bone.childBones.join(", ") || "None";

        row.cells[3].textContent =
            formatVector(bone.worldPosition);

        row.cells[4].textContent =
            formatVector(bone.localPosition);

        row.cells[5].textContent =
            directions || "No bone children";

        table.appendChild(row);

    });
}


// ========================================
// 13. FORMAT VECTOR
// ========================================

function formatVector(vector) {

    return `X: ${vector.x}, Y: ${vector.y}, Z: ${vector.z}`;
}


// ========================================
// 14. FOCUS SELECTED BONE
// ========================================

function focusBone(boneName) {

    if (!loadedModel) return;

    const bone = loadedModel.getObjectByName(boneName);

    if (!bone) return;

    const position = new THREE.Vector3();

    bone.getWorldPosition(position);

    controls.target.copy(position);

    camera.position.copy(position).add(
        new THREE.Vector3(1, 1, 2)
    );

    controls.update();

    console.log("Selected bone:", boneName);
}


// ========================================
// 15. FILTER BONE TABLE
// ========================================

document.getElementById("search").addEventListener(
    "input",
    (event) => {

        const query = event.target.value.toLowerCase();

        const filtered = skeletonReport.filter(bone =>
            bone.name.toLowerCase().includes(query)
        );

        displayBoneTable(filtered);

    }
);


// ========================================
// 16. DOWNLOAD JSON REPORT
// ========================================

document.getElementById("downloadBtn").addEventListener(
    "click",
    () => {

        if (!skeletonReport.length) {
            alert("Skeleton report is not ready.");
            return;
        }

        const json = JSON.stringify(
            skeletonReport,
            null,
            4
        );

        const blob = new Blob(
            [json],
            { type: "application/json" }
        );

        const url = URL.createObjectURL(blob);

        const link = document.createElement("a");

        link.href = url;

        link.download =
            "human_rigged_skeleton_report.json";

        link.click();

        URL.revokeObjectURL(url);

    }
);


// ========================================
// 17. FRAME MODEL
// ========================================

function frameModel(model) {

    const box = new THREE.Box3().setFromObject(model);

    const center = new THREE.Vector3();

    const size = new THREE.Vector3();

    box.getCenter(center);

    box.getSize(size);

    const maxDimension = Math.max(
        size.x,
        size.y,
        size.z
    );

    const distance = maxDimension * 2.5;

    controls.target.copy(center);

    camera.position.set(
        center.x + distance,
        center.y + distance * 0.5,
        center.z + distance
    );

    camera.near = Math.max(maxDimension / 1000, 0.001);

    camera.far = Math.max(maxDimension * 100, 100);

    camera.updateProjectionMatrix();

    controls.update();
}


// ========================================
// 18. RESPONSIVE VIEWER
// ========================================

window.addEventListener("resize", () => {

    const width = viewer.clientWidth;

    const height = viewer.clientHeight;

    camera.aspect = width / height;

    camera.updateProjectionMatrix();

    renderer.setSize(width, height);

});


// ========================================
// 19. ANIMATION LOOP
// ========================================

function animate() {

    requestAnimationFrame(animate);

    controls.update();

    renderer.render(scene, camera);

}

animate();
    