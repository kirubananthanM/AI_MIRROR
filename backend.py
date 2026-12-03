import asyncio
import json
import math
import os
import time
import urllib.request

import cv2
import mediapipe as mp
import numpy as np
import websockets

from mediapipe.tasks import python
from mediapipe.tasks.python import vision


# ==========================================
# CONFIGURATION
# ==========================================

# "lite"  = fastest, least accurate
# "full"  = good balance (default)
# "heavy" = most accurate (better depth / z), needs a faster PC
MODEL_VARIANT = "full"

MODEL_FILE = f"pose_landmarker_{MODEL_VARIANT}.task"

MODEL_URL = (
    "https://storage.googleapis.com/mediapipe-models/"
    f"pose_landmarker/pose_landmarker_{MODEL_VARIANT}/float16/1/"
    f"pose_landmarker_{MODEL_VARIANT}.task"
)

CAMERA_INDEX = 0

CAMERA_WIDTH = 1280
CAMERA_HEIGHT = 720

WS_HOST = "127.0.0.1"
WS_PORT = 8765

# One-Euro filter (adaptive smoothing).
#   MIN_CUTOFF : lower  -> smoother when you hold still (less jitter)
#   BETA       : higher -> less lag when you move fast
FILTER_MIN_CUTOFF = 1.2
FILTER_BETA = 12.0
FILTER_D_CUTOFF = 1.0

# If no person is seen for this long, the filter forgets its history
# so the avatar does not "smear" from the old position to the new one.
LOST_RESET_SECONDS = 0.5


# ==========================================
# ONE-EURO FILTER
# ==========================================
#
# Smooths strongly while a joint is (nearly) still and relaxes
# automatically while it moves quickly, so you get no jitter AND
# little lag.  Works on whole numpy arrays (all 33 landmarks at once).

class OneEuroFilter:

    def __init__(self, min_cutoff, beta, d_cutoff=1.0):

        self.min_cutoff = min_cutoff
        self.beta = beta
        self.d_cutoff = d_cutoff

        self.reset()

    def reset(self):

        self.x = None
        self.dx = None
        self.t = None

    @staticmethod
    def _alpha(cutoff, dt):

        tau = 1.0 / (2.0 * math.pi * cutoff)

        return 1.0 / (1.0 + tau / dt)

    def __call__(self, value, t):

        if self.x is None:

            self.x = value.copy()
            self.dx = np.zeros_like(value)
            self.t = t

            return value.copy()

        dt = max(t - self.t, 1e-3)

        self.t = t

        # filtered speed
        speed = (value - self.x) / dt

        a_d = self._alpha(self.d_cutoff, dt)

        self.dx = a_d * speed + (1.0 - a_d) * self.dx

        # faster motion -> higher cutoff -> less smoothing
        cutoff = self.min_cutoff + self.beta * np.abs(self.dx)

        a = self._alpha(cutoff, dt)

        self.x = a * value + (1.0 - a) * self.x

        return self.x.copy()


# ==========================================
# DOWNLOAD MEDIAPIPE MODEL
# ==========================================

def download_model():

    if not os.path.exists(MODEL_FILE):

        print(f"Downloading MediaPipe model ({MODEL_VARIANT})...")

        urllib.request.urlretrieve(
            MODEL_URL,
            MODEL_FILE
        )

        print("Model downloaded successfully!")


# ==========================================
# INITIALIZE POSE LANDMARKER
# ==========================================

def create_landmarker():

    options = vision.PoseLandmarkerOptions(

        base_options=python.BaseOptions(
            model_asset_path=MODEL_FILE
        ),

        running_mode=vision.RunningMode.VIDEO,

        num_poses=1,

        min_pose_detection_confidence=0.55,

        min_pose_presence_confidence=0.55,

        min_tracking_confidence=0.55,

        output_segmentation_masks=False
    )

    return vision.PoseLandmarker.create_from_options(
        options
    )


# Standard MediaPipe Pose connections (for the preview window)
CONNECTIONS = [
    (11, 12),
    (11, 13), (13, 15),
    (15, 17), (15, 19), (15, 21),
    (12, 14), (14, 16),
    (16, 18), (16, 20), (16, 22),
    (11, 23), (12, 24),
    (23, 24),
    (23, 25), (25, 27),
    (27, 29), (29, 31),
    (24, 26), (26, 28),
    (28, 30), (30, 32)
]


def draw_skeleton(frame, points):

    h, w = frame.shape[:2]

    for a, b in CONNECTIONS:

        pa = points[a]
        pb = points[b]

        if pa.visibility > 0.4 and pb.visibility > 0.4:

            cv2.line(
                frame,
                (int(pa.x * w), int(pa.y * h)),
                (int(pb.x * w), int(pb.y * h)),
                (70, 220, 150),
                2
            )

    for point in points:

        if point.visibility > 0.4:

            cv2.circle(
                frame,
                (int(point.x * w), int(point.y * h)),
                4,
                (30, 190, 255),
                -1
            )


# ==========================================
# WEBSOCKET + WEBCAM
# ==========================================

async def main():

    download_model()

    landmarker = create_landmarker()

    clients = set()

    # WebSocket connection handler
    async def handler(websocket):

        clients.add(websocket)

        print("Three.js connected!")

        try:
            await websocket.wait_closed()

        finally:
            clients.discard(websocket)

            print("Three.js disconnected!")

    server = await websockets.serve(
        handler,
        WS_HOST,
        WS_PORT
    )

    print(
        f"WebSocket running at ws://{WS_HOST}:{WS_PORT}"
    )

    # ======================================
    # OPEN WEBCAM
    # ======================================

    backend = (
        cv2.CAP_DSHOW
        if os.name == "nt"
        else cv2.CAP_ANY
    )

    camera = cv2.VideoCapture(
        CAMERA_INDEX,
        backend
    )

    camera.set(
        cv2.CAP_PROP_FRAME_WIDTH,
        CAMERA_WIDTH
    )

    camera.set(
        cv2.CAP_PROP_FRAME_HEIGHT,
        CAMERA_HEIGHT
    )

    if not camera.isOpened():

        raise RuntimeError(
            "Unable to access webcam. "
            "Try CAMERA_INDEX = 1."
        )

    print("Webcam started!")

    # one filter instance for all 33 landmarks x (x, y, z)
    position_filter = OneEuroFilter(
        FILTER_MIN_CUTOFF,
        FILTER_BETA,
        FILTER_D_CUTOFF
    )

    last_seen = time.perf_counter()

    start_time = time.perf_counter()

    previous_timestamp = -1

    # ======================================
    # MEDIAPIPE PROCESSING LOOP
    # ======================================

    try:

        while True:

            success, frame = camera.read()

            if not success:
                await asyncio.sleep(0.01)
                continue

            # Convert BGR to RGB
            rgb = cv2.cvtColor(
                frame,
                cv2.COLOR_BGR2RGB
            )

            mp_image = mp.Image(
                image_format=mp.ImageFormat.SRGB,
                data=rgb
            )

            now = time.perf_counter()

            timestamp = max(
                previous_timestamp + 1,
                int((now - start_time) * 1000)
            )

            previous_timestamp = timestamp

            # Run MediaPipe
            result = landmarker.detect_for_video(
                mp_image,
                timestamp
            )

            payload = {
                "type": "pose",
                "timestamp": timestamp,
                "landmarks": None
            }

            # ==================================
            # EXTRACT WORLD LANDMARKS
            # ==================================

            if result.pose_world_landmarks:

                last_seen = now

                pose = result.pose_world_landmarks[0]

                raw = np.array(
                    [
                        [
                            point.x,
                            point.y,
                            point.z,
                            (
                                point.visibility
                                if point.visibility is not None
                                else 1.0
                            )
                        ]
                        for point in pose
                    ],
                    dtype=np.float32
                )

                # Smooth the 3D positions only.  Visibility stays raw,
                # so the browser reacts immediately when a joint is lost.
                xyz = position_filter(raw[:, :3], now)

                payload["landmarks"] = [

                    {
                        "x": float(xyz[i, 0]),
                        "y": float(xyz[i, 1]),
                        "z": float(xyz[i, 2]),
                        "visibility": float(raw[i, 3])
                    }

                    for i in range(len(xyz))
                ]

                # ==================================
                # DRAW CAMERA SKELETON
                # ==================================

                if result.pose_landmarks:

                    draw_skeleton(frame, result.pose_landmarks[0])

            elif now - last_seen > LOST_RESET_SECONDS:

                # Person left the frame: forget the old positions.
                position_filter.reset()

            # ==================================
            # SEND DATA TO THREE.JS
            # ==================================

            if clients:

                message = json.dumps(
                    payload,
                    separators=(",", ":")
                )

                broadcast = getattr(websockets, "broadcast", None)

                if broadcast is not None:

                    # non-blocking: a slow browser cannot stall the camera
                    broadcast(clients, message)

                else:

                    disconnected = set()

                    for client in tuple(clients):

                        try:

                            await client.send(message)

                        except websockets.ConnectionClosed:

                            disconnected.add(client)

                    clients.difference_update(disconnected)

            # ==================================
            # DISPLAY WEBCAM
            # ==================================

            cv2.imshow(
                "Python MediaPipe Pose Detection",
                cv2.flip(frame, 1)
            )

            if cv2.waitKey(1) & 0xFF == ord("q"):
                break

            await asyncio.sleep(0)

    finally:

        camera.release()

        cv2.destroyAllWindows()

        landmarker.close()

        server.close()

        await server.wait_closed()


# ==========================================
# RUN
# ==========================================

if __name__ == "__main__":

    try:

        asyncio.run(main())

    except KeyboardInterrupt:

        print("Application stopped.")