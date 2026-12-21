import type {
  ApiErrorPayload,
  AudioInfo,
  DiagnosticsResponse,
  DisplayPresetRequest,
  DisplayPresetsResponse,
  HostAudioMuteRequest,
  LanAuthResponse,
  LanAuthStatusResponse,
  LanConfigRequest,
  LanInfo,
  PortalAuthorizeResponse,
  PowerAction,
  PowerResponse,
  PublicShareResponse,
  ScreenShareInfo,
  ServiceRestartResponse,
  SessionSwitchResponse,
  SessionTarget,
  SetupStateResponse,
  SetupTailscaleOperatorResponse,
  SetupTailscaleResponse,
  StartScreenShareRequest,
  StatusResponse,
  UpdateStatusResponse,
} from './types';

export class ApiError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

function extractErrorMessage(payload: ApiErrorPayload | null, fallback: string): string {
  if (!payload || payload.detail === undefined) {
    return fallback;
  }
  if (typeof payload.detail === 'string') {
    return payload.detail;
  }
  if (Array.isArray(payload.detail)) {
    const messages = payload.detail
      .map((item) => item?.msg)
      .filter((msg): msg is string => typeof msg === 'string' && msg.length > 0);
    if (messages.length > 0) {
      return messages.join(' ');
    }
  }
  return fallback;
}

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    credentials: 'same-origin',
    ...init,
    headers: {
      Accept: 'application/json',
      ...(init?.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...init?.headers,
    },
  });

  if (!response.ok) {
    let payload: ApiErrorPayload | null = null;
    try {
      payload = (await response.json()) as ApiErrorPayload;
    } catch {
      payload = null;
    }
    throw new ApiError(
      response.status,
      extractErrorMessage(payload, `Request failed with HTTP ${response.status}.`),
    );
  }

  return (await response.json()) as T;
}

export function fetchStatus(signal?: AbortSignal): Promise<StatusResponse> {
  return requestJson<StatusResponse>('/api/v1/status', { signal });
}

export function fetchDiagnostics(signal?: AbortSignal): Promise<DiagnosticsResponse> {
  return requestJson<DiagnosticsResponse>('/api/v1/diagnostics', { signal });
}

export function fetchSetupState(signal?: AbortSignal): Promise<SetupStateResponse> {
  return requestJson<SetupStateResponse>('/api/v1/setup/state', { signal });
}

export function setupTailscale(): Promise<SetupTailscaleResponse> {
  return requestJson<SetupTailscaleResponse>('/api/v1/setup/tailscale', {
    method: 'POST',
  });
}

export function grantTailscaleOperator(): Promise<SetupTailscaleOperatorResponse> {
  return requestJson<SetupTailscaleOperatorResponse>('/api/v1/setup/tailscale/operator', {
    method: 'POST',
  });
}

export function authorizePortal(): Promise<PortalAuthorizeResponse> {
  return requestJson<PortalAuthorizeResponse>('/api/v1/portal/authorize', {
    method: 'POST',
  });
}

export function switchSession(target: SessionTarget): Promise<SessionSwitchResponse> {
  return requestJson<SessionSwitchResponse>('/api/v1/session/switch', {
    method: 'POST',
    body: JSON.stringify({ target }),
  });
}

export function triggerPowerAction(action: PowerAction): Promise<PowerResponse> {
  return requestJson<PowerResponse>('/api/v1/power', {
    method: 'POST',
    body: JSON.stringify({ action }),
  });
}

export function restartHostService(): Promise<ServiceRestartResponse> {
  return requestJson<ServiceRestartResponse>('/api/v1/service/restart', {
    method: 'POST',
  });
}

export function fetchUpdateStatus(signal?: AbortSignal): Promise<UpdateStatusResponse> {
  return requestJson<UpdateStatusResponse>('/api/v1/update/status', { signal });
}

export function checkForUpdates(): Promise<UpdateStatusResponse> {
  return requestJson<UpdateStatusResponse>('/api/v1/update/check', {
    method: 'POST',
  });
}

export function downloadUpdate(): Promise<UpdateStatusResponse> {
  return requestJson<UpdateStatusResponse>('/api/v1/update/download', {
    method: 'POST',
  });
}

export function fetchDisplayPresets(signal?: AbortSignal): Promise<DisplayPresetsResponse> {
  return requestJson<DisplayPresetsResponse>('/api/v1/display/presets', { signal });
}

export function applyDisplayPreset(
  payload: DisplayPresetRequest,
): Promise<DisplayPresetsResponse> {
  return requestJson<DisplayPresetsResponse>('/api/v1/display/preset', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function startScreenShare(
  payload: StartScreenShareRequest = {},
): Promise<ScreenShareInfo> {
  return requestJson<ScreenShareInfo>('/api/v1/share/start', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function stopScreenShare(): Promise<ScreenShareInfo> {
  return requestJson<ScreenShareInfo>('/api/v1/share/stop', {
    method: 'POST',
  });
}

export function setHostAudioMute(payload: HostAudioMuteRequest): Promise<AudioInfo> {
  return requestJson<AudioInfo>('/api/v1/audio/host-mute', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function configureLan(payload: LanConfigRequest): Promise<LanInfo> {
  return requestJson<LanInfo>('/api/v1/lan/config', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function rotateLanPin(): Promise<LanInfo> {
  return requestJson<LanInfo>('/api/v1/lan/pin/rotate', {
    method: 'POST',
  });
}

export function openLanFirewall(): Promise<LanInfo> {
  return requestJson<LanInfo>('/api/v1/lan/firewall', {
    method: 'POST',
  });
}

export function fetchLanAuthStatus(signal?: AbortSignal): Promise<LanAuthStatusResponse> {
  return requestJson<LanAuthStatusResponse>('/api/v1/lan/auth/status', { signal });
}

export function authenticateLanPin(pin: string): Promise<LanAuthResponse> {
  return requestJson<LanAuthResponse>('/api/v1/lan/auth/pin', {
    method: 'POST',
    body: JSON.stringify({ pin }),
  });
}

export function authenticateLanToken(token: string): Promise<LanAuthResponse> {
  return requestJson<LanAuthResponse>('/api/v1/lan/auth/token', {
    method: 'POST',
    body: JSON.stringify({ token }),
  });
}

export function fetchPublicShare(token: string, signal?: AbortSignal): Promise<PublicShareResponse> {
  const qs = new URLSearchParams({ token }).toString();
  return requestJson<PublicShareResponse>(`/api/v1/share/public?${qs}`, { signal });
}
