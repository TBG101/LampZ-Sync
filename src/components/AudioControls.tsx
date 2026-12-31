import { RefreshCw } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import type { AudioConfig, AudioDeviceInfo, AudioStyle } from "../lib/commands";
import { startAudioLevelsListen, type AudioLevels } from "../lib/listeners";
import SliderControl from "./SliderControl";

const STYLE_OPTIONS: { value: AudioStyle; label: string; hint: string }[] = [
    {
        value: "spectrum",
        label: "Spectrum",
        hint: "Maps bass, mids, and treble to warm-to-cool colors with energy-driven brightness.",
    },
    {
        value: "pulse",
        label: "Pulse",
        hint: "Pulses a fixed base color in time with desktop audio loudness.",
    },
    {
        value: "beat_cycle",
        label: "Beat cycle",
        hint: "Steps through a vibrant color palette whenever a bass beat hits.",
    },
];

const PULSE_PRESETS: { label: string; hex: string }[] = [
    { label: "Red", hex: "#ff3b30" },
    { label: "Orange", hex: "#ff9500" },
    { label: "Amber", hex: "#ffcc00" },
    { label: "Green", hex: "#34c759" },
    { label: "Cyan", hex: "#32ade6" },
    { label: "Purple", hex: "#af52de" },
];

const EMPTY_LEVELS: AudioLevels = { bass: 0, mid: 0, treble: 0, level: 0 };

function AudioControls({
    value,
    devices,
    active,
    pollIntervalMs,
    onChange,
    onPollIntervalChange,
    onRefreshDevices,
}: {
    value: AudioConfig;
    devices: AudioDeviceInfo[];
    active: boolean;
    pollIntervalMs: number;
    onChange: (next: AudioConfig) => void;
    onPollIntervalChange: (pollIntervalMs: number) => void;
    onRefreshDevices: () => void;
}) {
    const [open, setOpen] = useState(false);
    const [levels, setLevels] = useState<AudioLevels>(EMPTY_LEVELS);
    const containerRef = useRef<HTMLDivElement>(null);
    const listboxId = useId();

    useEffect(() => {
        function handlePointerDown(event: PointerEvent) {
            if (!containerRef.current?.contains(event.target as Node)) {
                setOpen(false);
            }
        }
        document.addEventListener("pointerdown", handlePointerDown);
        return () => document.removeEventListener("pointerdown", handlePointerDown);
    }, []);

    useEffect(() => {
        if (!active) {
            setLevels(EMPTY_LEVELS);
            return;
        }
        let unlisten: (() => void) | undefined;
        startAudioLevelsListen((next) => setLevels(next)).then((fn) => {
            unlisten = fn;
        });
        return () => {
            if (unlisten) unlisten();
        };
    }, [active]);

    const selectedLabel = value.device_name ?? "Default desktop audio";
    const selectedSubtitle = value.device_name
        ? value.device_is_loopback
            ? "Desktop output · Loopback"
            : "Audio input device"
        : "System default output (loopback)";

    const activeStyleMeta =
        STYLE_OPTIONS.find((option) => option.value === value.style) ?? STYLE_OPTIONS[0];

    const smoothingPct = Math.round(value.smoothing * 100);

    return (
        <div className="grid gap-5">
            {/* Audio Source */}
            <section className="grid gap-2">
                <div className="flex items-center justify-between gap-2">
                    <label className="text-[13px] font-semibold text-label">Audio source</label>
                    <button
                        type="button"
                        onClick={onRefreshDevices}
                        className="inline-flex cursor-pointer items-center gap-1.5 border border-line bg-input px-2.5 py-1 text-[11px] font-semibold text-muted transition-colors hover:border-input-hover hover:text-ink"
                        title="Refresh audio devices"
                    >
                        <RefreshCw size={12} aria-hidden="true" />
                        Refresh
                    </button>
                </div>

                <div ref={containerRef} className="relative">
                    <button
                        type="button"
                        className={`flex min-h-11 w-full cursor-pointer items-center justify-between border bg-input px-3 py-2 text-left text-sm text-ink outline-none transition-colors ${
                            open
                                ? "border-accent ring-2 ring-accent/20"
                                : "border-line hover:border-input-hover"
                        }`}
                        aria-controls={listboxId}
                        aria-expanded={open}
                        aria-haspopup="listbox"
                        onClick={() => setOpen((current) => !current)}
                    >
                        <span className="min-w-0 truncate">
                            <span className="block truncate">{selectedLabel}</span>
                            <span className="mt-0.5 block text-xs text-muted">
                                {selectedSubtitle}
                            </span>
                        </span>
                        <span
                            aria-hidden="true"
                            className={`ml-3 h-2 w-2 shrink-0 rotate-45 border-b border-r border-accent transition-transform ${
                                open ? "-translate-y-0.5" : ""
                            }`}
                            style={open ? { transform: "rotate(225deg)" } : undefined}
                        />
                    </button>

                    {open && (
                        <div
                            id={listboxId}
                            role="listbox"
                            aria-label="Available audio devices"
                            className="absolute z-20 mt-2 max-h-60 w-full overflow-auto border border-line bg-input p-1 shadow-panel"
                        >
                            <button
                                type="button"
                                role="option"
                                aria-selected={value.device_name === null}
                                className={`flex w-full cursor-pointer items-center justify-between gap-3 px-3 py-2.5 text-left text-sm transition-colors ${
                                    value.device_name === null
                                        ? "bg-accent/10 text-accent"
                                        : "text-ink hover:bg-accent/5"
                                }`}
                                onClick={() => {
                                    onChange({
                                        ...value,
                                        device_name: null,
                                        device_is_loopback: true,
                                    });
                                    setOpen(false);
                                }}
                            >
                                <span className="min-w-0 truncate">
                                    <span className="block">Default desktop audio</span>
                                    <span className="mt-0.5 block text-xs text-muted">
                                        System default output (loopback)
                                    </span>
                                </span>
                                {value.device_name === null && (
                                    <span className="shrink-0 text-xs text-accent">Selected</span>
                                )}
                            </button>

                            {devices.map((device) => {
                                const isSelected =
                                    value.device_name === device.name &&
                                    value.device_is_loopback === device.is_loopback;
                                const key = `${device.is_loopback ? "loop" : "in"}:${device.name}`;

                                return (
                                    <button
                                        key={key}
                                        type="button"
                                        role="option"
                                        aria-selected={isSelected}
                                        className={`flex w-full cursor-pointer items-center justify-between gap-3 px-3 py-2.5 text-left text-sm transition-colors ${
                                            isSelected
                                                ? "bg-accent/10 text-accent"
                                                : "text-ink hover:bg-accent/5"
                                        }`}
                                        onClick={() => {
                                            onChange({
                                                ...value,
                                                device_name: device.name,
                                                device_is_loopback: device.is_loopback,
                                            });
                                            setOpen(false);
                                        }}
                                    >
                                        <span className="min-w-0 truncate">
                                            <span className="block truncate">{device.name}</span>
                                            <span className="mt-0.5 block text-xs text-muted">
                                                {device.is_loopback
                                                    ? "Desktop output · Loopback"
                                                    : "Audio input"}
                                                {device.is_default ? " · Default" : ""}
                                            </span>
                                        </span>
                                        {isSelected && (
                                            <span className="shrink-0 text-xs text-accent">
                                                Selected
                                            </span>
                                        )}
                                    </button>
                                );
                            })}
                        </div>
                    )}
                </div>
            </section>

            {/* Live Signal Meter */}
            <section className="grid gap-2 border border-line bg-background-deep p-3">
                <div className="flex items-center justify-between">
                    <p className="m-0 text-[11px] font-bold uppercase tracking-[.15em] text-section">
                        Live signal
                    </p>
                    <span className="font-mono text-[11px] text-muted">
                        {Math.round(levels.level * 100)}%
                    </span>
                </div>
                <div className="grid grid-cols-3 gap-3">
                    {[
                        { label: "Bass", val: levels.bass },
                        { label: "Mid", val: levels.mid },
                        { label: "Treble", val: levels.treble },
                    ].map(({ label, val }) => (
                        <div key={label} className="grid gap-1">
                            <div className="h-2 w-full overflow-hidden bg-input">
                                <div
                                    className="h-full bg-accent transition-[width] duration-75"
                                    style={{ width: `${Math.round(Math.min(1, val) * 100)}%` }}
                                />
                            </div>
                            <span className="font-mono text-[10px] uppercase tracking-wider text-muted">
                                {label}
                            </span>
                        </div>
                    ))}
                </div>
            </section>

            {/* Reaction Style */}
            <section className="grid gap-2">
                <p className="m-0 text-[11px] font-bold uppercase tracking-[.15em] text-section">
                    Reaction style
                </p>
                <div className="grid grid-cols-3 gap-1 border border-line bg-background-deep p-1">
                    {STYLE_OPTIONS.map((option) => {
                        const isActive = option.value === value.style;
                        return (
                            <button
                                key={option.value}
                                type="button"
                                aria-pressed={isActive}
                                onClick={() => onChange({ ...value, style: option.value })}
                                className={`cursor-pointer px-3 py-2 text-[12px] font-semibold transition-colors focus:outline-none focus:ring-2 focus:ring-accent/40 ${
                                    isActive
                                        ? "bg-accent text-button-text"
                                        : "bg-transparent text-muted hover:text-label"
                                }`}
                            >
                                {option.label}
                            </button>
                        );
                    })}
                </div>
                <p className="m-0 text-xs text-muted">{activeStyleMeta.hint}</p>
            </section>

            {/* Pulse Base Color */}
            {value.style === "pulse" && (
                <section className="grid gap-3 border-t border-line pt-4">
                    <p className="m-0 text-[11px] font-bold uppercase tracking-[.15em] text-section">
                        Pulse color
                    </p>
                    <div className="grid grid-cols-6 gap-2" role="group" aria-label="Pulse colors">
                        {PULSE_PRESETS.map((preset) => {
                            const isSelected =
                                preset.hex.toLowerCase() === value.base_hex.toLowerCase();
                            return (
                                <button
                                    key={preset.hex}
                                    type="button"
                                    title={preset.label}
                                    aria-label={preset.label}
                                    aria-pressed={isSelected}
                                    onClick={() => onChange({ ...value, base_hex: preset.hex })}
                                    style={{ backgroundColor: preset.hex }}
                                    className={`h-8 w-full cursor-pointer border transition focus:outline-none focus:ring-2 focus:ring-accent/40 ${
                                        isSelected
                                            ? "border-accent ring-2 ring-accent/50"
                                            : "border-line hover:border-accent/60"
                                    }`}
                                />
                            );
                        })}
                    </div>

                    <div className="flex items-center justify-between gap-4">
                        <div>
                            <label
                                className="text-[13px] font-semibold text-label"
                                htmlFor="audio-base-color"
                            >
                                Custom pulse color
                            </label>
                            <p className="mt-1 text-xs text-muted">
                                Pick any hue to pulse with your audio.
                            </p>
                        </div>
                        <input
                            id="audio-base-color"
                            type="color"
                            value={value.base_hex}
                            onChange={(event) =>
                                onChange({ ...value, base_hex: event.target.value })
                            }
                            className="h-9 w-12 shrink-0 cursor-pointer border border-line bg-transparent p-1"
                        />
                    </div>
                </section>
            )}

            {/* Timing */}
            <section className="grid gap-3 border-t border-line pt-4">
                <p className="m-0 text-[11px] font-bold uppercase tracking-[.15em] text-section">
                    Timing
                </p>
                <SliderControl
                    label="Poll Interval"
                    field="audio_poll_interval_ms"
                    min="10"
                    max="1000"
                    step="10"
                    unit="ms"
                    description="How often updates are sent to the lamp."
                    value={pollIntervalMs}
                    onChange={onPollIntervalChange}
                />
            </section>

            {/* Response Tuning */}
            <section className="grid gap-3 border-t border-line pt-4">
                <p className="m-0 text-[11px] font-bold uppercase tracking-[.15em] text-section">
                    Audio sensitivity
                </p>
                <SliderControl
                    label="Sensitivity"
                    field="audio_sensitivity"
                    min="0.2"
                    max="3.0"
                    step="0.1"
                    unit="x"
                    description="Amplifies quiet audio or tames loud tracks."
                    value={Number(value.sensitivity.toFixed(1))}
                    onChange={(sensitivity) => onChange({ ...value, sensitivity })}
                />
                <SliderControl
                    label="Smoothing"
                    field="audio_smoothing"
                    min="0"
                    max="95"
                    step="5"
                    unit="%"
                    description="Controls how gradually brightness and color fade after a beat."
                    value={smoothingPct}
                    onChange={(pct) => onChange({ ...value, smoothing: pct / 100 })}
                />
                <SliderControl
                    label="Minimum Brightness"
                    field="audio_min_brightness"
                    min="0"
                    max="500"
                    step="10"
                    description="Ambient brightness floor when audio is silent."
                    value={value.min_brightness}
                    onChange={(min_brightness) =>
                        onChange({
                            ...value,
                            min_brightness,
                            max_brightness: Math.max(value.max_brightness, min_brightness, 10),
                        })
                    }
                />
                <SliderControl
                    label="Maximum Brightness"
                    field="audio_max_brightness"
                    min="100"
                    max="1000"
                    step="10"
                    description="Peak brightness ceiling on loud hits."
                    value={value.max_brightness}
                    onChange={(max_brightness) =>
                        onChange({
                            ...value,
                            max_brightness,
                            min_brightness: Math.min(value.min_brightness, max_brightness),
                        })
                    }
                />
            </section>
        </div>
    );
}

export default AudioControls;
