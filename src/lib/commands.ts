import { invoke } from "@tauri-apps/api/core";

import type { AudioConfig } from "./bindings/AudioConfig";
import type { AudioDeviceInfo } from "./bindings/AudioDeviceInfo";
import type { AudioStyle } from "./bindings/AudioStyle";
import type { CaptureRegion } from "./bindings/CaptureRegion";
import type { Config } from "./bindings/Config";
import type { LampDeviceInfo } from "./bindings/LampDeviceInfo";
import type { LampMode } from "./bindings/LampMode";
import type { LampTuning } from "./bindings/LampTuning";
import type { McpConfig } from "./bindings/McpConfig";
import type { MonitorInfo } from "./bindings/MonitorInfo";
import type { StaticColor } from "./bindings/StaticColor";

async function invokeConnectLamp(device: LampDeviceInfo) {
    await invoke("connect_lamp", { lamp: device }).catch((e) => {
        console.error(e);
    });
}

async function getDeviceInfo(): Promise<LampDeviceInfo> {
    return await invoke("get_device_info");
}

async function getConfig(): Promise<Config> {
    return await invoke("get_config");
}

async function invokeUpdateLampTuning(lampTuning: LampTuning) {
    await invoke("update_lamp_tuning", { lampTuning });
}

async function invokeUpdateCaptureRegions(captureRegions: CaptureRegion[]) {
    await invoke("update_capture_regions", { captureRegions });
}

async function getMonitors(): Promise<MonitorInfo[]> {
    return await invoke("get_monitors");
}

async function setMonitor(deviceName: string): Promise<void> {
    await invoke("set_monitor", { deviceName });
}

async function invokeSetSyncEnabled(enabled: boolean): Promise<void> {
    await invoke("set_sync_enabled", { enabled });
}

async function invokeSetLampMode(mode: LampMode): Promise<void> {
    await invoke("set_lamp_mode", { mode });
}

async function invokeSetStaticColor(staticColor: StaticColor): Promise<void> {
    await invoke("set_static_color", { staticColor });
}

async function invokeSetLampPower(on: boolean): Promise<void> {
    await invoke("set_lamp_power", { on });
}

async function invokeUpdateMcpConfig(mcp: McpConfig): Promise<void> {
    await invoke("update_mcp_config", { mcp });
}

async function getAudioDevices(): Promise<AudioDeviceInfo[]> {
    return await invoke("get_audio_devices");
}

async function invokeUpdateAudioConfig(audio: AudioConfig): Promise<void> {
    await invoke("update_audio_config", { audio });
}

export {
    getAudioDevices,
    getConfig,
    getDeviceInfo,
    getMonitors,
    invokeConnectLamp,
    invokeSetLampMode,
    invokeSetLampPower,
    invokeSetStaticColor,
    invokeSetSyncEnabled,
    invokeUpdateAudioConfig,
    invokeUpdateCaptureRegions,
    invokeUpdateLampTuning,
    invokeUpdateMcpConfig,
    setMonitor,
};
export type {
    AudioConfig,
    AudioDeviceInfo,
    AudioStyle,
    CaptureRegion,
    Config as LampConfig,
    LampDeviceInfo,
    LampMode,
    LampTuning,
    McpConfig,
    MonitorInfo,
    StaticColor,
};
