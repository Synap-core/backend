"""The server's contract, with a fake engine: no model, no install.

NOT covered: real decoding, voice detection and Whisper itself (WhisperEngine
needs the image; decode_bounded is tested with a fake PyAV). smoke/smoke.py covers those, in the built image.
"""

import http.client
import json
import socket
import threading
import types
import unittest

import server


class FakeEngine:
    name = "fake"
    languages = frozenset({"fr", "en"})

    def __init__(self):
        self.calls = []
        self.modes = []
        self.act = lambda client_gone: None

    def transcribe(self, audio, language, client_gone, mode="best"):
        self.calls.append((audio, language))
        self.modes.append(mode)
        self.act(client_gone)
        return {"text": "Bonjour à tous", "durationMs": 1200, "model": self.name}


def form(fields, boundary="XbX"):
    body = b""
    for name, value, filename in fields:
        disposition = f'form-data; name="{name}"'
        if filename:
            disposition += f'; filename="{filename}"'
        body += f"--{boundary}\r\nContent-Disposition: {disposition}\r\n".encode()
        if filename:
            body += b"Content-Type: audio/webm\r\n"
        body += b"\r\n" + value + b"\r\n"
    return body + f"--{boundary}--\r\n".encode()


class FakeAv:
    """Just enough PyAV for decode_bounded: a container that reports `header`
    (microseconds, or None) and decodes `frames` frames of `frame_samples`
    samples each (the indexes in `invalid` raise InvalidDataError), counting
    how many it was asked to decode. FIFO and resampler pass samples through."""

    def __init__(
        self, header, frames, frame_samples=server.SAMPLE_RATE, no_track=False,
        invalid=(),
    ):
        self.header, self.frames, self.frame_samples = header, frames, frame_samples
        self.no_track = no_track
        self.decoded = 0
        outer = self

        class InvalidDataError(Exception):
            pass

        class Array:
            def __init__(self, n):
                self.n = n

            def tobytes(self):
                return bytes(2 * self.n)

        class Frame:
            pts = 0

            def __init__(self, n):
                self.n = n

            def to_ndarray(self):
                return Array(self.n)

        class Container:
            duration = outer.header
            streams = types.SimpleNamespace(audio=[] if no_track else ["track"])

            def __enter__(self):
                return self

            def __exit__(self, *exc):
                return False

            def decode(self, audio):
                assert audio == 0
                index = iter(range(outer.frames))

                class Decoding:  # an iterator that survives an exception
                    def __iter__(self):
                        return self

                    def __next__(self):
                        i = next(index)
                        outer.decoded += 1
                        if i in invalid:
                            raise InvalidDataError()
                        return Frame(outer.frame_samples)

                return Decoding()

        class AudioFifo:
            def __init__(self):
                self.samples = 0

            def write(self, frame):
                assert frame.pts is None  # the resampler's timestamp check
                self.samples += frame.n

            def read(self):
                n, self.samples = self.samples, 0
                return Frame(n)

        class Resampler:
            def __init__(self, **kwargs):
                pass

            def resample(self, frame):
                return [] if frame is None else [frame]

        self.open = lambda *args, **kwargs: Container()
        self.error = types.SimpleNamespace(InvalidDataError=InvalidDataError)
        self.audio = types.SimpleNamespace(
            resampler=types.SimpleNamespace(AudioResampler=Resampler),
            fifo=types.SimpleNamespace(AudioFifo=AudioFifo),
        )


class DecodeBoundedTest(unittest.TestCase):
    def assert_stopped_near_the_bound(self, av):
        # The FIFO groups 500000 samples (31 one-second frames) before the
        # first output, so decoding overshoots the 10 s bound by one group at
        # most: nowhere near the 1000 frames the clip holds.
        self.assertLessEqual(av.decoded, 10 + 32)

    def test_an_invalid_frame_in_the_middle_is_skipped(self):
        av = FakeAv(header=None, frames=5, invalid={2})
        raw = server.decode_bounded(b"x", 10, av)
        self.assertEqual(len(raw), 4 * server.SAMPLE_RATE * 2)
        self.assertEqual(av.decoded, 5)  # decoding went on past the damage

    def test_a_normal_clip_decodes_whole(self):
        av = FakeAv(header=3_000_000, frames=3)
        raw = server.decode_bounded(b"x", 10, av)
        self.assertEqual(len(raw), 3 * server.SAMPLE_RATE * 2)
        self.assertEqual(av.decoded, 3)

    def test_a_clip_whose_header_is_too_long_is_refused_before_decoding(self):
        av = FakeAv(header=3 * 3600 * 1_000_000, frames=3)
        with self.assertRaises(server.AudioTooLong):
            server.decode_bounded(b"x", 10, av)
        self.assertEqual(av.decoded, 0)

    def test_decoding_stops_at_the_bound_with_no_header(self):
        av = FakeAv(header=None, frames=1000)
        with self.assertRaises(server.AudioTooLong):
            server.decode_bounded(b"x", 10, av)
        self.assert_stopped_near_the_bound(av)

    def test_decoding_stops_at_the_bound_when_the_header_lies(self):
        av = FakeAv(header=2_000_000, frames=1000)  # says 2 s, holds 1000 s
        with self.assertRaises(server.AudioTooLong):
            server.decode_bounded(b"x", 10, av)
        self.assert_stopped_near_the_bound(av)

    def test_a_clip_exactly_at_the_bound_is_kept(self):
        av = FakeAv(header=None, frames=10)
        self.assertEqual(len(server.decode_bounded(b"x", 10, av)), 10 * 16000 * 2)

    def test_no_sound_track_is_an_index_error(self):
        with self.assertRaises(IndexError):
            server.decode_bounded(b"x", 10, FakeAv(None, 1, no_track=True))


class ServerTest(unittest.TestCase):
    def setUp(self):
        self.engine = FakeEngine()
        self.server = server.make_server(self.engine, ("127.0.0.1", 0))
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)

    def request(self, method, path, body=None, content_type=None):
        conn = http.client.HTTPConnection(*self.server.server_address, timeout=20)
        headers = {"Content-Type": content_type} if content_type else {}
        conn.request(method, path, body, headers)
        response = conn.getresponse()
        payload = json.loads(response.read())
        conn.close()
        return response.status, payload

    def post(self, *fields):
        return self.request(
            "POST", "/transcribe", form(fields), "multipart/form-data; boundary=XbX"
        )

    def assertRefused(self, answer, status, code):
        self.assertEqual((answer[0], answer[1].get("code")), (status, code))

    def test_health(self):
        self.assertEqual(
            self.request("GET", "/health"), (200, {"ok": True, "model": "fake"})
        )

    def test_the_clip_reaches_the_engine_byte_for_byte(self):
        audio = bytes(range(256)) + b"\r\n--Xb\r\n\r\n--\n\r" + b"\r\n"
        status, payload = self.post(
            ("language", b"FR", None), ("file", audio, "mémo.webm")
        )
        self.assertEqual(status, 200)
        self.assertEqual(
            payload, {"text": "Bonjour à tous", "durationMs": 1200, "model": "fake"}
        )
        self.assertEqual(self.engine.calls, [(audio, "fr")])

    def test_no_language_or_auto_means_detect(self):
        self.post(("file", b"a", "a.wav"))
        self.post(("file", b"a", "a.wav"), ("language", b"auto", None))
        self.assertEqual([call[1] for call in self.engine.calls], [None, None])

    def test_mode_defaults_to_best_and_fast_is_passed_on(self):
        self.post(("file", b"a", "a.wav"))
        self.post(("file", b"a", "a.wav"), ("mode", b"", None))
        self.post(("file", b"a", "a.wav"), ("mode", b"Fast", None))
        self.assertEqual(self.engine.modes, ["best", "best", "fast"])

    def test_an_unsure_guess_is_french(self):
        self.assertEqual(server.choose_language("en", 0.9), "en")
        self.assertEqual(server.choose_language("cy", 0.3), "fr")

    def test_invalid_requests(self):
        for answer in (
            self.post(("language", b"fr", None)),
            self.post(("file", b"", "empty.wav")),
            self.post(("file", b"a", "a.wav"), ("language", b"zz", None)),
            self.post(("file", b"a", "a.wav"), ("mode", b"turbo", None)),
            self.request("POST", "/transcribe", b"{}", "application/json"),
            self.request("POST", "/transcribe", b"raw"),
        ):
            self.assertRefused(answer, 400, "invalid_request")
        self.assertEqual(self.engine.calls, [])

    def test_too_large(self):
        clip = bytes(server.MAX_AUDIO_BYTES + 1)
        answer = self.post(("file", clip, "a.wav"))
        self.assertRefused(answer, 413, "audio_too_large")
        self.assertEqual(answer[1]["maxBytes"], server.MAX_AUDIO_BYTES)
        clip = bytes(server.MAX_REQUEST_BYTES + 1)
        self.assertRefused(self.post(("file", clip, "a.wav")), 413, "audio_too_large")
        self.assertEqual(self.engine.calls, [])

    def test_a_clip_that_is_too_long_is_refused_413_with_its_limit(self):
        def too_long(_client_gone):
            raise server.AudioTooLong("test")

        self.engine.act = too_long
        answer = self.post(("file", b"a", "a.wav"))
        self.assertRefused(answer, 413, "audio_too_long")
        self.assertEqual(answer[1]["maxSeconds"], server.MAX_AUDIO_SECONDS)
        self.engine.act = lambda _client_gone: None
        self.assertEqual(self.post(("file", b"a", "a.wav"))[0], 200)  # engine freed

    def test_a_failure_is_named_and_frees_the_engine(self):
        def fail_with(err):
            def act(_client_gone):
                raise err

            return act

        self.engine.act = fail_with(server.UnsupportedAudio("not audio"))
        self.assertRefused(
            self.post(("file", b"a", "a.txt")), 415, "unsupported_audio_type"
        )
        self.engine.act = fail_with(RuntimeError("expected by this test"))
        self.assertRefused(self.post(("file", b"a", "a.wav")), 500, "engine_failed")
        self.engine.act = lambda _client_gone: None
        self.assertEqual(self.post(("file", b"a", "a.wav"))[0], 200)

    def test_a_second_clip_is_refused_while_one_runs(self):
        started, finish = threading.Event(), threading.Event()

        def act(_client_gone):
            started.set()
            finish.wait(20)

        self.engine.act = act
        first = []
        thread = threading.Thread(
            target=lambda: first.append(self.post(("file", b"a", "a.wav")))
        )
        thread.start()
        try:
            self.assertTrue(started.wait(20))
            self.assertRefused(self.post(("file", b"b", "b.wav")), 503, "busy")
            self.assertEqual(self.request("GET", "/health")[0], 200)
        finally:
            finish.set()
            thread.join(20)
        self.assertEqual(first[0][0], 200)
        self.assertEqual(self.post(("file", b"c", "c.wav"))[0], 200)

    def test_a_caller_that_hangs_up_frees_the_engine(self):
        started, noticed = threading.Event(), threading.Event()

        def act(client_gone):
            started.set()
            for _ in range(200):
                if client_gone():
                    noticed.set()
                    raise server.ClientGone()
                threading.Event().wait(0.05)

        self.engine.act = act
        body = form([("file", b"a", "a.wav")])
        conn = socket.create_connection(self.server.server_address, timeout=20)
        conn.sendall(
            b"POST /transcribe HTTP/1.1\r\nHost: engine\r\n"
            b"Content-Type: multipart/form-data; boundary=XbX\r\n"
            b"Content-Length: " + str(len(body)).encode() + b"\r\n\r\n" + body
        )
        self.assertTrue(started.wait(20))
        self.assertFalse(noticed.wait(0.3), "a caller still waiting was called gone")
        conn.close()
        self.assertTrue(noticed.wait(20))


if __name__ == "__main__":
    unittest.main()
