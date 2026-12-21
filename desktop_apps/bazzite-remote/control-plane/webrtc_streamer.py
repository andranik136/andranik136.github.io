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


def compute_capped_size(src_w: int, src_h: int, max_long: int, max_short: int) -> tuple[int, int]:
    """Orientation-aware aspect-preserving resolution cap (never upscales, always even dims)."""
    src_w = max(2, int(src_w))
    src_h = max(2, int(src_h))
    max_long = max(2, int(max_long))
    max_short = max(2, int(max_short))
    if src_w >= src_h:
        limit_w, limit_h = max_long, max_short
    else:
        limit_w, limit_h = max_short, max_long
    scale = min(1.0, limit_w / src_w, limit_h / src_h)
    out_w = max(2, int(round(src_w * scale)) & ~1)
    out_h = max(2, int(round(src_h * scale)) & ~1)
    return out_w, out_h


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
        source_width: int = 1920,
        source_height: int = 1080,
        max_width: int = 2560,
        max_height: int = 1440,
        crop_resolver: Callable[[int, int], tuple[int, int, int, int]] | None = None,
        on_source_geometry: Callable[[int, int, int, int, int, int], None] | None = None,
    ) -> None:
        super().__init__()
        self._fd = pipewire_fd
        self._node_id = node_id
        self._fps = max(1, int(fps))
        self._bitrate_kbps = max(500, int(bitrate_kbps))
        self._max_width = max(2, int(max_width))
        self._max_height = max(2, int(max_height))
        self._src_width = max(2, int(source_width))
        self._src_height = max(2, int(source_height))
        self._crop: tuple[int, int, int, int] = (0, 0, 0, 0)
        self._crop_resolver = crop_resolver
        self._on_source_geometry = on_source_geometry
        self._has_crop_scale = (
            Gst.ElementFactory.find("videocrop") is not None
            and Gst.ElementFactory.find("videoscale") is not None
        )
        self._requested_encoder: EncoderKind = encoder_kind
        self._effective_encoder: EncoderKind = "x264"
        self._encoded_mode = False
        self._loop = loop
        self._on_error = on_error
        self._out_size: tuple[int, int] = (self._src_width, self._src_height)

        self._pipeline: Gst.Pipeline | None = None
        self._pwsrc: Gst.Element | None = None
        self._crop_el: Gst.Element | None = None
        self._ratecaps: Gst.Element | None = None
        self._encoder_el: Gst.Element | None = None
        self._appsink: Gst.Element | None = None
        self._reader_thread: threading.Thread | None = None
        self._stop_event = threading.Event()
        self._pipe_lock = threading.Lock()
        self._geom_lock = threading.Lock()
        self._generation = 0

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

    def _resolve_initial_geometry(self) -> tuple[tuple[int, int, int, int], tuple[int, int]]:
        crop = (0, 0, 0, 0)
        if self._has_crop_scale and self._crop_resolver is not None:
            try:
                crop = self._crop_resolver(self._src_width, self._src_height)
            except Exception as exc:
                logger.debug("Initial crop_resolver failed: %s", exc)
                crop = (0, 0, 0, 0)
        cl, ct, cr, cb = crop
        view_w = max(2, self._src_width - cl - cr)
        view_h = max(2, self._src_height - ct - cb)
        out_w, out_h = compute_capped_size(view_w, view_h, self._max_width, self._max_height)
        self._crop = crop
        self._out_size = (out_w, out_h)
        if self._on_source_geometry is not None:
            try:
                self._on_source_geometry(cl, ct, view_w, view_h, self._src_width, self._src_height)
            except Exception:
                pass
        return crop, (out_w, out_h)

    def _source_stage_desc(self, fmt: str, crop: tuple[int, int, int, int], out_size: tuple[int, int]) -> str:
        cl, ct, cr, cb = crop
        out_w, out_h = out_size
        if self._has_crop_scale:
            return (
                f"pipewiresrc name=pwsrc fd={self._fd} path={self._node_id} do-timestamp=true keepalive-time=1000 "
                f"! queue max-size-buffers=2 leaky=downstream "
                f"! videocrop name=crop left={cl} right={cr} top={ct} bottom={cb} "
                f"! videoscale name=scale method=1 "
                f"! videoconvert ! videorate "
                f"! capsfilter name=ratecaps caps=video/x-raw,format={fmt},width={out_w},height={out_h},pixel-aspect-ratio=1/1,framerate={self._fps}/1 "
            )
        return (
            f"pipewiresrc name=pwsrc fd={self._fd} path={self._node_id} do-timestamp=true keepalive-time=1000 "
            f"! queue max-size-buffers=2 leaky=downstream "
            f"! videoconvert ! videorate "
            f"! capsfilter name=ratecaps caps=video/x-raw,format={fmt},framerate={self._fps}/1 "
        )

    def _build_hw_pipeline_desc(
        self,
        kind: EncoderKind,
        crop: tuple[int, int, int, int],
        out_size: tuple[int, int],
    ) -> str | None:
        if Gst.ElementFactory.find("h264parse") is None:
            return None
        gop = max(15, self._fps * 2)
        src = self._source_stage_desc("NV12", crop, out_size)
        if kind == "nvenc" and Gst.ElementFactory.find("nvh264enc") is not None:
            return (
                f"{src}"
                f"! nvh264enc name=enc zerolatency=true preset=p3 tune=ultra-low-latency "
                f"rc-mode=cbr bitrate={self._bitrate_kbps} gop-size={gop} "
                f"repeat-sequence-header=true aud=false "
                f"! h264parse config-interval=-1 "
                f"! video/x-h264,stream-format=byte-stream,alignment=au,profile=constrained-baseline "
                f"! appsink name=sink max-buffers=2 drop=true sync=false emit-signals=false"
            )
        if kind == "vaapi" and Gst.ElementFactory.find("vah264enc") is not None:
            return (
                f"{src}"
                f"! vah264enc name=enc bitrate={self._bitrate_kbps} key-int-max={gop} "
                f"rate-control=cbr target-usage=6 "
                f"! h264parse config-interval=-1 "
                f"! video/x-h264,stream-format=byte-stream,alignment=au,profile=constrained-baseline "
                f"! appsink name=sink max-buffers=2 drop=true sync=false emit-signals=false"
            )
        return None

    def _build_raw_pipeline_desc(
        self,
        crop: tuple[int, int, int, int],
        out_size: tuple[int, int],
    ) -> str:
        src = self._source_stage_desc("I420", crop, out_size)
        return f"{src}! appsink name=sink max-buffers=2 drop=true sync=false emit-signals=false"

    def _on_pwsrc_event_probe(
        self,
        _pad: Gst.Pad,
        info: Gst.PadProbeInfo,
    ) -> Gst.PadProbeReturn:
        event = info.get_event()
        if event is None or event.type != Gst.EventType.CAPS:
            return Gst.PadProbeReturn.OK
        caps = event.parse_caps()
        if caps is None or caps.get_size() < 1:
            return Gst.PadProbeReturn.OK
        struct = caps.get_structure(0)
        ok_w, src_w = struct.get_int("width")
        ok_h, src_h = struct.get_int("height")
        if not ok_w or not ok_h or src_w <= 2 or src_h <= 2:
            return Gst.PadProbeReturn.OK

        # Immediately zero videocrop inline if margins exceed the new source size.
        cl, ct, cr, cb = self._crop
        crop_el = self._crop_el
        if crop_el is not None and (cl + cr >= src_w - 1 or ct + cb >= src_h - 1):
            try:
                crop_el.set_property("left", 0)
                crop_el.set_property("right", 0)
                crop_el.set_property("top", 0)
                crop_el.set_property("bottom", 0)
            except Exception:
                pass
            self._crop = (0, 0, 0, 0)

        if (src_w, src_h) != (self._src_width, self._src_height):
            try:
                self._loop.call_soon_threadsafe(
                    lambda w=int(src_w), h=int(src_h): asyncio.create_task(self._apply_source_geometry(w, h))
                )
            except RuntimeError:
                pass
        return Gst.PadProbeReturn.OK

    async def _apply_source_geometry(self, src_w: int, src_h: int) -> None:
        if self._stop_event.is_set():
            return
        with self._geom_lock:
            self._src_width = int(src_w)
            self._src_height = int(src_h)
            fps = self._fps
            bitrate_kbps = self._bitrate_kbps
            max_w = self._max_width
            max_h = self._max_height
        await asyncio.to_thread(self.reconfigure, fps, bitrate_kbps, max_w, max_h)

    def _push_crop_and_ratecaps_unlocked(self) -> None:
        cl, ct, cr, cb = self._crop
        if cl + cr >= self._src_width - 1 or ct + cb >= self._src_height - 1:
            cl = ct = cr = cb = 0
            self._crop = (0, 0, 0, 0)
        view_w = max(2, self._src_width - cl - cr)
        view_h = max(2, self._src_height - ct - cb)
        out_w, out_h = compute_capped_size(view_w, view_h, self._max_width, self._max_height)
        self._out_size = (out_w, out_h)

        crop_el = self._crop_el
        if crop_el is not None and not self._stop_event.is_set():
            try:
                crop_el.set_property("left", cl)
                crop_el.set_property("right", cr)
                crop_el.set_property("top", ct)
                crop_el.set_property("bottom", cb)
            except Exception as exc:
                logger.debug("Could not update videocrop margins: %s", exc)

        caps_el = self._ratecaps
        if caps_el is not None and not self._stop_event.is_set():
            try:
                fmt = "NV12" if self._encoded_mode else "I420"
                if self._has_crop_scale:
                    caps_str = (
                        f"video/x-raw,format={fmt},width={out_w},height={out_h},"
                        f"pixel-aspect-ratio=1/1,framerate={self._fps}/1"
                    )
                else:
                    caps_str = f"video/x-raw,format={fmt},framerate={self._fps}/1"
                caps_el.set_property("caps", Gst.Caps.from_string(caps_str))
            except Exception as exc:
                logger.debug("Could not update ratecaps: %s", exc)

        if self._on_source_geometry is not None:
            try:
                self._on_source_geometry(cl, ct, view_w, view_h, self._src_width, self._src_height)
            except Exception:
                pass
        logger.info(
            "Stream geometry updated: src=%sx%s crop=%s view=%sx%s out=%sx%s @ %s fps",
            self._src_width,
            self._src_height,
            self._crop,
            view_w,
            view_h,
            out_w,
            out_h,
            self._fps,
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

    def _clear_packet_queue(self) -> None:
        while not self._packet_queue.empty():
            try:
                self._packet_queue.get_nowait()
            except asyncio.QueueEmpty:
                break

    def _build_and_start_pipeline_unlocked(self, reason: str = "start") -> tuple[int, int]:
        crop, out_size = self._resolve_initial_geometry()
        old_pipeline = self._pipeline
        self._generation += 1
        gen = self._generation

        if old_pipeline is not None:
            self._pipeline = None
            self._pwsrc = None
            self._crop_el = None
            self._ratecaps = None
            self._encoder_el = None
            self._appsink = None
            try:
                old_pipeline.set_state(Gst.State.NULL)
            except Exception as exc:
                logger.debug("Error stopping previous capture pipeline: %s", exc)

        # Flush stale P-frames so WebRTC resumes on a clean SPS+PPS+IDR keyframe.
        try:
            self._loop.call_soon_threadsafe(self._clear_packet_queue)
        except RuntimeError:
            pass
        with self._frame_lock:
            self._latest_frame = None

        pipeline: Gst.Pipeline | None = None
        hw_desc = self._build_hw_pipeline_desc(self._requested_encoder, crop, out_size)
        if hw_desc is not None:
            try:
                logger.info(
                    "%s hardware %s H.264 PipeWire pipeline (gen=%s, node_id=%s, src=%sx%s, crop=%s, out=%sx%s, fps=%s, bitrate=%s kbps)",
                    "Starting" if reason == "start" else "Restarting",
                    self._requested_encoder.upper(),
                    gen,
                    self._node_id,
                    self._src_width,
                    self._src_height,
                    crop,
                    out_size[0],
                    out_size[1],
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
            logger.info(
                "%s raw I420 PipeWire appsink pipeline (gen=%s, node_id=%s, out=%sx%s, fps=%s)",
                "Starting" if reason == "start" else "Restarting",
                gen,
                self._node_id,
                out_size[0],
                out_size[1],
                self._fps,
            )
            pipeline = self._try_launch(self._build_raw_pipeline_desc(crop, out_size))
            self._encoded_mode = False
            self._effective_encoder = "x264"

        appsink = pipeline.get_by_name("sink")
        self._pipeline = pipeline
        self._pwsrc = pipeline.get_by_name("pwsrc")
        self._crop_el = pipeline.get_by_name("crop")
        self._ratecaps = pipeline.get_by_name("ratecaps")
        self._encoder_el = pipeline.get_by_name("enc")
        self._appsink = appsink

        if self._pwsrc is not None and self._has_crop_scale:
            src_pad = self._pwsrc.get_static_pad("src")
            if src_pad is not None:
                src_pad.add_probe(Gst.PadProbeType.EVENT_DOWNSTREAM, self._on_pwsrc_event_probe)

        self._reader_thread = threading.Thread(
            target=self._pull_loop,
            args=(gen, pipeline, appsink, self._encoded_mode),
            name=f"bazzite-remote-pw-reader-{gen}",
            daemon=True,
        )
        self._reader_thread.start()
        return out_size

    def start(self) -> None:
        with self._pipe_lock:
            self._stop_event.clear()
            self._build_and_start_pipeline_unlocked(reason="start")

    def reconfigure(
        self,
        fps: int,
        bitrate_kbps: int,
        max_width: int,
        max_height: int,
    ) -> tuple[int, int]:
        """Cleanly hot-swap the GStreamer capture/encoder pipeline for new profile parameters.

        Mutating ratecaps/bitrate/gop-size in-place while pipewiresrc + nvh264enc is PLAYING
        can stall the encoder; swapping pipelines guarantees a fresh IDR keyframe with zero freeze.
        """
        with self._pipe_lock:
            if self._stop_event.is_set():
                return self._out_size
            with self._geom_lock:
                self._fps = max(1, int(fps))
                self._bitrate_kbps = max(500, int(bitrate_kbps))
                self._max_width = max(2, int(max_width))
                self._max_height = max(2, int(max_height))
            return self._build_and_start_pipeline_unlocked(reason="reconfigure")

    def _enqueue_packet(self, packet: av.Packet) -> None:
        if self._packet_queue.full():
            # Drain stale P-frames on overflow and request an immediate IDR keyframe to recover cleanly.
            self._clear_packet_queue()
            self.request_keyframe()
        try:
            self._packet_queue.put_nowait(packet)
        except asyncio.QueueFull:
            pass
        self._frame_ready.set()

    def _pull_loop(
        self,
        gen: int,
        pipeline: Gst.Pipeline,
        appsink: Gst.Element | None,
        encoded_mode: bool,
    ) -> None:
        bus = pipeline.get_bus()
        timeout_ns = 200 * Gst.MSECOND

        while not self._stop_event.is_set() and self._generation == gen and appsink is not None:
            if bus is not None:
                msg = bus.pop_filtered(Gst.MessageType.ERROR | Gst.MessageType.EOS)
                if msg is not None:
                    if self._generation != gen or self._stop_event.is_set():
                        break
                    if msg.type == Gst.MessageType.ERROR:
                        err, debug = msg.parse_error()
                        logger.error("GStreamer capture error: %s (%s)", err.message, debug)
                        self._on_error(f"Screen capture error: {err.message}")
                    else:
                        logger.info("GStreamer capture reached EOS")
                        self._on_error("Screen capture stream ended.")
                    break

            sample = appsink.emit("try-pull-sample", timeout_ns)
            if sample is None or self._generation != gen or self._stop_event.is_set():
                continue

            caps = sample.get_caps()
            buf = sample.get_buffer()
            if caps is None or buf is None:
                continue

            struct = caps.get_structure(0)
            ok_w, width = struct.get_int("width")
            ok_h, height = struct.get_int("height")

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

    def update_resolution_cap(self, max_width: int, max_height: int) -> None:
        with self._geom_lock:
            self._max_width = max(2, int(max_width))
            self._max_height = max(2, int(max_height))
            self._push_crop_and_ratecaps_unlocked()

    def update_fps(self, fps: int) -> None:
        self._fps = max(1, int(fps))
        with self._geom_lock:
            self._push_crop_and_ratecaps_unlocked()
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
        self._pwsrc = None
        self._crop_el = None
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

    def __init__(self, on_capture_broken: Callable[[], None] | None = None) -> None:
        self._encoder_kind, _ = detect_gst_encoder()
        self._relay: MediaRelay | None = None
        self._video_track: _PipeWireVideoTrack | None = None
        self._audio_track: _PipeWireAudioTrack | None = None
        self._peers: dict[str, PeerHandle] = {}
        self._reconfig_lock = asyncio.Lock()
        self._on_capture_broken = on_capture_broken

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
        source_width: int = 1920,
        source_height: int = 1080,
        max_width: int = 2560,
        max_height: int = 1440,
        crop_resolver: Callable[[int, int], tuple[int, int, int, int]] | None = None,
        on_source_geometry: Callable[[int, int, int, int, int, int], None] | None = None,
    ) -> None:
        loop = asyncio.get_running_loop()
        self._apply_h264_bitrate(bitrate_kbps)

        if self._relay is None:
            self._relay = MediaRelay()

        if self._video_track is None:
            def _handle_capture_error(msg: str) -> None:
                if self._on_capture_broken is not None:
                    try:
                        self._on_capture_broken()
                    except Exception:
                        pass
                self.broadcast_signal({"type": "error", "code": "capture_error", "message": msg})

            video = _PipeWireVideoTrack(
                pipewire_fd=pipewire_fd,
                node_id=node_id,
                fps=fps,
                bitrate_kbps=bitrate_kbps,
                encoder_kind=self._encoder_kind,
                loop=loop,
                on_error=_handle_capture_error,
                source_width=source_width,
                source_height=source_height,
                max_width=max_width,
                max_height=max_height,
                crop_resolver=crop_resolver,
                on_source_geometry=on_source_geometry,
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
        source_width: int = 1920,
        source_height: int = 1080,
        max_width: int = 2560,
        max_height: int = 1440,
        crop_resolver: Callable[[int, int], tuple[int, int, int, int]] | None = None,
        on_source_geometry: Callable[[int, int, int, int, int, int], None] | None = None,
    ) -> PeerHandle:
        self._ensure_sources(
            pipewire_fd=pipewire_fd,
            node_id=node_id,
            fps=fps,
            bitrate_kbps=bitrate_kbps,
            audio_device=audio_device,
            source_width=source_width,
            source_height=source_height,
            max_width=max_width,
            max_height=max_height,
            crop_resolver=crop_resolver,
            on_source_geometry=on_source_geometry,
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
                on_signal({"type": "error", "code": "webrtc_failed", "message": "WebRTC peer connection failed."})

        offer = await pc.createOffer()
        await pc.setLocalDescription(offer)

        # Keep ICE gathering snappy; local/LAN host candidates arrive immediately even if STUN is unreachable.
        deadline = time.monotonic() + 0.8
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

    async def update_profile(
        self,
        fps: int,
        bitrate_kbps: int,
        max_width: int = 2560,
        max_height: int = 1440,
    ) -> tuple[int, int] | None:
        async with self._reconfig_lock:
            self._apply_h264_bitrate(bitrate_kbps)
            video = self._video_track
            if video is None:
                return None
            out_size = await asyncio.to_thread(
                video.reconfigure, fps, bitrate_kbps, max_width, max_height
            )
            logger.info(
                "Updated shared stream profile to %sx%s cap (actual %sx%s) / %s fps / %s kbps",
                max_width,
                max_height,
                out_size[0],
                out_size[1],
                fps,
                bitrate_kbps,
            )
            return out_size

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
