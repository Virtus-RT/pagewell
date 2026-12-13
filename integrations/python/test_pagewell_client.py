import io
import json
import unittest
import urllib.parse
from unittest import mock

import pagewell_client
from pagewell_client import BatchAbortedError, BatchActivityTracker


class FakeServer:
    """Answers urlopen like the agent API; `/wait` returns the scripted asks in order."""

    def __init__(self, wait_statuses):
        self.wait_statuses = list(wait_statuses)
        self.wait_queries = []
        self.clock = 0.0

    def urlopen(self, req, timeout):
        url = urllib.parse.urlsplit(req.full_url)
        if url.path.endswith("/wait"):
            query = urllib.parse.parse_qs(url.query)
            self.wait_queries.append(query)
            status = self.wait_statuses.pop(0)
            if status == "pending":
                self.clock += float(query["timeout"][0])
            body = {"ask": {"id": "int_breaker", "status": status}, "timedOut": status == "pending"}
        elif url.path.endswith("/asks"):
            body = {"ask": {"id": "int_breaker", "status": "pending"}}
        else:
            body = {}
        return mock.MagicMock(
            __enter__=lambda _self: io.BytesIO(json.dumps(body).encode()),
            __exit__=lambda *_args: False,
        )


def trip_breaker(server, **options):
    tracker = BatchActivityTracker(
        title="OCR batch",
        enabled=True,
        circuit_breaker=True,
        max_consecutive_failures=1,
        api_url="https://pagewell.test",
        agent_token="pagewell_test",
        webhook_url="",
        **options,
    )
    with mock.patch.object(pagewell_client.urllib.request, "urlopen", server.urlopen), mock.patch.object(
        pagewell_client.time, "monotonic", lambda: server.clock
    ):
        tracker._active = True
        tracker.record_failure("boom")
    return tracker


class CircuitBreakerTest(unittest.TestCase):
    def test_continue_resumes_the_batch(self):
        server = FakeServer(["yes"])
        tracker = trip_breaker(server)
        self.assertEqual(tracker._consecutive_failures, 0)

    def test_abort_raises(self):
        with self.assertRaises(BatchAbortedError):
            trip_breaker(FakeServer(["no"]), abort_on_timeout=False)

    def test_waits_in_server_sized_slices_until_its_own_deadline(self):
        server = FakeServer(["pending", "pending", "yes"])
        tracker = trip_breaker(server, breaker_wait_seconds=70)
        self.assertEqual(tracker._consecutive_failures, 0)
        self.assertEqual(len(server.wait_queries), 3)
        for query in server.wait_queries:
            self.assertNotIn("timeoutSeconds", query)
            self.assertLessEqual(float(query["timeout"][0]), 25)

    def test_gives_up_at_its_deadline(self):
        server = FakeServer(["pending"] * 10)
        with self.assertRaises(BatchAbortedError):
            trip_breaker(server, breaker_wait_seconds=60)
        self.assertEqual(sum(float(q["timeout"][0]) for q in server.wait_queries), 60)

    def test_dismissed_ask_counts_as_no_answer(self):
        trip_breaker(FakeServer(["dismissed"]), abort_on_timeout=False)
        with self.assertRaises(BatchAbortedError):
            trip_breaker(FakeServer(["dismissed"]))


if __name__ == "__main__":
    unittest.main()
