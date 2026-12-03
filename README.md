# Webcam Pose to 3D Avatar

Live motion capture in the browser. Your webcam is analysed by MediaPipe (Python), and a rigged human GLB model in Three.js copies your movements.

```
Webcam -> backend.py (MediaPipe + smoothing) -> WebSocket -> app.js (bone retargeting) -> Three.js avatar
```

## Project files

| File | Purpose |
|---|---|
| `backend.py` | Reads the webcam, detects 33 body points, smooths them, sends them over WebSocket |
| `app.js` | Loads the GLB, converts the points to bone rotations, renders the scene |
| `index.html` | Your page (must contain the element IDs listed below and an import map for `three`) |
| `human_rigged.glb` | The rigged character (bones named `bone_0` ... `bone_45`) |

## Requirements

- Python 3.9+
- A webcam
- A modern browser with WebGL

```bash
pip install opencv-python mediapipe numpy websockets
```

`three` is loaded in the browser through the import map in `index.html` (for example from a CDN), so no npm install is needed.

## Run

1. Start the backend (the model file is downloaded automatically on first run):
   ```bash
   python backend.py
   ```
   A preview window opens. Press `q` in it to quit.
2. Serve the project folder over HTTP (browsers block ES modules and GLB loading from `file://`):
   ```bash
   python -m http.server 8000
   ```
3. Open `http://localhost:8000/` in the browser. The page shows "Python Backend Connected" when it is linked to the backend.

If the webcam does not open, change `CAMERA_INDEX` in `backend.py` (try `1`).

## Keyboard controls (browser)

| Key | Action |
|---|---|
| `C` | Calibrate the head. Look straight at the camera, then press it |
| `M` | Toggle mirror mode |

## Required HTML element IDs

`app.js` expects these IDs in `index.html`:

`stage`, `count`, `coords`, `fps`, `poseStatus`, `connection`, `strength`, `strengthOut`, `visibility`, `visibilityOut`, `showBones`, `reset`

- **strength** slider: how fast the avatar follows you (low = smoother, high = snappier).
- **visibility** slider: minimum visibility a body point needs before it is used.
- **showBones**: shows the skeleton lines.
- **reset**: returns the avatar to its rest pose.

## Configuration

### `backend.py`

| Setting | Meaning |
|---|---|
| `MODEL_VARIANT` | `lite`, `full` (default) or `heavy`. Heavy is the most accurate (better depth) but slower |
| `CAMERA_INDEX`, `CAMERA_WIDTH`, `CAMERA_HEIGHT` | Webcam selection and resolution |
| `WS_HOST`, `WS_PORT` | WebSocket address. Must match `WS_URL` in `app.js` |
| `FILTER_MIN_CUTOFF` | Lower = less jitter when you hold still (default 1.2) |
| `FILTER_BETA` | Higher = less lag when you move fast (default 12) |
| `LOST_RESET_SECONDS` | Time without a person before smoothing history is cleared |

### `app.js`

| Setting | Meaning |
|---|---|
| `MIRROR` | `false`: the avatar acts like a person facing you. `true`: acts like a mirror |
| `DEPTH_SCALE` | Scales MediaPipe depth (z). Use below 1 (for example 0.7) if depth is noisy |
| `BODY_COLLISION` | Stops arms from passing through the torso |
| `COLLISION` | Torso size used for collision: `radiusX`, `radiusZ`, `armRadius`, `top`, `bottom` |
| `GROUND_SNAP` | Lowers the hips when both feet rise (squats) |
| `HIPS_LEAN_FOLLOW` | How much the pelvis leans with the spine (0 = upright) |
| `HEAD_NEUTRAL_PITCH` | Default head tilt correction (use `C` to calibrate instead) |
| `CLAVICLE_FOLLOW`, `CLAVICLE_MAX_ANGLE` | How much the collar bone follows a raised arm |
| `REST_RETURN_RATE` | Speed of returning to rest when a body part is hidden |
| `STALE_MS` | No data for this long -> avatar eases back to rest |
| `BONES` | Bone names of the model. Change these to use another rig |

## How it works

### 1. Detection (`backend.py`)
MediaPipe returns 33 **world landmarks**: 3D points in metres, with the origin at your hips. A One-Euro filter smooths them. It smooths strongly when a point is still (no jitter) and relaxes when it moves fast (no lag). The result is sent as JSON about 30 times per second.

### 2. Retargeting (`app.js`)
The avatar copies **directions**, not positions. Each bone is rotated so it points the same way as the matching part of your body. Bone lengths never change, so the avatar never stretches.

The skeleton is a parent/child tree, so bones are processed parent first:

```
hips -> spine -> chest -> neck -> head
                      -> clavicle -> upper arm -> forearm -> hand
hips -> thigh -> shin -> foot
```

For each limb bone, the code finds the smallest rotation that turns the bone's rest direction into your live direction, measured from the parent's current orientation. Because of this, bending the elbow rotates only the forearm; the shoulder and elbow stay in place.

### 3. Bone map for `human_rigged.glb`

| Bone | Role | Bone | Role |
|---|---|---|---|
| `bone_0` | hips | `bone_38` / `bone_42` | right / left thigh |
| `bone_1-3` | spine | `bone_39` / `bone_43` | shin |
| `bone_4` | neck | `bone_40` / `bone_44` | foot |
| `bone_5` | head | `bone_41` / `bone_45` | toe |
| `bone_6` / `bone_22` | right / left clavicle | `bone_7` / `bone_23` | upper arm (pivot = shoulder) |
| `bone_8` / `bone_24` | forearm (pivot = elbow) | `bone_9` / `bone_25` | hand (pivot = wrist) |

Right is the model's -X side, left is +X. The model faces +Z (towards the camera).

### 4. Smoothing in the browser
Incoming data is only stored. Every screen frame the avatar moves part of the way to the latest pose, with `alpha = 1 - exp(-k * dt)`. This keeps the motion smooth at any frame rate.

### 5. Body collision
A torso-shaped ellipse tube is placed around the spine. If an elbow or wrist would end up inside it, the limb direction is adjusted so it rests on the surface instead.

## Troubleshooting

| Problem | Fix |
|---|---|
| "Backend Disconnected" | Start `backend.py` first. Check the port matches in both files |
| Black page or GLB error | Serve with `python -m http.server`, do not open the file directly |
| Left and right are swapped | Press `M` or change `MIRROR` |
| Avatar is shaky | Lower `FILTER_MIN_CUTOFF` or lower the `strength` slider |
| Avatar lags behind you | Raise `FILTER_BETA` or raise the `strength` slider |
| Arms clip into the body | Increase the `COLLISION` radii or `armRadius` |
| Arms float away from the body | Decrease them |
| Pointing at the camera looks wrong | Lower `DEPTH_SCALE`, try `MODEL_VARIANT = "heavy"`, light the room well |
| Head looks tilted | Look straight ahead and press `C` |
| Avatar crouches when you lift both legs | Set `GROUND_SNAP = false` |
| Legs are odd when seated | Raise the `visibility` slider so hidden legs are ignored |
| Console: "Bone not found in GLB" | The model's bone names differ. Update `BONES` in `app.js` |

## Known limitations

- Depth (z) from a single camera is the least accurate axis.
- Forearm and hand roll (turning the palm) are not tracked.
- Fingers are not tracked individually.
- The avatar stays in place: walking and jumping are not tracked.
- Leg-to-leg and arm-to-head collisions are not handled.

## Testing without a camera

`app.js` exposes a small hook for the browser console:

```js
__avatar.step(landmarks33, 1.0)   // apply a pose of 33 {x, y, z, visibility} points
__avatar.feed(landmarks33)        // behaves like a WebSocket frame
```

It can be removed from the bottom of `app.js` if you do not need it.

## Using a different model

1. Open the GLB and find the bone names for hips, spine, neck, head, upper arm, forearm, hand, thigh, shin, foot and toe.
2. Update `BONES` in `app.js`. The hand's `handTips` should list the first bones of the fingers.
3. Check which way the model faces. The code assumes +Z. If it differs, rotate the model after loading.
4. If the torso is a different size, adjust `COLLISION`. The values are for a model about 3 units tall and are scaled automatically.
