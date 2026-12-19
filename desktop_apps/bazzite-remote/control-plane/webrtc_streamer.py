"""PipeWire (GStreamer appsink) -> aiortc WebRTC streaming engine."""

from __future__ import annotations

import asyncio
import fractions
import json
import logging
import threading
import time
from pathlib import Path
from typing import Any, Callable, Literal

import av
import gi
from aiortc import (
    RTCConfiguration,
    RTCIceServer,
    RTCPeerConnection,
    RTCRtpSender,
    RTCSessionDescription,
    VideoStreamTrack,
)
from aiortc.codecs import h264 as aiortc_h264
from aiortc.sdp import candidate_from_sdp

gi.require_version("GLib", "2.0")
gi.require_version("Gst", "1.0")
from gi.repository import Gst  # noqa: E402

logger = logging.getLogger("bazzite_remote.webrtc")

Gst.init(None)

EncoderKind = Literal["nvenc", "vaapi", "x264", "unknown"]


def detect_gst_encoder() -> tuple[EncoderKind, str | None]:
    """Return (encoder_kind, gst_element_name) for the best available H.264 encoder."""
    has_nvidia = Path("/dev/nvidia0").exists()
    if has_nvidia and Gst.ElementFactory.find("nvh264enc") is not None:
        return "nvenc", "nvh264enc"
    if any(Path("/dev/dri").glob("renderD*")) and Gst.ElementFactory.find("vah264enc") is not None:
        return "vaapi", "vah264enc"
    if Gst.ElementFactory.find("x264enc") is not None:
        return "x264", "x264enc"
    if Gst.ElementFactory.find("nvh264enc") is not None:
        return "nvenc", "nvh264enc"
    if Gst.ElementFactory.find("vah264enc") is not None:
        return "vaapi", "vah264enc"
    return "unknown", None


def _copy_i420_to_frame(raw: bytes, width: int, height: int) -> av.VideoFrame:
    """Copy a tightly packed GStreamer I420 buffer into an av.VideoFrame with stride safety."""
    frame = av.VideoFrame(width, height, "yuv420p")
    y_size = width * height
    uv_w = width // 2
    uv_h = height // 2
    uv_size = uv_w * uv_h

    mv = memoryview(raw)
    planes = (
        (frame.planes[0], mv[0:y_size], width, height),
        (frame.planes[1], mv[y_size : y_size + uv_size], uv_w, uv_h),
        (frame.planes[2], mv[y_size + uv_size : y_size + 2 * uv_size], uv_w, uv_h),
    )

    for plane, src, row_bytes, rows in planes:
        if plane.line_size == row_bytes:
            plane.update(src)
        else:
            dst = memoryview(plane)
            stride = plane.line_size
            for r in range(rows):
                dst[r * stride : r * stride + row_bytes] = src[r * row_bytes : (r + 1) * row_bytes]
    return frame


class _PipeWireVideoTrack(VideoStreamTrack):
    """aiortc VideoStreamTrack backed by GStreamer pipewiresrc -> I420 appsink."""

    kind = "video"

    def __init__(
        self,
        pipewire_fd: int,
        node_id: int,
        fps: int,
        loop: asyncio.AbstractEventLoop,
        on_error: Callable[[str], None],
        on_resize: Callable[[int, int], None] | None = None,
    ) -> None:
        super().__init__()
        self._fd = pipewire_fd
        self._node_id = node_id
        self._fps = max(1, int(fps))
        self._loop = loop
        self._on_error = on_error
        self._on_resize = on_resize
        self._last_size: tuple[int, int] | None = None

        self._pipeline: Gst.Pipeline | None = None
        self._ratecaps: Gst.Element | None = None
        self._appsink: Gst.Element | None = None
        self._reader_thread: threading.Thread | None = None
        self._stop_event = threading.Event()

        self._frame_lock = threading.Lock()
        self._latest_frame: av.VideoFrame | None = None
        self._frame_ready = asyncio.Event()
        self._start_time: float | None = None
        self._time_base = fractions.Fraction(1, 90000)

    def start(self) -> None:
        pipeline_desc = (
            f"pipewiresrc fd={self._fd} path={self._node_id} do-timestamp=true keepalive-time=1000 "
            f"! queue max-size-buffers=2 leaky=downstream "
            f"! videoconvert ! videorate "
            f"! capsfilter name=ratecaps caps=video/x-raw,format=I420,framerate={self._fps}/1 "
            f"! appsink name=sink max-buffers=2 drop=true sync=false emit-signals=false"
        )
        logger.info("Starting PipeWire appsink pipeline (node_id=%s, fps=%s)", self._node_id, self._fps)

        pipeline = Gst.parse_launch(pipeline_desc)
        if not isinstance(pipeline, Gst.Pipeline):
            raise RuntimeError("Failed to create GStreamer PipeWire capture pipeline.")

        self._pipeline = pipeline
        self._ratecaps = pipeline.get_by_name("ratecaps")
        self._appsink = pipeline.get_by_name("sink")
        if self._appsink is None:
            pipeline.set_state(Gst.State.NULL)
            raise RuntimeError("Pipeline is missing appsink element.")

        ret = pipeline.set_state(Gst.State.PLAYING)
        if ret == Gst.StateChangeReturn.FAILURE:
            pipeline.set_state(Gst.State.NULL)
            raise RuntimeError("Failed to start PipeWire capture pipeline (PLAYING failed).")

        self._stop_event.clear()
        self._reader_thread = threading.Thread(
            target=self._pull_loop,
            name="bazzite-remote-pw-reader",
            daemon=True,
        )
        self._reader_thread.start()

    def _pull_loop(self) -> None:
        appsink = self._appsink
        pipeline = self._pipeline
        bus = pipeline.get_bus() if pipeline is not None else None
        timeout_ns = 200 * Gst.MSECOND

        while not self._stop_event.is_set() and appsink is not None:
            if bus is not None:
                msg = bus.pop_filtered(Gst.MessageType.ERROR | Gst.MessageType.EOS)
                if msg is not None:
                    if msg.type == Gst.MessageType.ERROR:
                        err, debug = msg.parse_error()
                        logger.error("GStreamer capture error: %s (%s)", err.message, debug)
                        self._on_error(f"Screen capture error: {err.message}")
                    else:
                        logger.info("GStreamer capture reached EOS")
                        self._on_error("Screen capture stream ended.")
                    break

            sample = appsink.emit("try-pull-sample", timeout_ns)
            if sample is None:
                continue

            caps = sample.get_caps()
            buf = sample.get_buffer()
            if caps is None or buf is None:
                continue

            struct = caps.get_structure(0)
            ok_w, width = struct.get_int("width")
            ok_h, height = struct.get_int("height")
            if not ok_w or not ok_h or width <= 0 or height <= 0:
                continue

            if self._on_resize is not None and self._last_size != (width, height):
                self._last_size = (width, height)
                try:
                    self._on_resize(width, height)
                except Exception:
                    pass

            mapped, map_info = buf.map(Gst.MapFlags.READ)
            if not mapped:
                continue
            try:
                expected = (width * height * 3) // 2
                if len(map_info.data) < expected:
                    continue
                frame = _copy_i420_to_frame(bytes(map_info.data), width, height)
            except Exception as exc:
                logger.debug("Frame copy failed: %s", exc)
                continue
            finally:
                buf.unmap(map_info)

            with self._frame_lock:
                self._latest_frame = frame
            self._loop.call_soon_threadsafe(self._frame_ready.set)

    async def recv(self) -> av.VideoFrame:
        while True:
            if self._stop_event.is_set():
                raise asyncio.CancelledError("PipeWire video track stopped.")
            with self._frame_lock:
                frame = self._latest_frame
                if frame is not None:
                    self._latest_frame = None
                    self._frame_ready.clear()
                    now = time.monotonic()
                    if self._start_time is None:
                        self._start_time = now
                    frame.pts = int((now - self._start_time) * 90000)
                    frame.time_base = self._time_base
                    return frame
            try:
                await asyncio.wait_for(self._frame_ready.wait(), timeout=0.5)
            except asyncio.TimeoutError:
                continue

    def update_fps(self, fps: int) -> None:
        self._fps = max(1, int(fps))
        caps_el = self._ratecaps
        if caps_el is not None and not self._stop_event.is_set():
            try:
                caps = Gst.Caps.from_string(f"video/x-raw,format=I420,framerate={self._fps}/1")
                caps_el.set_property("caps", caps)
                logger.info("Updated PipeWire capture framerate to %s fps", self._fps)
            except Exception as exc:
                logger.debug("Could not update capture fps caps: %s", exc)

    def stop(self) -> None:
        self._stop_event.set()
        self._loop.call_soon_threadsafe(self._frame_ready.set)
        super().stop()
        pipeline = self._pipeline
        self._pipeline = None
        self._ratecaps = None
        self._appsink = None
        if pipeline is not None:
            try:
                pipeline.set_state(Gst.State.NULL)
            except Exception as exc:
                logger.debug("Error stopping GStreamer capture pipeline: %s", exc)


class WebRTCPeerSession:
    """One active browser WebRTC peer using aiortc fed by a KDE ScreenCast PipeWire track."""

    def __init__(
        self,
        pipewire_fd: int,
        node_id: int,
        fps: int,
        bitrate_kbps: int,
        on_signal: Callable[[dict[str, Any]], None],
        on_input: Callable[[dict[str, Any]], None],
        on_resize: Callable[[int, int], None] | None = None,
    ) -> None:
        self._fd = pipewire_fd
        self._node_id = node_id
        self._fps = fps
        self._bitrate_kbps = bitrate_kbps
        self._on_signal = on_signal
        self._on_input = on_input
        self._on_resize = on_resize
        self._encoder_kind, _ = detect_gst_encoder()

        self._pc: RTCPeerConnection | None = None
        self._track: _PipeWireVideoTrack | None = None
        self._closed = False

    @property
    def encoder_kind(self) -> EncoderKind:
        return self._encoder_kind

    def _apply_h264_bitrate(self, bitrate_kbps: int) -> None:
        try:
            target_bps = int(bitrate_kbps) * 1000
            aiortc_h264.DEFAULT_BITRATE = target_bps
            aiortc_h264.MAX_BITRATE = max(target_bps, target_bps * 2)
        except Exception as exc:
            logger.debug("Could not update aiortc H.264 bitrate target: %s", exc)

    async def start(self) -> None:
        loop = asyncio.get_running_loop()
        self._apply_h264_bitrate(self._bitrate_kbps)

        track = _PipeWireVideoTrack(
            pipewire_fd=self._fd,
            node_id=self._node_id,
            fps=self._fps,
            loop=loop,
            on_error=lambda msg: self._on_signal({"type": "error", "message": msg}),
            on_resize=self._on_resize,
        )
        track.start()
        self._track = track

        pc = RTCPeerConnection(
            configuration=RTCConfiguration(
                iceServers=[RTCIceServer(urls=["stun:stun.l.google.com:19302"])]
            )
        )
        self._pc = pc

        # Create input data channel before offer so SCTP is included cleanly.
        dc = pc.createDataChannel("input")

        @dc.on("message")
        def _on_dc_message(raw: Any) -> None:
            if not isinstance(raw, str):
                return
            try:
                msg = json.loads(raw)
                if isinstance(msg, dict):
                    self._on_input(msg)
            except Exception:
                pass

        transceiver = pc.addTransceiver(track, direction="sendonly")

        # Prefer H.264 for hardware decode on iOS Safari and desktop browsers.
        try:
            caps = RTCRtpSender.getCapabilities("video")
            if caps is not None:
                h264_codecs = [c for c in caps.codecs if c.mimeType.lower() == "video/h264"]
                other_codecs = [c for c in caps.codecs if c.mimeType.lower() != "video/h264"]
                if h264_codecs:
                    transceiver.setCodecPreferences(h264_codecs + other_codecs)
        except Exception as exc:
            logger.debug("Could not set H.264 codec preference: %s", exc)

        @pc.on("connectionstatechange")
        async def _on_conn_state() -> None:
            logger.info("aiortc connectionState=%s", pc.connectionState)
            if pc.connectionState == "failed":
                self._on_signal({"type": "error", "message": "WebRTC peer connection failed."})

        offer = await pc.createOffer()
        await pc.setLocalDescription(offer)

        # Gather ICE candidates briefly so the SDP offer already embeds Tailscale/host candidates.
        deadline = time.monotonic() + 1.5
        while pc.iceGatheringState != "complete" and time.monotonic() < deadline:
            await asyncio.sleep(0.05)

        if pc.localDescription is None:
            raise RuntimeError("Failed to create local WebRTC SDP offer.")

        self._on_signal(
            {
                "type": "offer",
                "sdp": pc.localDescription.sdp,
                "encoder": self._encoder_kind,
            }
        )

    async def set_remote_answer(self, sdp_text: str) -> None:
        pc = self._pc
        if pc is None or self._closed:
            return
        await pc.setRemoteDescription(RTCSessionDescription(sdp=sdp_text, type="answer"))

    async def add_ice_candidate(self, candidate: str, sdp_mline_index: int) -> None:
        pc = self._pc
        if pc is None or self._closed or not candidate:
            return
        raw = candidate.strip()
        if raw.startswith("candidate:"):
            raw = raw[len("candidate:") :]
        try:
            cand = candidate_from_sdp(raw)
            cand.sdpMLineIndex = int(sdp_mline_index)
            await pc.addIceCandidate(cand)
        except Exception as exc:
            logger.debug("Ignoring invalid ICE candidate: %s", exc)

    def update_profile(self, fps: int, bitrate_kbps: int) -> None:
        self._fps = fps
        self._bitrate_kbps = bitrate_kbps
        self._apply_h264_bitrate(bitrate_kbps)
        if self._track is not None:
            self._track.update_fps(fps)
        logger.info("Updated stream profile to %s fps / %s kbps", fps, bitrate_kbps)

    async def stop(self) -> None:
        if self._closed:
            return
        self._closed = True
        track = self._track
        pc = self._pc
        self._track = None
        self._pc = None
        if track is not None:
            track.stop()
        if pc is not None:
            try:
                await pc.close()
            except Exception as exc:
                logger.debug("Error closing RTCPeerConnection: %s", exc)
