export type StreamProfileId = 'performance' | 'standard' | 'quality';
export type SessionMode = 'desktop' | 'gamemode' | 'unknown';
export type SessionTarget = 'plasma' | 'gamescope';
export type PowerAction = 'suspend' | 'reboot';
export type EncoderType = 'nvenc' | 'vaapi' | 'x264' | 'unknown';
export type PortalState = 'idle' | 'prompting' | 'ready' | 'error';

export interface GpuInfo {
  encoder: EncoderType;
  name: string | null;
  vendor: string | null;
}

export interface PortalInfo {
  state: PortalState;
  has_restore_token: boolean;
  width: number | null;
  height: number | null;
  detail: string | null;
}

export interface TailscaleInfo {
  hostname: string | null;
  ipv4: string | null;
  web_url: string | null;
}

export interface StreamProfile {
  id: StreamProfileId;
  label: string;
  fps: number;
  bitrate_kbps: number;
  bitrate_mbps: number;
  max_width: number;
  max_height: number;
  resolution_label: string;
  is_default: boolean;
  description: string;
}

export interface AudioInfo {
  available: boolean;
  host_muted: boolean;
}

export interface ScreenShareInfo {
  active: boolean;
  token: string | null;
  watch_url: string | null;
  lan_watch_url: string | null;
  viewer_count: number;
  mute_host_audio: boolean;
}

export interface LanInfo {
  enabled: boolean;
  https_enabled: boolean;
  https_active: boolean;
  http_active: boolean;
  prefer_lan_onboarding: boolean;
  ipv4: string | null;
  ipv4_addresses: string[];
  mdns_hostname: string | null;
  https_port: number;
  http_port: number;
  https_url: string | null;
  http_url: string | null;
  https_qr_url: string | null;
  http_qr_url: string | null;
  pin: string | null;
  ca_available: boolean;
  ca_fingerprint: string | null;
  firewall_open: boolean;
  firewall_needs_action: boolean;
  error: string | null;
}

export interface LanConfigRequest {
  enabled?: boolean;
  https_enabled?: boolean;
  prefer_lan_onboarding?: boolean;
}

export interface LanAuthStatusResponse {
  required: boolean;
  authenticated: boolean;
  hostname: string;
  https_url: string | null;
  http_url: string | null;
  ca_available: boolean;
}

export interface LanAuthResponse {
  ok: boolean;
  message: string;
}

export interface PublicShareResponse {
  active: boolean;
  hostname: string;
  viewer_count: number;
  mute_host_audio: boolean;
}

export interface StartScreenShareRequest {
  mute_host_audio?: boolean;
}

export interface HostAudioMuteRequest {
  muted: boolean;
}

export interface StatusResponse {
  hostname: string;
  online: boolean;
  gpu: GpuInfo;
  portal: PortalInfo;
  audio: AudioInfo;
  screen_share: ScreenShareInfo;
  active_session: SessionMode;
  tailscale: TailscaleInfo;
  lan: LanInfo;
  default_profile: StreamProfileId;
  profiles: StreamProfile[];
  timestamp: string;
}

export interface SetupStateResponse {
  tailscale_installed: boolean;
  tailscale_daemon_active: boolean;
  tailscale_connected: boolean;
  tailscale_https_ready: boolean;
  tailscale_dns: string | null;
  lan_enabled: boolean;
  lan_https_ready: boolean;
  lan_url: string | null;
  portal_ready: boolean;
  needs_onboarding: boolean;
}

export interface SetupTailscaleResponse {
  auth_url: string | null;
  connected: boolean;
  tailscale_https_ready: boolean;
  tailscale_dns: string | null;
  needs_operator: boolean;
  message: string;
}

export interface SetupTailscaleOperatorResponse {
  ok: boolean;
  operator: string;
  message: string;
}

export interface PortalAuthorizeResponse {
  ok: boolean;
  state: PortalState;
  width: number | null;
  height: number | null;
  has_restore_token: boolean;
  message: string;
}

export interface SessionSwitchRequest {
  target: SessionTarget;
}

export interface SessionSwitchResponse {
  ok: boolean;
  target: SessionTarget;
  active_session: SessionMode;
  message: string;
}

export interface PowerRequest {
  action: PowerAction;
}

export interface PowerResponse {
  ok: boolean;
  action: PowerAction;
  message: string;
}

export interface ServiceRestartResponse {
  ok: boolean;
  message: string;
}

export interface ApiErrorPayload {
  detail?: string | Array<{ msg?: string }>;
}

export type DisplayPresetId = 'native' | 'ipad' | 'iphone_landscape' | 'iphone_portrait';

export interface DisplayPresetInfo {
  id: DisplayPresetId;
  label: string;
  aspect_label: string;
  width: number;
  height: number;
  rotation: 'none' | 'left' | 'right' | 'inverted';
  scale: number;
}

export interface DisplayPresetsResponse {
  available: boolean;
  output_name: string | null;
  current_width: number | null;
  current_height: number | null;
  current_scale: number | null;
  current_rotation: string | null;
  active_preset: DisplayPresetId | 'custom';
  auto_restore: boolean;
  presets: DisplayPresetInfo[];
}

export interface DisplayPresetRequest {
  preset?: DisplayPresetId;
  auto_restore?: boolean;
}
