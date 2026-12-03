# MediaPipe + your GLB: Real-time body motion retargeting

This project uses your supplied `human_rigged.glb`, MediaPipe Pose Landmarker world landmarks, and Three.js to animate the rig from webcam movement.

## Requirements
- Windows 10/11, macOS, or Linux
- A modern Chrome or Edge browser
- Python 3 installed (only to run a local web server)
- Internet connection on first run (Three.js and MediaPipe are loaded from CDNs)
- Webcam permission

## Run on Windows
1. Extract the ZIP file.
2. Make sure `human_rigged.glb`, `index.html`, `app.js`, and `style.css` are in the same folder.
3. Open Command Prompt in that folder.
4. Run:
   ```bat
   python -m http.server 8000
   ```
   If `python` is not recognized, try `py -m http.server 8000`.
5. Open **http://localhost:8000** in Chrome or Edge.
6. Wait for the 3D model to load, click **Start camera**, and allow webcam access.
7. Stand far enough back for your full body to be visible.

Do not open `index.html` directly by double-clicking it. Webcam access and ES modules need a local server (`localhost` is a secure browser context).

## What is included
- `human_rigged.glb`: your uploaded rigged 3D model
- `index.html`: app layout and import map
- `app.js`: webcam, MediaPipe, landmark display, and bone retargeting
- `style.css`: interface styling

## How the retargeting works
1. MediaPipe detects 33 pose landmarks and returns `worldLandmarks` in metres.
2. The app smooths the world XYZ positions to reduce jitter.
3. It calculates vectors between key joints (shoulder→elbow, elbow→wrist, hip→knee, knee→ankle, etc.).
4. It compares those vectors with the GLB rig's rest-pose bone directions.
5. It calculates a quaternion rotation and applies it to the corresponding GLB bone.

## Important model-specific mapping
The GLB has one skin with 46 joints, generic names, and no animation clips. The main inferred mapping used here is:
- `bone_0`–`bone_3`: pelvis / spine chain
- `bone_4`–`bone_5`: neck / head chain
- `bone_6`–`bone_9`: one arm chain
- `bone_22`–`bone_25`: other arm chain
- `bone_38`–`bone_40`: one leg chain
- `bone_42`–`bone_44`: other leg chain

The arm and leg side assignment is inferred from the model's rest-pose coordinates. If the character moves the opposite arm or leg, edit `LEFT_RIGHT_SWAP` near the top of `app.js` from `false` to `true`.

## Notes / limitations
- Pose Landmarker tracks the main body, not detailed finger articulation. Finger bones are not individually animated.
- A single webcam gives estimated 3D pose; occluded joints and fast movement can cause jitter or tracking loss.
- This starter retargeter primarily drives torso, head, arms, and legs. It does not yet retarget root translation, detailed hand/finger poses, foot roll, or full anatomical twist.
- If the model's arms are not aligned correctly, the generic bone names and rest-pose axes may require small mapping adjustments. Use the skeleton helper checkbox to inspect the rig.
- The browser needs internet access to download the MediaPipe model and libraries on first load.
- Webcam frames are processed in the browser; the app does not upload or save webcam video.

## Troubleshooting
- **Camera does not open:** use `http://localhost:8000`, not a `file://` URL. Check browser camera permissions and close apps already using the webcam.
- **Black model area:** check that `human_rigged.glb` is next to `index.html`; open browser DevTools (F12) and check Console.
- **MediaPipe fails to load:** check internet access; allow the Google Storage and jsDelivr CDN domains.
- **Low FPS:** close other camera apps, reduce webcam resolution in `getUserMedia`, or use a GPU-enabled browser.
