"""Relay tunnel client for the computer running Gyoza.

The computer connects out to a relay, proves it owns this computer's key without
releasing the key, and copies encrypted browser bytes to its own local HTTPS server.
The relay can see routing metadata and byte counts, but TLS ends on this computer.
"""

import asyncio
import base64
import hashlib
import json
import random
import secrets
import ssl
import struct
import threading

# Wire frames: 9-byte big-endian header (type, stream, length), max 64 KiB payload.


def b64u(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


def spki_pin(cert_der: bytes) -> str:
    from cryptography import x509
    from cryptography.hazmat.primitives import serialization

    cert = x509.load_der_x509_certificate(cert_der)
    spki = cert.public_key().public_bytes(serialization.Encoding.DER, serialization.PublicFormat.SubjectPublicKeyInfo)
    return "sha256/" + b64u(hashlib.sha256(spki).digest())


def tunnel_canonical(relay_id: str, challenge: str, instance_id: str, label: str) -> bytes:
    return "\n".join(["gyoza-tunnel-v0", relay_id, challenge, instance_id, label]).encode()


class _Frames:
    HELLO, AUTH, READY, ERROR = 0x01, 0x02, 0x03, 0x0F
    OPEN, OPEN_ACK, DATA, CLOSE, WINDOW = 0x10, 0x11, 0x12, 0x13, 0x14
    PING, PONG, GOAWAY = 0x20, 0x21, 0x22
    MAX_PAYLOAD = 65536
    INITIAL_WINDOW = 262144
    HEADER = struct.Struct(">BII")

    @classmethod
    def encode(cls, ftype: int, stream: int, payload: bytes = b"") -> bytes:
        if len(payload) > cls.MAX_PAYLOAD:
            raise FrameError("payload too large")
        return cls.HEADER.pack(ftype, stream, len(payload)) + payload

    @classmethod
    def encode_json(cls, ftype: int, obj) -> bytes:
        return cls.encode(ftype, 0, json.dumps(obj, separators=(",", ":")).encode())

    @classmethod
    async def read_frame(cls, reader: asyncio.StreamReader):
        head = await reader.readexactly(cls.HEADER.size)
        ftype, stream, length = cls.HEADER.unpack(head)
        if length > cls.MAX_PAYLOAD:
            raise FrameError("payload too large")
        payload = await reader.readexactly(length) if length else b""
        return ftype, stream, payload

    @staticmethod
    def window(n: int) -> bytes:
        return struct.pack(">I", n)

    @staticmethod
    def unwindow(b: bytes) -> int:
        return struct.unpack(">I", b)[0]


F = _Frames


class FrameError(Exception):
    pass


from typing import Callable, Optional, Tuple


CHUNK = 16384


class PinMismatch(Exception):
    pass


class Revoked(Exception):
    pass


class Stream:
    def __init__(self, sid: int):
        self.sid = sid
        self.inbox: asyncio.Queue = asyncio.Queue()
        self.credit = F.INITIAL_WINDOW
        self.credit_event = asyncio.Event()
        self.credit_event.set()
        self.recv_budget = F.INITIAL_WINDOW
        self.closed = False
        self.acked = asyncio.Event()
        self.up = 0
        self.down = 0


class Mux:
    """Stream multiplexing over one tunnel connection. Used by both ends."""

    def __init__(self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter):
        self.reader = reader
        self.writer = writer
        self.streams: dict = {}
        self.dead = False

    def send(self, ftype: int, sid: int, payload: bytes = b"") -> None:
        if self.dead or self.writer.is_closing():
            return
        self.writer.write(F.encode(ftype, sid, payload))

    def deliver(self, ftype: int, sid: int, payload: bytes) -> bool:
        """Handle per-stream frames; returns False if the frame is not a stream frame."""
        s = self.streams.get(sid)
        if ftype == F.DATA:
            if s and not s.closed:
                s.recv_budget -= len(payload)
                if s.recv_budget < 0:
                    self.close_stream(s, notify=True)
                    return True
                s.inbox.put_nowait(payload)
            return True
        if ftype == F.WINDOW:
            if s and len(payload) == 4:
                s.credit += F.unwindow(payload)
                s.credit_event.set()
            return True
        if ftype == F.CLOSE:
            if s:
                self.close_stream(s, notify=False)
            return True
        if ftype == F.OPEN_ACK:
            if s:
                s.acked.set()
            return True
        return False

    def close_stream(self, s: Stream, notify: bool) -> None:
        if not s.closed:
            s.closed = True
            if notify:
                self.send(F.CLOSE, s.sid)
            s.inbox.put_nowait(None)
            s.credit_event.set()
        self.streams.pop(s.sid, None)

    def kill(self) -> None:
        self.dead = True
        for s in list(self.streams.values()):
            self.close_stream(s, notify=False)
        try:
            self.writer.close()
        except Exception:
            pass

    async def splice(self, s: Stream, lr: asyncio.StreamReader, lw: asyncio.StreamWriter, first: bytes = b"",
                     tap: Optional[Callable[[str, bytes], None]] = None, throttle=None) -> None:
        """Copy local<->tunnel for one stream. `tap`/`throttle` are relay-side hooks (metadata/limits)."""
        async def to_tunnel():
            pending = first
            try:
                while not s.closed and not self.dead:
                    data = pending or await lr.read(CHUNK)
                    pending = b""
                    if not data:
                        break
                    view = memoryview(data)
                    while view and not s.closed:
                        while s.credit <= 0 and not s.closed:
                            s.credit_event.clear()
                            await s.credit_event.wait()
                        if s.closed:
                            break
                        n = min(len(view), s.credit, CHUNK)
                        part = bytes(view[:n])
                        view = view[n:]
                        if throttle:
                            await throttle(n)
                        if tap:
                            tap("up", part)
                        s.credit -= n
                        s.up += n
                        self.send(F.DATA, s.sid, part)
                        await self.writer.drain()
            except (ConnectionError, asyncio.IncompleteReadError, ssl.SSLError, OSError):
                pass

        async def from_tunnel():
            try:
                while True:
                    data = await s.inbox.get()
                    if data is None:
                        break
                    if throttle:
                        await throttle(len(data))
                    if tap:
                        tap("down", data)
                    lw.write(data)
                    await lw.drain()
                    s.down += len(data)
                    s.recv_budget += len(data)
                    self.send(F.WINDOW, s.sid, F.window(len(data)))
            except (ConnectionError, OSError):
                pass

        t1 = asyncio.ensure_future(to_tunnel())
        t2 = asyncio.ensure_future(from_tunnel())
        await asyncio.wait({t1, t2}, return_when=asyncio.FIRST_COMPLETED)
        self.close_stream(s, notify=True)
        for t in (t1, t2):
            t.cancel()
        try:
            lw.close()
        except Exception:
            pass


def _client_context(pin: str, ca_file: Optional[str]) -> ssl.SSLContext:
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    ctx.minimum_version = ssl.TLSVersion.TLSv1_3
    ctx.set_alpn_protocols(["gyoza-tunnel/0"])
    if pin:
        ctx.check_hostname = False
        ctx.verify_mode = ssl.CERT_NONE  # the pin below is the trust decision
    elif ca_file:
        ctx.load_verify_locations(ca_file)
    else:
        ctx.load_default_certs()
    return ctx


class TunnelClient:
    def __init__(self, tunnel: str, pin: str, instance_id: str, label: str, sign: Callable[[bytes], bytes],
                 local: Tuple[str, int], on_state: Optional[Callable[[str], None]] = None,
                 ca_file: Optional[str] = None, max_backoff: float = 30.0):
        host, _, port = tunnel.rpartition(":")
        if not host or not port.isdigit():
            raise ValueError("tunnel must be host:port")
        self.host, self.port = host, int(port)
        self.pin = pin
        self.instance_id = instance_id
        self.label = label
        self.sign = sign
        self.local = local
        self.on_state = on_state or (lambda s: None)
        self.ca_file = ca_file
        self.max_backoff = max_backoff
        self.state = "stopped"
        self._stop = asyncio.Event()
        self._mux: Optional[Mux] = None
        self.last_error = ""

    def _set(self, state: str) -> None:
        if state != self.state:
            self.state = state
            self.on_state(state)

    def stop(self) -> None:
        self._stop.set()
        if self._mux:
            self._mux.kill()

    async def run(self) -> None:
        delay = 1.0
        self._stop.clear()
        while not self._stop.is_set():
            self._set("connecting")
            try:
                await self._session()
                delay = 1.0
            except Revoked:
                self._set("revoked")
                return
            except Exception as e:
                # network, TLS, pin, auth: back off and retry
                self.last_error = f"{type(e).__name__}: {e}"
                if self._stop.is_set():
                    break
                self._set("connecting")
                try:
                    await asyncio.wait_for(self._stop.wait(), delay * (0.5 + random.random() / 2))
                except asyncio.TimeoutError:
                    pass
                delay = min(delay * 2, self.max_backoff)
        self._set("stopped")

    async def _session(self) -> None:
        ctx = _client_context(self.pin, self.ca_file)
        reader, writer = await asyncio.wait_for(
            asyncio.open_connection(self.host, self.port, ssl=ctx, server_hostname=self.host), 10)
        if self.pin:
            der = writer.get_extra_info("ssl_object").getpeercert(binary_form=True)
            if not der or not secrets.compare_digest(spki_pin(der), self.pin):
                writer.close()
                raise PinMismatch("relay certificate does not match pin")
        mux = Mux(reader, writer)
        try:
            ftype, _, payload = await asyncio.wait_for(F.read_frame(reader), 10)
            if ftype != F.HELLO:
                raise ConnectionError("expected HELLO")
            hello = json.loads(payload)
            sig = self.sign(tunnel_canonical(hello["relay_id"], hello["challenge"], self.instance_id, self.label))
            writer.write(F.encode_json(F.AUTH, {"instance_id": self.instance_id, "label": self.label,
                                                "signature": b64u(sig)}))
            await writer.drain()
            ftype, _, payload = await asyncio.wait_for(F.read_frame(reader), 10)
            if ftype == F.ERROR:
                err = json.loads(payload).get("error")
                if err == "instance_revoked":
                    raise Revoked()
                raise ConnectionError(f"relay refused: {err}")
            if ftype != F.READY:
                raise ConnectionError("expected READY")
            self._mux = mux
            self._set("online")
            stop_wait = asyncio.ensure_future(self._stop.wait())
            try:
                while True:
                    read = asyncio.ensure_future(F.read_frame(reader))
                    done, _ = await asyncio.wait({read, stop_wait}, return_when=asyncio.FIRST_COMPLETED)
                    if stop_wait in done:
                        read.cancel()
                        await asyncio.gather(read, return_exceptions=True)
                        return
                    ftype, sid, payload = read.result()
                    if ftype == F.PING:
                        mux.send(F.PONG, 0, payload)
                    elif ftype == F.OPEN:
                        s = Stream(sid)
                        mux.streams[sid] = s
                        asyncio.ensure_future(self._serve_stream(mux, s))
                    elif ftype == F.GOAWAY:
                        reason = json.loads(payload).get("reason")
                        if reason == "instance_revoked":
                            raise Revoked()
                        return
                    elif ftype == F.ERROR:
                        return
                    else:
                        mux.deliver(ftype, sid, payload)
            finally:
                stop_wait.cancel()
        finally:
            self._mux = None
            mux.kill()

    async def _serve_stream(self, mux: Mux, s: Stream) -> None:
        try:
            lr, lw = await asyncio.wait_for(asyncio.open_connection(*self.local), 1.0)
        except Exception:
            mux.close_stream(s, notify=True)
            return
        mux.send(F.OPEN_ACK, s.sid)
        await mux.splice(s, lr, lw)


def run(tunnel: str, pin: str, instance_id: str, sign: Callable[[bytes], bytes], local: Tuple[str, int],
        stop: threading.Event, label: str, on_state: Optional[Callable[[str], None]] = None,
        ca_file: Optional[str] = None) -> str:
    """Blocking wrapper for engines without an asyncio loop. Returns the final state."""
    async def main():
        client = TunnelClient(tunnel, pin, instance_id, label, sign, local, on_state, ca_file)
        task = asyncio.ensure_future(client.run())
        while not task.done():
            if stop.is_set():
                client.stop()
            await asyncio.sleep(0.2)
        return client.state
    return asyncio.run(main())
