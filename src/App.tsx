import { useEffect, useRef, useState, type ChangeEvent } from "react";
import "./App.css";
import AudioControls from "./components/AudioControls";
import Button from "./components/Button";
import CaptureRegionEditor from "./components/CaptureRegionEditor";
import ColorPalette from "./components/ColorPalette";
import Input from "./components/Input";
import McpPanel from "./components/McpPanel";
import ModeSelector from "./components/ModeSelector";
import MonitorSelect from "./components/MonitorSelect";
import Panel from "./components/Panel";
import Sidebar, { type TabId } from "./components/Sidebar";
import SliderControl from "./components/SliderControl";
import Titlebar from "./components/Titlebar";
import ToggleSwitch from "./components/ToggleSwitch";
import {
  getAudioDevices,
  getConfig,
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
  type AudioConfig,
  type AudioDeviceInfo,
  type CaptureRegion,
  type LampMode,
  type McpConfig,
  type MonitorInfo,
  type LampTuning,
  type StaticColor,
} from "./lib/commands";
import { startConnectionListen } from "./lib/listeners";

type LampForm = {
  id: string;
  ip: string;
  localKey: string;
};

const defaultLampTuning: LampTuning = {
  poll_interval_ms: 50,
  mailbox_timeout_secs: 1,
  gamma: 2,
  hue_threshold: 2,
  sat_threshold: 10,
  v_threshold: 10,
};

const defaultStaticColor: StaticColor = {
  hex: "#ffffff",
  brightness: 1000,
};

const defaultAudioConfig: AudioConfig = {
  device_name: null,
  device_is_loopback: true,
  style: "spectrum",
  base_hex: "#ff3b30",
  sensitivity: 1.0,
  smoothing: 0.6,
  min_brightness: 50,
  max_brightness: 1000,
};

function App() {
  const [lamp, setLamp] = useState<LampForm>({
    id: "",
    ip: "",
    localKey: "",
  });
  const [lampConnection, setLampConnection] = useState(false);
  const [lampTuning, setLampTuning] = useState<LampTuning>(defaultLampTuning);
  const [monitors, setMonitors] = useState<MonitorInfo[]>([]);
  const [selectedMonitor, setSelectedMonitor] = useState("");
  const [captureRegions, setCaptureRegions] = useState<CaptureRegion[]>([]);
  const [captureSaveState, setCaptureSaveState] = useState<"idle" | "saved" | "error">("idle");
  const [isSavingCaptureRegions, setIsSavingCaptureRegions] = useState(false);
  const [syncEnabled, setSyncEnabled] = useState(true);
  const [lampMode, setLampMode] = useState<LampMode>("sync");
  const [staticColor, setStaticColor] = useState<StaticColor>(defaultStaticColor);
  const [powered, setPowered] = useState(true);
  const [mcp, setMcp] = useState<McpConfig>({ enabled: false, port: 7331, token: null });
  const [audioConfig, setAudioConfig] = useState<AudioConfig>(defaultAudioConfig);
  const [audioDevices, setAudioDevices] = useState<AudioDeviceInfo[]>([]);
  const staticColorSaveRef = useRef<number | null>(null);
  const audioConfigSaveRef = useRef<number | null>(null);
  const tuningSaveRef = useRef<number | null>(null);
  const [activeTab, setActiveTab] = useState<TabId>("connection");

  useEffect(() => {
    Promise.all([getConfig(), getMonitors(), getAudioDevices().catch(() => [] as AudioDeviceInfo[])])
      .then(([config, availableMonitors, availableAudioDevices]) => {
        setMonitors(availableMonitors);
        setAudioDevices(availableAudioDevices);
        setLamp({
          id: config.lamp_connection.lamp_id ?? "",
          ip: config.lamp_connection.lamp_ip ?? "",
          localKey: config.lamp_connection.lamp_key ?? "",
        });
        setLampTuning(config.lamp_tuning);
        setCaptureRegions(config.capture_regions);
        setSyncEnabled(config.sync_enabled);
        setLampMode(config.lamp_mode);
        setStaticColor(config.static_color);
        setPowered(config.powered);
        setMcp(config.mcp);
        setAudioConfig(config.audio);

        const savedMonitor = config.monitor_device_name;
        const fallbackMonitor =
          savedMonitor && availableMonitors.some(
            (monitor) => monitor.device_name === savedMonitor,
          )
            ? savedMonitor
            : availableMonitors[0]?.device_name ?? "";

        setSelectedMonitor(fallbackMonitor);
      })
      .catch(console.error);

    let unlisten: (() => void) | undefined;
    startConnectionListen((connection) => {
      setLampConnection(connection);
    }).then(fn => {
      unlisten = fn;
    });

    return () => {
      if (unlisten) unlisten();
      if (staticColorSaveRef.current !== null) window.clearTimeout(staticColorSaveRef.current);
      if (audioConfigSaveRef.current !== null) window.clearTimeout(audioConfigSaveRef.current);
      if (tuningSaveRef.current !== null) window.clearTimeout(tuningSaveRef.current);
    };
  }, []);

  function updateField(field: keyof LampForm, event: ChangeEvent<HTMLInputElement>) {
    setLamp((current) => ({
      ...current,
      [field]: event.target.value,
    }));
  }

  async function toggleSync(enabled: boolean) {
    setSyncEnabled(enabled);

    try {
      await invokeSetSyncEnabled(enabled);
    } catch (error) {
      console.error(error);
      setSyncEnabled(!enabled);
    }
  }

  async function changeLampMode(mode: LampMode) {
    const previous = lampMode;
    setLampMode(mode);

    try {
      await invokeSetLampMode(mode);
    } catch (error) {
      console.error(error);
      setLampMode(previous);
    }
  }

  function changeStaticColor(color: StaticColor) {
    setStaticColor(color);

    if (staticColorSaveRef.current !== null) {
      window.clearTimeout(staticColorSaveRef.current);
    }

    staticColorSaveRef.current = window.setTimeout(() => {
      invokeSetStaticColor(color).catch(console.error);
    }, 150);
  }

  function changeAudioConfig(next: AudioConfig) {
    setAudioConfig(next);

    if (audioConfigSaveRef.current !== null) {
      window.clearTimeout(audioConfigSaveRef.current);
    }

    audioConfigSaveRef.current = window.setTimeout(() => {
      invokeUpdateAudioConfig(next).catch(console.error);
    }, 150);
  }

  function refreshAudioDevices() {
    getAudioDevices().then(setAudioDevices).catch(console.error);
  }

  function changeAudioPollInterval(poll_interval_ms: number) {
    const next = { ...lampTuning, poll_interval_ms };
    setLampTuning(next);

    if (tuningSaveRef.current !== null) {
      window.clearTimeout(tuningSaveRef.current);
    }

    tuningSaveRef.current = window.setTimeout(() => {
      invokeUpdateLampTuning(next).catch(console.error);
    }, 150);
  }

  async function changeLampPower(on: boolean) {
    const previous = powered;
    setPowered(on);

    try {
      await invokeSetLampPower(on);
    } catch (error) {
      console.error(error);
      setPowered(previous);
    }
  }

  async function saveMcp(next: McpConfig) {
    await invokeUpdateMcpConfig(next);
    setMcp(next);
  }

  async function saveCaptureRegions() {
    setIsSavingCaptureRegions(true);
    setCaptureSaveState("idle");

    try {
      await invokeUpdateCaptureRegions(captureRegions);
      setCaptureSaveState("saved");
    } catch (error) {
      console.error(error);
      setCaptureSaveState("error");
    } finally {
      setIsSavingCaptureRegions(false);
    }
  }

  const selectedMonitorInfo = monitors.find((monitor) => monitor.device_name === selectedMonitor);

return (
  <div className="app-background flex h-screen flex-col overflow-hidden text-ink">
    {/* Titlebar stays fixed at the top */}
    <Titlebar isConnected={lampConnection} />

    <div className="flex min-h-0 flex-1 overflow-hidden">
      <Sidebar active={activeTab} onChange={setActiveTab} />

      {/* Scrollbar lives strictly inside this container, beside the sidebar */}
      <main className="flex-1 overflow-y-auto px-6 pb-6 pt-6 md:px-12 md:pb-10">
        <div className="mx-auto w-full max-w-[860px]">
          {activeTab === "connection" && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                invokeConnectLamp({
                  lampId: lamp.id,
                  lampIp: lamp.ip,
                  lampKey: lamp.localKey,
                });
              }}
            >
              <Panel index="01" title="Device connection">
                <div className="my-5 grid gap-4">
                  <div className="grid gap-2">
                    <label className="text-[13px] font-semibold text-label" htmlFor="id">
                      Lamp ID
                    </label>
                    <Input
                      id="id"
                      name="id"
                      value={lamp.id}
                      onChange={(event: ChangeEvent<HTMLInputElement>) => updateField("id", event)}
                      placeholder="e.g. lamp_12345"
                    />
                  </div>

                  <div className="grid gap-2">
                    <label className="text-[13px] font-semibold text-label" htmlFor="ip">
                      IP address
                    </label>
                    <Input
                      id="ip"
                      name="ip"
                      value={lamp.ip}
                      onChange={(event: ChangeEvent<HTMLInputElement>) => updateField("ip", event)}
                      placeholder="192.168.1.100"
                    />
                  </div>

                  <div className="grid gap-2">
                    <label className="text-[13px] font-semibold text-label" htmlFor="localKey">
                      Local key
                    </label>
                    <Input
                      id="localKey"
                      name="localKey"
                      value={lamp.localKey}
                      onChange={(event: ChangeEvent<HTMLInputElement>) => updateField("localKey", event)}
                      placeholder="Secret key"
                    />
                  </div>
                </div>

                <Button type="submit" variant="primary">
                  Connect lamp <span aria-hidden="true">→</span>
                </Button>
              </Panel>
            </form>
          )}

          {activeTab === "visual" && (
            <form
              onSubmit={(event) => {
                event.preventDefault();
                invokeUpdateLampTuning(lampTuning).catch(console.error);
              }}
            >
              <Panel index="02" title="Visual response">
                <div className="flex flex-col gap-4 pt-4">
                  <section className="border-b border-line pb-4">
                    <ToggleSwitch
                      label={powered ? "Lamp on" : "Lamp off"}
                      description={
                        powered
                          ? "The lamp is powered and accepting colors."
                          : "The lamp is powered off."
                      }
                      checked={powered}
                      onChange={changeLampPower}
                    />
                  </section>

                  <section className="grid gap-4 border-b border-line pb-4">
                    <div className="grid gap-2">
                      <p className="m-0 text-[11px] font-bold uppercase tracking-[.15em] text-section">
                        Lamp mode
                      </p>
                      <ModeSelector value={lampMode} onChange={changeLampMode} />
                    </div>

                    {lampMode === "static" ? (
                      <ColorPalette value={staticColor} onChange={changeStaticColor} />
                    ) : (
                      <ToggleSwitch
                        label={syncEnabled ? "Sync active" : "Sync paused"}
                        description={
                          lampMode === "audio"
                            ? syncEnabled
                              ? "Desktop audio is analyzed and the lamp reacts in real time."
                              : "Audio capture and lamp updates are stopped."
                            : syncEnabled
                              ? "The screen is sampled and the lamp follows along."
                              : "Screen sampling and lamp updates are stopped."
                        }
                        checked={syncEnabled}
                        onChange={toggleSync}
                      />
                    )}
                  </section>

                  {lampMode === "audio" && (
                    <AudioControls
                      value={audioConfig}
                      devices={audioDevices}
                      active={powered && syncEnabled && lampMode === "audio"}
                      pollIntervalMs={lampTuning.poll_interval_ms}
                      onChange={changeAudioConfig}
                      onPollIntervalChange={changeAudioPollInterval}
                      onRefreshDevices={refreshAudioDevices}
                    />
                  )}

                  {lampMode === "sync" && (
                    <>
                      <section className="grid gap-2">
                        <label className="text-[13px] font-semibold text-label" htmlFor="monitor">
                          Monitor
                        </label>
                        <MonitorSelect
                          monitors={monitors}
                          value={selectedMonitor}
                          onChange={(deviceName) => {
                            setSelectedMonitor(deviceName);
                            setMonitor(deviceName).catch(console.error);
                          }}
                        />
                      </section>

                      <section className="grid gap-3">
                        <p className="m-0 text-[11px] font-bold uppercase tracking-[.15em] text-section">
                          Timing
                        </p>
                        <SliderControl
                          label="Poll Interval"
                          field="poll_interval_ms"
                          min="10"
                          max="1000"
                          step="10"
                          unit="ms"
                          description="How often the screen is sampled."
                          value={lampTuning.poll_interval_ms}
                          onChange={(v) => setLampTuning((c) => ({ ...c, poll_interval_ms: v }))}
                        />
                      </section>
                      <section className="grid gap-3">
                        <p className="m-0 text-[11px] font-bold uppercase tracking-[.15em] text-section">
                          Color sensitivity
                        </p>
                      <SliderControl
                        label="Gamma Correction"
                        field="gamma"
                        min="0.1"
                        max="5.0"
                        step="0.1"
                        unit="x"
                        description="Controls the brightness curve."
                        value={lampTuning.gamma}
                        onChange={(v) => setLampTuning((c) => ({ ...c, gamma: v }))}
                      />
                      <SliderControl
                        label="Hue Threshold"
                        field="hue_threshold"
                        min="0"
                        max="180"
                        unit="°"
                        description="Minimum hue shift before an update."
                        value={lampTuning.hue_threshold}
                        onChange={(v) => setLampTuning((c) => ({ ...c, hue_threshold: v }))}
                      />
                      <SliderControl
                        label="Saturation Threshold"
                        field="sat_threshold"
                        min="0"
                        max="1000"
                        step="10"
                        description="Minimum saturation shift before an update."
                        value={lampTuning.sat_threshold}
                        onChange={(v) => setLampTuning((c) => ({ ...c, sat_threshold: v }))}
                      />
                      <SliderControl
                        label="Brightness (V) Threshold"
                        field="v_threshold"
                        min="0"
                        max="1000"
                        step="10"
                        description="Minimum brightness shift before an update."
                        value={lampTuning.v_threshold}
                        onChange={(v) => setLampTuning((c) => ({ ...c, v_threshold: v }))}
                      />
                    </section>

                    <Button type="submit" variant="primary">
                      Save tuning <span aria-hidden="true">→</span>
                    </Button>
                    </>
                  )}
                </div>
              </Panel>
            </form>
          )}

          {activeTab === "capture" && (
            <Panel index="03" title="Capture regions">
              <div className="pt-4">
                <p className="mb-4 max-w-2xl text-sm leading-relaxed text-muted">
                  Choose the parts of the selected monitor that should influence the lamp. Regions are combined when the screen color is sampled.
                </p>
                <CaptureRegionEditor
                  regions={captureRegions}
                  monitorWidth={selectedMonitorInfo?.width ?? 0}
                  monitorHeight={selectedMonitorInfo?.height ?? 0}
                  onChange={(regions) => {
                    setCaptureRegions(regions);
                    setCaptureSaveState("idle");
                  }}
                  onSave={saveCaptureRegions}
                  isSaving={isSavingCaptureRegions}
                  saveState={captureSaveState}
                />
              </div>
            </Panel>
          )}

          {activeTab === "integration" && (
            <Panel index="04" title="Agent access">
              <McpPanel value={mcp} onSave={saveMcp} />
            </Panel>
          )}
        </div>
      </main>
    </div>
  </div>
);
}

export default App;
