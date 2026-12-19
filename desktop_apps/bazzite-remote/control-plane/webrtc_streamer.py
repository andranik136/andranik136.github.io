"""Shared PipeWire video + PulseAudio audio capture -> aiortc MediaRelay multi-peer hub."""

from __future__ import annotations

import asyncio
import fractions
import json
import logging
import threading
import time
from dataclasses import dataclass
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
from aiortc.codecs import opus as aiortc_opus
from aiortc.contrib.media import MediaRelay
from aiortc.mediastreams import AudioStreamTrack, MediaStreamError
from aiortc.sdp import candidate_from_sdp

gi.require_version("GLib", "2.0")
gi.require_version("Gst", "1.0")
from gi.repository import Gst  # noqa: E402

logger = logging.getLogger("bazzite_remote.webrtc")

Gst.init(None)

# Upgrade aiortc's default Opus bitrate from 96 kbps to 128 kbps for cleaner desktop audio.
OPUS_BITRATE_BPS = 128000
if not getattr(aiortc_opus.OpusEncoder, "_bazzite_patched", False):
    _orig_opus_reset = aiortc_opus.OpusEncoder.reset

    def _patched_opus_reset(self: Any) -> None:
        _orig_opus_reset(self)
        try:
            self.codec.bit_rate = OPUS_BITRATE_BPS
        except Exception:
            pass

    aiortc_opus.OpusEncoder.reset = _patched_opus_reset  # type: ignore[method-assign]
    aiortc_opus.OpusEncoder._bazzite_patched = True  # type: ignore[attr-defined]

EncoderKind = Literal["nvenc", "vaapi", "x264", "unknown"]
PeerMode = Literal["control", "watch"]

AUDIO_SAMPLE_RATE = 48000
AUDIO_CHANNELS = 2
AUDIO_SAMPLES_PER_FRAME = 960  # 20 ms at 48 kHz
AUDIO_BYTES_PER_FRAME = AUDIO_SAMPLES_PER_FRAME * AUDIO_CHANNELS * 2  # s16le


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
    """aiortc VideoStreamTrack backed by GStreamer pipewiresrc (HW H.264 packet or raw I420)."""

    kind = "video"

    def __init__(
        self,
        pipewire_fd: int,
        node_id: int,
        fps: int,
        bitrate_kbps: int,
        encoder_kind: EncoderKind,
        loop: asyncio.AbstractEventLoop,
        on_error: Callable[[str], None],
        on_resize: Callable[[int, int], None] | None = None,
    ) -> None:
        super().__init__()
        self._fd = pipewire_fd
        self._node_id = node_id
        self._fps = max(1, int(fps))
        self._bitrate_kbps = max(500, int(bitrate_kbps))
        self._requested_encoder: EncoderKind = encoder_kind
        self._effective_encoder: EncoderKind = "x264"
        self._encoded_mode = False
        self._loop = loop
        self._on_error = on_error
        self._on_resize = on_resize
        self._last_size: tuple[int, int] | None = None

        self._pipeline: Gst.Pipeline | None = None
        self._ratecaps: Gst.Element | None = None
        self._encoder_el: Gst.Element | None = None
        self._appsink: Gst.Element | None = None
        self._reader_thread: threading.Thread | None = None
        self._stop_event = threading.Event()

        self._frame_lock = threading.Lock()
        self._latest_frame: av.VideoFrame | None = None
        self._packet_queue: asyncio.Queue[av.Packet] = asyncio.Queue(maxsize=12)
        self._frame_ready = asyncio.Event()
        self._start_time: float | None = None
        self._last_keyframe_req: float = 0.0
        self._time_base = fractions.Fraction(1, 90000)

    @property
    def is_encoded(self) -> bool:
        return self._encoded_mode

    @property
    def effective_encoder(self) -> EncoderKind:
        return self._effective_encoder

    def _build_hw_pipeline_desc(self, kind: EncoderKind) -> str | None:
        if Gst.ElementFactory.find("h264parse") is None:
            return None
        gop = max(15, self._fps * 2)
        if kind == "nvenc" and Gst.ElementFactory.find("nvh264enc") is not None:
            return (
                f"pipewiresrc fd={self._fd} path={self._node_id} do-timestamp=true keepalive-time=1000 "
                f"! queue max-size-buffers=2 leaky=downstream "
                f"! videoconvert ! videorate "
                f"! capsfilter name=ratecaps caps=video/x-raw,format=NV12,framerate={self._fps}/1 "
                f"! nvh264enc name=enc zerolatency=true preset=p3 tune=ultra-low-latency "
                f"rc-mode=cbr bitrate={self._bitrate_kbps} gop-size={gop} "
                f"repeat-sequence-header=true aud=false "
                f"! h264parse config-interval=-1 "
                f"! video/x-h264,stream-format=byte-stream,alignment=au,profile=constrained-baseline "
                f"! appsink name=sink max-buffers=2 drop=true sync=false emit-signals=false"
            )
        if kind == "vaapi" and Gst.ElementFactory.find("vah264enc") is not None:
            return (
                f"pipewiresrc fd={self._fd} path={self._node_id} do-timestamp=true keepalive-time=1000 "
                f"! queue max-size-buffers=2 leaky=downstream "
                f"! videoconvert ! videorate "
                f"! capsfilter name=ratecaps caps=video/x-raw,format=NV12,framerate={self._fps}/1 "
                f"! vah264enc name=enc bitrate={self._bitrate_kbps} key-int-max={gop} "
                f"rate-control=cbr target-usage=6 "
                f"! h264parse config-interval=-1 "
                f"! video/x-h264,stream-format=byte-stream,alignment=au,profile=constrained-baseline "
                f"! appsink name=sink max-buffers=2 drop=true sync=false emit-signals=false"
            )
        return None

    def _build_raw_pipeline_desc(self) -> str:
        return (
            f"pipewiresrc fd={self._fd} path={self._node_id} do-timestamp=true keepalive-time=1000 "
            f"! queue max-size-buffers=2 leaky=downstream "
            f"! videoconvert ! videorate "
            f"! capsfilter name=ratecaps caps=video/x-raw,format=I420,framerate={self._fps}/1 "
            f"! appsink name=sink max-buffers=2 drop=true sync=false emit-signals=false"
        )

    def _try_launch(self, desc: str) -> Gst.Pipeline:
        pipeline = Gst.parse_launch(desc)
        if not isinstance(pipeline, Gst.Pipeline):
            raise RuntimeError("Failed to create GStreamer PipeWire capture pipeline.")
        appsink = pipeline.get_by_name("sink")
        if appsink is None:
            pipeline.set_state(Gst.State.NULL)
            raise RuntimeError("Pipeline is missing appsink element.")
        ret = pipeline.set_state(Gst.State.PLAYING)
        if ret == Gst.StateChangeReturn.FAILURE:
            pipeline.set_state(Gst.State.NULL)
            raise RuntimeError("Failed to start PipeWire capture pipeline (PLAYING failed).")
        return pipeline

    def start(self) -> None:
        pipeline: Gst.Pipeline | None = None
        hw_desc = self._build_hw_pipeline_desc(self._requested_encoder)
        if hw_desc is not None:
            try:
                logger.info(
                    "Starting hardware %s H.264 PipeWire pipeline (node_id=%s, fps=%s, bitrate=%s kbps)",
                    self._requested_encoder.upper(),
                    self._node_id,
                    self._fps,
                    self._bitrate_kbps,
                )
                pipeline = self._try_launch(hw_desc)
                self._encoded_mode = True
                self._effective_encoder = self._requested_encoder
            except Exception as exc:
                logger.warning(
                    "Hardware %s pipeline failed (%s); falling back to raw I420 software encode.",
                    self._requested_encoder,
                    exc,
                )
                pipeline = None

        if pipeline is None:
            logger.info("Starting raw I420 PipeWire appsink pipeline (node_id=%s, fps=%s)", self._node_id, self._fps)
            pipeline = self._try_launch(self._build_raw_pipeline_desc())
            self._encoded_mode = False
            self._effective_encoder = "x264"

        self._pipeline = pipeline
        self._ratecaps = pipeline.get_by_name("ratecaps")
        self._encoder_el = pipeline.get_by_name("enc")
        self._appsink = pipeline.get_by_name("sink")

        self._stop_event.clear()
        self._reader_thread = threading.Thread(
            target=self._pull_loop,
            name="bazzite-remote-pw-reader",
            daemon=True,
        )
        self._reader_thread.start()

    def _enqueue_packet(self, packet: av.Packet) -> None:
        if self._packet_queue.full():
            # Drain stale P-frames on overflow and request an immediate IDR keyframe to recover cleanly.
            while not self._packet_queue.empty():
                try:
                    self._packet_queue.get_nowait()
                except asyncio.QueueEmpty:
                    break
            self.request_keyframe()
        try:
            self._packet_queue.put_nowait(packet)
        except asyncio.QueueFull:
            pass
        self._frame_ready.set()

    def _pull_loop(self) -> None:
        appsink = self._appsink
        pipeline = self._pipeline
        bus = pipeline.get_bus() if pipeline is not None else None
        timeout_ns = 200 * Gst.MSECOND
        encoded_mode = self._encoded_mode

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
            if ok_w and ok_h and width > 0 and height > 0:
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
                if encoded_mode:
                    payload = bytes(map_info.data)
                    if not payload:
                        continue
                    packet = av.Packet(payload)
                    now = time.monotonic()
                    if self._start_time is None:
                        self._start_time = now
                    packet.pts = int((now - self._start_time) * 90000)
                    packet.time_base = self._time_base
                    try:
                        self._loop.call_soon_threadsafe(self._enqueue_packet, packet)
                    except RuntimeError:
                        return
                    continue

                if not ok_w or not ok_h or width <= 0 or height <= 0:
                    continue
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
            try:
                self._loop.call_soon_threadsafe(self._frame_ready.set)
            except RuntimeError:
                return

    async def recv(self) -> av.VideoFrame | av.Packet:
        while True:
            if self._stop_event.is_set() or self.readyState != "live":
                raise MediaStreamError("PipeWire video track stopped.")
            if self._encoded_mode:
                try:
                    return await asyncio.wait_for(self._packet_queue.get(), timeout=0.5)
                except asyncio.TimeoutError:
                    continue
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

    def request_keyframe(self, force: bool = False) -> None:
        if not self._encoded_mode or self._stop_event.is_set():
            return
        now = time.monotonic()
        if not force and (now - self._last_keyframe_req) < 0.5:
            return
        self._last_keyframe_req = now
        appsink = self._appsink
        if appsink is None:
            return
        try:
            pad = appsink.get_static_pad("sink")
            peer = pad.get_peer() if pad is not None else None
            if peer is None:
                return
            struct = Gst.Structure.new_empty("GstForceKeyUnit")
            struct.set_value("all-headers", True)
            event = Gst.Event.new_custom(Gst.EventType.CUSTOM_UPSTREAM, struct)
            # Push upstream via the peer src pad (send_event on a sink pad flows downstream).
            peer.send_event(event)
        except Exception as exc:
            logger.debug("Could not request keyframe: %s", exc)

    def update_bitrate(self, bitrate_kbps: int) -> None:
        self._bitrate_kbps = max(500, int(bitrate_kbps))
        enc = self._encoder_el
        if enc is not None and self._encoded_mode and not self._stop_event.is_set():
            try:
                enc.set_property("bitrate", self._bitrate_kbps)
                logger.info("Updated %s bitrate to %s kbps", self._effective_encoder.upper(), self._bitrate_kbps)
            except Exception as exc:
                logger.debug("Could not update hardware encoder bitrate: %s", exc)

    def update_fps(self, fps: int) -> None:
        self._fps = max(1, int(fps))
        caps_el = self._ratecaps
        if caps_el is not None and not self._stop_event.is_set():
            try:
                fmt = "NV12" if self._encoded_mode else "I420"
                caps = Gst.Caps.from_string(f"video/x-raw,format={fmt},framerate={self._fps}/1")
                caps_el.set_property("caps", caps)
                logger.info("Updated PipeWire capture framerate to %s fps (%s)", self._fps, fmt)
            except Exception as exc:
                logger.debug("Could not update capture fps caps: %s", exc)
        enc = self._encoder_el
        if enc is not None and self._encoded_mode and not self._stop_event.is_set():
            gop = max(15, self._fps * 2)
            prop = "gop-size" if self._effective_encoder == "nvenc" else "key-int-max"
            try:
                enc.set_property(prop, gop)
            except Exception as exc:
                logger.debug("Could not update encoder %s: %s", prop, exc)

    def stop(self) -> None:
        self._stop_event.set()
        try:
            self._loop.call_soon_threadsafe(self._frame_ready.set)
        except RuntimeError:
            pass
        super().stop()
        pipeline = self._pipeline
        self._pipeline = None
        self._ratecaps = None
        self._encoder_el = None
        self._appsink = None
        if pipeline is not None:
            try:
                pipeline.set_state(Gst.State.NULL)
            except Exception as exc:
                logger.debug("Error stopping GStreamer capture pipeline: %s", exc)


class _PipeWireAudioTrack(AudioStreamTrack):
    """aiortc AudioStreamTrack capturing 48 kHz stereo PCM via GStreamer pulsesrc."""

    kind = "audio"

    def __init__(
        self,
        monitor_device: str,
        loop: asyncio.AbstractEventLoop,
    ) -> None:
        super().__init__()
        self._device = monitor_device
        self._loop = loop
        self._pipe_lock = threading.Lock()
        self._pipeline: Gst.Pipeline | None = None
        self._appsink: Gst.Element | None = None
        self._reader_thread: threading.Thread | None = None
        self._stop_event = threading.Event()
        self._generation = 0

        self._queue: asyncio.Queue[av.AudioFrame | None] = asyncio.Queue(maxsize=25)
        self._pts = 0
        self._time_base = fractions.Fraction(1, AUDIO_SAMPLE_RATE)

    def _build_pipeline(self, monitor_device: str) -> tuple[Gst.Pipeline, Gst.Element]:
        escaped = monitor_device.replace("\\", "\\\\").replace('"', '\\"')
        pipeline_desc = (
            f'pulsesrc device="{escaped}" buffer-time=40000 latency-time=10000 '
            f"! queue max-size-buffers=8 leaky=downstream "
            f"! audioconvert ! audioresample "
            f"! capsfilter caps=audio/x-raw,format=S16LE,channels={AUDIO_CHANNELS},rate={AUDIO_SAMPLE_RATE} "
            f"! appsink name=sink max-buffers=8 drop=true sync=false emit-signals=false"
        )
        pipeline = Gst.parse_launch(pipeline_desc)
        if not isinstance(pipeline, Gst.Pipeline):
            raise RuntimeError("Failed to create GStreamer audio pipeline.")
        appsink = pipeline.get_by_name("sink")
        if appsink is None:
            pipeline.set_state(Gst.State.NULL)
            raise RuntimeError("Audio pipeline is missing appsink element.")
        ret = pipeline.set_state(Gst.State.PLAYING)
        if ret == Gst.StateChangeReturn.FAILURE:
            pipeline.set_state(Gst.State.NULL)
            raise RuntimeError("Failed to start GStreamer audio capture.")
        return pipeline, appsink

    def start(self) -> None:
        with self._pipe_lock:
            self._stop_event.clear()
            self._generation += 1
            gen = self._generation
            pipeline, appsink = self._build_pipeline(self._device)
            self._pipeline = pipeline
            self._appsink = appsink
            logger.info("Started PipeWire audio capture from %s", self._device)
            self._reader_thread = threading.Thread(
                target=self._pull_loop,
                args=(gen, pipeline, appsink),
                name="bazzite-remote-audio-reader",
                daemon=True,
            )
            self._reader_thread.start()

    def switch_device(self, monitor_device: str) -> bool:
        """Hot-swap the PulseAudio monitor source without restarting WebRTC video."""
        with self._pipe_lock:
            if self._stop_event.is_set() or not monitor_device:
                return False
            if monitor_device == self._device and self._pipeline is not None:
                return True
            old_pipeline = self._pipeline
            self._generation += 1
            gen = self._generation
            try:
                pipeline, appsink = self._build_pipeline(monitor_device)
            except Exception as exc:
                logger.warning("Could not switch audio source to %s: %s", monitor_device, exc)
                return False

            self._device = monitor_device
            self._pipeline = pipeline
            self._appsink = appsink
            if old_pipeline is not None:
                try:
                    old_pipeline.set_state(Gst.State.NULL)
                except Exception:
                    pass
            logger.info("Switched PipeWire audio capture to %s", monitor_device)
            self._reader_thread = threading.Thread(
                target=self._pull_loop,
                args=(gen, pipeline, appsink),
                name="bazzite-remote-audio-reader",
                daemon=True,
            )
            self._reader_thread.start()
            return True

    def _enqueue_frame(self, frame: av.AudioFrame) -> None:
        if self._queue.full():
            try:
                self._queue.get_nowait()
            except asyncio.QueueEmpty:
                pass
        try:
            self._queue.put_nowait(frame)
        except asyncio.QueueFull:
            pass

    def _pull_loop(self, gen: int, pipeline: Gst.Pipeline, appsink: Gst.Element) -> None:
        bus = pipeline.get_bus()
        timeout_ns = 100 * Gst.MSECOND
        pcm_buf = bytearray()

        while not self._stop_event.is_set() and self._generation == gen:
            if bus is not None:
                msg = bus.pop_filtered(Gst.MessageType.ERROR | Gst.MessageType.EOS)
                if msg is not None:
                    if msg.type == Gst.MessageType.ERROR:
                        err, debug = msg.parse_error()
                        logger.warning("Audio capture error (%s): %s", self._device, err.message)
                        logger.debug("Audio capture debug: %s", debug)
                    break

            sample = appsink.emit("try-pull-sample", timeout_ns)
            if sample is None:
                continue

            buf = sample.get_buffer()
            if buf is None:
                continue
            mapped, map_info = buf.map(Gst.MapFlags.READ)
            if not mapped:
                continue
            try:
                pcm_buf.extend(map_info.data)
            finally:
                buf.unmap(map_info)

            while len(pcm_buf) >= AUDIO_BYTES_PER_FRAME:
                chunk = bytes(pcm_buf[:AUDIO_BYTES_PER_FRAME])
                del pcm_buf[:AUDIO_BYTES_PER_FRAME]
                frame = av.AudioFrame(
                    format="s16",
                    layout="stereo",
                    samples=AUDIO_SAMPLES_PER_FRAME,
                )
                frame.planes[0].update(chunk)
                frame.sample_rate = AUDIO_SAMPLE_RATE
                frame.pts = self._pts
                frame.time_base = self._time_base
                self._pts += AUDIO_SAMPLES_PER_FRAME
                try:
                    self._loop.call_soon_threadsafe(self._enqueue_frame, frame)
                except RuntimeError:
                    return

    async def recv(self) -> av.AudioFrame:
        while True:
            if self._stop_event.is_set() or self.readyState != "live":
                raise MediaStreamError("PipeWire audio track stopped.")
            try:
                frame = await asyncio.wait_for(self._queue.get(), timeout=0.5)
            except asyncio.TimeoutError:
                # Emit silence on idle sinks so Opus stays alive smoothly.
                if self._stop_event.is_set() or self.readyState != "live":
                    raise MediaStreamError("PipeWire audio track stopped.")
                frame = av.AudioFrame(
                    format="s16",
                    layout="stereo",
                    samples=AUDIO_SAMPLES_PER_FRAME,
                )
                frame.planes[0].update(bytes(AUDIO_BYTES_PER_FRAME))
                frame.sample_rate = AUDIO_SAMPLE_RATE
                frame.pts = self._pts
                frame.time_base = self._time_base
                self._pts += AUDIO_SAMPLES_PER_FRAME
                return frame
            if frame is None:
                raise MediaStreamError("PipeWire audio track ended.")
            return frame

    def stop(self) -> None:
        with self._pipe_lock:
            self._stop_event.set()
            self._generation += 1
            pipeline = self._pipeline
            self._pipeline = None
            self._appsink = None
        super().stop()
        try:
            self._loop.call_soon_threadsafe(self._enqueue_sentinel)
        except RuntimeError:
            pass
        if pipeline is not None:
            try:
                pipeline.set_state(Gst.State.NULL)
            except Exception as exc:
                logger.debug("Error stopping audio pipeline: %s", exc)

    def _enqueue_sentinel(self) -> None:
        if self._queue.full():
            try:
                self._queue.get_nowait()
            except asyncio.QueueEmpty:
                pass
        try:
            self._queue.put_nowait(None)
        except asyncio.QueueFull:
            pass


@dataclass
class PeerHandle:
    peer_id: str
    mode: PeerMode
    pc: RTCPeerConnection
    on_signal: Callable[[dict[str, Any]], None]
    closed: bool = False


class StreamHub:
    """Broadcasts one shared PipeWire video + audio capture to 1 control + N watch peers."""

    def __init__(self) -> None:
        self._encoder_kind, _ = detect_gst_encoder()
        self._relay: MediaRelay | None = None
        self._video_track: _PipeWireVideoTrack | None = None
        self._audio_track: _PipeWireAudioTrack | None = None
        self._peers: dict[str, PeerHandle] = {}

    @property
    def encoder_kind(self) -> EncoderKind:
        return self._encoder_kind

    @property
    def has_audio(self) -> bool:
        return self._audio_track is not None

    def viewer_count(self) -> int:
        return sum(1 for p in self._peers.values() if p.mode == "watch" and not p.closed)

    def has_peers(self) -> bool:
        return any(not p.closed for p in self._peers.values())

    def broadcast_signal(self, payload: dict[str, Any]) -> None:
        for peer in list(self._peers.values()):
            if not peer.closed:
                try:
                    peer.on_signal(payload)
                except Exception:
                    pass

    def _apply_h264_bitrate(self, bitrate_kbps: int) -> None:
        try:
            target_bps = int(bitrate_kbps) * 1000
            aiortc_h264.DEFAULT_BITRATE = target_bps
            aiortc_h264.MAX_BITRATE = max(target_bps, target_bps * 2)
        except Exception as exc:
            logger.debug("Could not update aiortc H.264 bitrate target: %s", exc)

    def _ensure_sources(
        self,
        pipewire_fd: int,
        node_id: int,
        fps: int,
        bitrate_kbps: int,
        audio_device: str | None,
        on_resize: Callable[[int, int], None] | None,
    ) -> None:
        loop = asyncio.get_running_loop()
        self._apply_h264_bitrate(bitrate_kbps)

        if self._relay is None:
            self._relay = MediaRelay()

        if self._video_track is None:
            video = _PipeWireVideoTrack(
                pipewire_fd=pipewire_fd,
                node_id=node_id,
                fps=fps,
                bitrate_kbps=bitrate_kbps,
                encoder_kind=self._encoder_kind,
                loop=loop,
                on_error=lambda msg: self.broadcast_signal({"type": "error", "message": msg}),
                on_resize=on_resize,
            )
            video.start()
            self._video_track = video

        if self._audio_track is None and audio_device:
            try:
                audio = _PipeWireAudioTrack(monitor_device=audio_device, loop=loop)
                audio.start()
                self._audio_track = audio
            except Exception as exc:
                logger.warning("Audio passthrough unavailable, continuing with video only: %s", exc)
                self._audio_track = None
        elif self._audio_track is not None and audio_device:
            self._audio_track.switch_device(audio_device)

    def _stop_sources(self) -> None:
        video = self._video_track
        audio = self._audio_track
        self._video_track = None
        self._audio_track = None
        self._relay = None
        if video is not None:
            video.stop()
        if audio is not None:
            audio.stop()

    async def add_peer(
        self,
        peer_id: str,
        mode: PeerMode,
        pipewire_fd: int,
        node_id: int,
        fps: int,
        bitrate_kbps: int,
        audio_device: str | None,
        on_signal: Callable[[dict[str, Any]], None],
        on_input: Callable[[dict[str, Any]], None] | None,
        on_resize: Callable[[int, int], None] | None = None,
    ) -> PeerHandle:
        self._ensure_sources(
            pipewire_fd=pipewire_fd,
            node_id=node_id,
            fps=fps,
            bitrate_kbps=bitrate_kbps,
            audio_device=audio_device,
            on_resize=on_resize,
        )
        assert self._relay is not None and self._video_track is not None

        pc = RTCPeerConnection(
            configuration=RTCConfiguration(
                iceServers=[RTCIceServer(urls=["stun:stun.l.google.com:19302"])]
            )
        )
        handle = PeerHandle(peer_id=peer_id, mode=mode, pc=pc, on_signal=on_signal)
        self._peers[peer_id] = handle

        # Security boundary: only 'control' peers receive an input DataChannel.
        if mode == "control" and on_input is not None:
            dc = pc.createDataChannel("input")

            @dc.on("message")
            def _on_dc_message(raw: Any) -> None:
                if not isinstance(raw, str):
                    return
                try:
                    msg = json.loads(raw)
                    if isinstance(msg, dict):
                        on_input(msg)
                except Exception:
                    pass

        # Preserve every H.264 P-frame when relaying pre-encoded GPU packets.
        video_proxy = self._relay.subscribe(self._video_track, buffered=self._video_track.is_encoded)
        video_transceiver = pc.addTransceiver(video_proxy, direction="sendonly")
        self._video_track.request_keyframe()

        try:
            caps = RTCRtpSender.getCapabilities("video")
            if caps is not None:
                h264_codecs = [c for c in caps.codecs if c.mimeType.lower() == "video/h264"]
                other_codecs = [c for c in caps.codecs if c.mimeType.lower() != "video/h264"]
                if h264_codecs:
                    video_transceiver.setCodecPreferences(h264_codecs + other_codecs)
        except Exception as exc:
            logger.debug("Could not set H.264 codec preference: %s", exc)

        if self._audio_track is not None:
            audio_proxy = self._relay.subscribe(self._audio_track, buffered=True)
            pc.addTransceiver(audio_proxy, direction="sendonly")

        @pc.on("connectionstatechange")
        async def _on_conn_state() -> None:
            logger.info("Peer %s (%s) connectionState=%s", peer_id, mode, pc.connectionState)
            if pc.connectionState == "failed" and not handle.closed:
                on_signal({"type": "error", "message": "WebRTC peer connection failed."})

        offer = await pc.createOffer()
        await pc.setLocalDescription(offer)

        deadline = time.monotonic() + 1.5
        while pc.iceGatheringState != "complete" and time.monotonic() < deadline:
            await asyncio.sleep(0.05)

        if pc.localDescription is None:
            await self.remove_peer(peer_id)
            raise RuntimeError("Failed to create local WebRTC SDP offer.")

        on_signal(
            {
                "type": "offer",
                "sdp": pc.localDescription.sdp,
                "encoder": self._video_track.effective_encoder,
                "has_audio": self._audio_track is not None,
                "mode": mode,
            }
        )
        return handle

    async def set_remote_answer(self, peer_id: str, sdp_text: str) -> None:
        peer = self._peers.get(peer_id)
        if peer is None or peer.closed:
            return
        await peer.pc.setRemoteDescription(RTCSessionDescription(sdp=sdp_text, type="answer"))
        video = self._video_track
        if video is not None:
            video.request_keyframe(force=True)
            asyncio.get_running_loop().call_later(0.35, lambda: video.request_keyframe(force=True))

    async def add_ice_candidate(self, peer_id: str, candidate: str, sdp_mline_index: int) -> None:
        peer = self._peers.get(peer_id)
        if peer is None or peer.closed or not candidate:
            return
        raw = candidate.strip()
        if raw.startswith("candidate:"):
            raw = raw[len("candidate:") :]
        try:
            cand = candidate_from_sdp(raw)
            cand.sdpMLineIndex = int(sdp_mline_index)
            await peer.pc.addIceCandidate(cand)
        except Exception as exc:
            logger.debug("Ignoring invalid ICE candidate: %s", exc)

    def update_profile(self, fps: int, bitrate_kbps: int) -> None:
        self._apply_h264_bitrate(bitrate_kbps)
        if self._video_track is not None:
            self._video_track.update_bitrate(bitrate_kbps)
            self._video_track.update_fps(fps)
            self._video_track.request_keyframe()
        logger.info("Updated shared stream profile to %s fps / %s kbps", fps, bitrate_kbps)

    def switch_audio_device(self, monitor_device: str | None) -> None:
        if self._audio_track is not None and monitor_device:
            self._audio_track.switch_device(monitor_device)

    async def remove_peer(self, peer_id: str) -> bool:
        """Close and remove one peer. Returns True if hub is now empty."""
        peer = self._peers.pop(peer_id, None)
        if peer is not None and not peer.closed:
            peer.closed = True
            try:
                await peer.pc.close()
            except Exception as exc:
                logger.debug("Error closing peer %s: %s", peer_id, exc)
        if not self._peers:
            self._stop_sources()
            return True
        return False

    async def kick_mode(self, mode: PeerMode, reason: str | None = None) -> list[PeerHandle]:
        """Disconnect all peers of the specified mode."""
        targets = [p for p in list(self._peers.values()) if p.mode == mode]
        for peer in targets:
            if reason and not peer.closed:
                try:
                    peer.on_signal({"type": "error", "message": reason})
                except Exception:
                    pass
            await self.remove_peer(peer.peer_id)
        return targets
