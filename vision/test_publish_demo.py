import unittest
from publish_demo import validate_base, build_updates

class DemoTests(unittest.TestCase):
    def test_loopback_only(self):
        self.assertEqual(validate_base("http://127.0.0.1:8787/api/class"), "http://127.0.0.1:8787/api/class")
        for url in ("https://example.org/api/class", "http://127.0.0.1@example.org/api/class", "http://localhost/api/class?secret=x"):
            with self.assertRaises(ValueError):
                validate_base(url)

    def test_only_seeded_present_student(self):
        s = {"session": {"status": "open"}, "occupants": [
            {"studentNo": "02", "displayName": "林二", "studentId": "two", "state": "seated", "source": "checkin"},
            {"studentNo": "01", "displayName": "陈一", "studentId": "one", "state": "seated", "source": "checkin"}]}
        self.assertEqual(build_updates(s), [{"studentId": "one", "x": -1.7, "z": 0.4, "state": "walking", "source": "sim"}])
        s["occupants"][1]["state"] = "frozen"
        self.assertEqual(build_updates(s), [])
        s["session"]["status"] = "closed"
        self.assertEqual(build_updates(s), [])

if __name__ == "__main__":
    unittest.main()
