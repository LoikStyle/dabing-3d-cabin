#!/usr/bin/env python3
"""Local dual-camera anonymous MOT benchmark. No network output or recording."""
import argparse
import os
import threading
import time

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--model", required=True, help="Path to local detector weights")
    parser.add_argument("--device", default="cpu")
    parser.add_argument("--imgsz", type=int, default=640)
    parser.add_argument("--seconds", type=float, default=60)
    args = parser.parse_args()
    if not os.path.isfile(args.model):
        parser.error("Use an existing local model file; no automatic weight download.")
    sources = [os.environ.get("CAMERA_A"), os.environ.get("CAMERA_B")]
    if not all(sources):
        parser.error("Set CAMERA_A and CAMERA_B (RTSP URLs or local video paths).")
    if args.seconds <= 0 or args.imgsz <= 0:
        parser.error("seconds and imgsz must be positive")
    import cv2
    from ultralytics import YOLO
    stop = threading.Event()

    class Input:
        def __init__(self, source):
            self.source = source
            self.lock = threading.Lock()
            self.frame = None
            self.index = 0
            self.done = False
            self.thread = threading.Thread(target=self.read, daemon=True)

        def read(self):
            cap = cv2.VideoCapture(self.source)
            try:
                while not stop.is_set() and cap.isOpened():
                    ok, frame = cap.read()
                    if not ok:
                        break
                    with self.lock:
                        self.index += 1
                        self.frame = (self.index, time.monotonic(), frame)
            finally:
                cap.release()
                with self.lock:
                    self.done = True

        def latest(self):
            with self.lock:
                return self.frame, self.done

    inputs = [Input(source) for source in sources]
    # Separate model/tracker instances prevent local track IDs mixing across cameras.
    models = [YOLO(args.model), YOLO(args.model)]
    for camera in inputs:
        camera.thread.start()
    started = time.monotonic()
    counts = [0, 0]
    last = [0, 0]
    age = [[], []]
    infer = [[], []]
    maximum_people = [0, 0]
    try:
        while time.monotonic() - started < args.seconds:
            active = False
            finished = True
            for i, camera in enumerate(inputs):
                data, done = camera.latest()
                finished = finished and done
                if data is None or data[0] == last[i]:
                    continue
                index, received, frame = data
                last[i] = index
                active = True
                t = time.monotonic()
                result = models[i].track(frame, persist=True, tracker="bytetrack.yaml",
                    classes=[0], imgsz=args.imgsz, device=args.device, verbose=False)[0]
                end = time.monotonic()
                counts[i] += 1
                infer[i].append((end - t) * 1000)
                age[i].append((end - received) * 1000)
                maximum_people[i] = max(maximum_people[i], len(result.boxes))
            if finished:
                break
            if not active:
                time.sleep(0.01)
    finally:
        stop.set()
        for camera in inputs:
            camera.thread.join(timeout=2)
    elapsed = max(time.monotonic() - started, 0.001)
    def p95(values):
        return round(sorted(values)[min(len(values)-1, int(0.95 * len(values)))], 1) if values else None
    for i in range(2):
        print({"camera": "AB"[i], "processed": counts[i],
               "effective_fps": round(counts[i] / elapsed, 2),
               "infer_p95_ms": p95(infer[i]), "local_frame_age_p95_ms": p95(age[i]),
               "max_detections": maximum_people[i]})
    if not all(counts):
        raise SystemExit("No usable frames from one or both cameras; verify local sources.")
    print("Frame age starts at local decode, not camera capture; no identity or location accuracy measured.")

if __name__ == "__main__":
    main()
