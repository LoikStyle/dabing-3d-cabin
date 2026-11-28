#!/usr/bin/env python3
"""Exercise the existing position API with synthetic data, on loopback only."""
import argparse
import json
import os
import urllib.request
from urllib.parse import urlsplit

def validate_base(base):
    url = urlsplit(base)
    if (url.scheme != "http" or url.hostname not in ("127.0.0.1", "localhost")
            or url.username or url.password or url.query or url.fragment
            or url.path.rstrip("/") != "/api/class"):
        raise ValueError("Only local http://127.0.0.1:<port>/api/class is allowed.")
    return base.rstrip("/")

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None

def request(base, path, payload=None):
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())
    req = urllib.request.Request(base + path,
        data=None if payload is None else json.dumps(payload).encode(),
        headers={"Content-Type": "application/json"} if payload is not None else {})
    with opener.open(req, timeout=5) as response:
        return json.load(response)

def build_updates(snapshot):
    if not snapshot.get("session") or snapshot["session"].get("status") != "open":
        return []
    # Only test IDs explicitly seeded by serve-class.mjs; never infer a person's identity.
    person = next((p for p in snapshot.get("occupants", [])
                   if p.get("studentNo") == "01" and p.get("displayName") == "陈一"
                   and p.get("state") == "seated" and p.get("source") == "checkin"), None)
    if not person:
        return []
    return [{"studentId": person["studentId"], "x": -1.7, "z": 0.4,
             "state": "walking", "source": "sim"}]

def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--base", default="http://127.0.0.1:8787/api/class")
    p.add_argument("--apply", action="store_true", help="Write synthetic location to seeded local class only")
    args = p.parse_args()
    base = validate_base(args.base)
    snapshot = request(base, "/session/current")
    updates = build_updates(snapshot)
    if not updates:
        raise SystemExit("Open the seeded test class and check in test student 01 first.")
    print("Synthetic local test:", len(updates), "update(s); apply =", args.apply)
    if not args.apply:
        return
    key = os.environ.get("CLASS_TRACKER_KEY")
    if not key:
        raise SystemExit("Set CLASS_TRACKER_KEY in your local environment.")
    result = request(base, "/position", {"trackerKey": key,
                     "sessionId": snapshot["session"]["id"], "updates": updates})
    if result.get("rejected") or result.get("updated") != len(updates):
        raise SystemExit("Position API rejected a test update.")
    print("Position API accepted", result["updated"], "synthetic update(s).")

if __name__ == "__main__":
    main()
