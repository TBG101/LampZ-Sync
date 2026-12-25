use std::sync::{
    atomic::{AtomicBool, Ordering},
    mpsc, Arc,
};
use std::time::{Duration, Instant};

use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use cpal::{Device, SampleFormat, SizedSample, Stream, StreamConfig};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};
use ts_rs::TS;

use crate::app_state::AppState;
use crate::audio_analyzer::{AudioAnalyzer, AudioLevels};
use crate::config::{AudioConfig, LampMode};

const LEVEL_EMIT_INTERVAL: Duration = Duration::from_millis(66); // ~15 Hz
const RETRY_DELAY: Duration = Duration::from_secs(2);

#[derive(Clone, Debug, Deserialize, Serialize, TS)]
#[ts(export, export_to = "../../src/lib/bindings/")]
pub struct AudioDeviceInfo {
    pub name: String,
    pub is_loopback: bool,
    pub is_default: bool,
}

fn device_name(device: &Device) -> Option<String> {
    device.description().ok().map(|d| d.name().to_string())
}

/// Enumerates available audio capture sources.
///
/// On Windows (WASAPI), output devices support transparent loopback capture
/// when opened as an input stream, so they are listed first with
/// `is_loopback: true`. Input devices (microphones, PulseAudio/PipeWire
/// `.monitor` sources, macOS BlackHole, etc.) are listed with
/// `is_loopback: false`.
pub fn list_audio_devices() -> Result<Vec<AudioDeviceInfo>, String> {
    let host = cpal::default_host();
    let mut devices = Vec::new();

    #[cfg(target_os = "windows")]
    {
        let default_output_name = host.default_output_device().and_then(|d| device_name(&d));
        if let Ok(outputs) = host.output_devices() {
            for device in outputs {
                if let Some(name) = device_name(&device) {
                    let is_default = default_output_name.as_deref() == Some(name.as_str());
                    devices.push(AudioDeviceInfo {
                        name,
                        is_loopback: true,
                        is_default,
                    });
                }
            }
        }
    }

    let default_input_name = host.default_input_device().and_then(|d| device_name(&d));
    if let Ok(inputs) = host.input_devices() {
        for device in inputs {
            if let Some(name) = device_name(&device) {
                let is_default = default_input_name.as_deref() == Some(name.as_str());
                devices.push(AudioDeviceInfo {
                    name,
                    is_loopback: false,
                    is_default,
                });
            }
        }
    }

    Ok(devices)
}

fn resolve_device(config: &AudioConfig) -> Result<(Device, bool), String> {
    let host = cpal::default_host();

    match &config.device_name {
        None => {
            #[cfg(target_os = "windows")]
            {
                if let Some(dev) = host.default_output_device() {
                    return Ok((dev, true));
                }
            }
            host.default_input_device()
                .map(|dev| (dev, false))
                .ok_or_else(|| "No default audio device available".to_string())
        }
        Some(target_name) => {
            if config.device_is_loopback {
                if let Ok(outputs) = host.output_devices() {
                    if let Some(dev) = outputs
                        .into_iter()
                        .find(|d| device_name(d).as_deref() == Some(target_name.as_str()))
                    {
                        return Ok((dev, true));
                    }
                }
            }

            if let Ok(inputs) = host.input_devices() {
                if let Some(dev) = inputs
                    .into_iter()
                    .find(|d| device_name(d).as_deref() == Some(target_name.as_str()))
                {
                    return Ok((dev, false));
                }
            }

            // Fallback to default output (Windows) or default input if saved device vanished.
            #[cfg(target_os = "windows")]
            {
                if let Some(dev) = host.default_output_device() {
                    return Ok((dev, true));
                }
            }
            host.default_input_device()
                .map(|dev| (dev, false))
                .ok_or_else(|| format!("Audio device '{target_name}' not found"))
        }
    }
}

fn build_mono_input_stream<T>(
    device: &Device,
    stream_config: StreamConfig,
    channels: usize,
    tx: mpsc::SyncSender<Vec<f32>>,
    stream_failed: Arc<AtomicBool>,
) -> Result<Stream, String>
where
    T: SizedSample,
    f32: cpal::FromSample<T>,
{
    let ch = channels.max(1);
    device
        .build_input_stream(
            stream_config,
            move |data: &[T], _: &cpal::InputCallbackInfo| {
                if data.is_empty() {
                    return;
                }
                let mut mono = Vec::with_capacity(data.len() / ch);
                for frame in data.chunks(ch) {
                    let sum: f32 = frame.iter().map(|&s| s.to_sample::<f32>()).sum();
                    mono.push(sum / frame.len() as f32);
                }
                let _ = tx.try_send(mono);
            },
            move |err| {
                // WASAPI loopback routinely reports `DATA_DISCONTINUITY` as
                // `ErrorKind::Xrun` whenever playback starts, pauses, or drops
                // a frame. It is non-fatal and the stream keeps running.
                if err.kind() == cpal::ErrorKind::Xrun {
                    return;
                }
                eprintln!("Audio stream error: {err}");
                stream_failed.store(true, Ordering::Relaxed);
            },
            None,
        )
        .map_err(|e| format!("Failed to build audio input stream: {e}"))
}

struct ActiveStream {
    _stream: Stream,
    rx: mpsc::Receiver<Vec<f32>>,
    analyzer: AudioAnalyzer,
    failed: Arc<AtomicBool>,
    device_name: Option<String>,
    device_is_loopback: bool,
}

fn open_audio_stream(config: &AudioConfig) -> Result<ActiveStream, String> {
    let (device, is_loopback) = resolve_device(config)?;

    let supported_config = if is_loopback {
        device
            .default_output_config()
            .map_err(|e| format!("Failed to get default output config: {e}"))?
    } else {
        device
            .default_input_config()
            .map_err(|e| format!("Failed to get default input config: {e}"))?
    };

    let sample_rate = supported_config.sample_rate();
    let channels = supported_config.channels() as usize;
    let sample_format = supported_config.sample_format();
    let stream_config: StreamConfig = supported_config.into();

    let (tx, rx) = mpsc::sync_channel::<Vec<f32>>(16);
    let failed = Arc::new(AtomicBool::new(false));

    let stream = match sample_format {
        SampleFormat::F32 => {
            build_mono_input_stream::<f32>(&device, stream_config, channels, tx, Arc::clone(&failed))?
        }
        SampleFormat::I16 => {
            build_mono_input_stream::<i16>(&device, stream_config, channels, tx, Arc::clone(&failed))?
        }
        SampleFormat::U16 => {
            build_mono_input_stream::<u16>(&device, stream_config, channels, tx, Arc::clone(&failed))?
        }
        SampleFormat::I32 => {
            build_mono_input_stream::<i32>(&device, stream_config, channels, tx, Arc::clone(&failed))?
        }
        SampleFormat::F64 => {
            build_mono_input_stream::<f64>(&device, stream_config, channels, tx, Arc::clone(&failed))?
        }
        other => return Err(format!("Unsupported audio sample format: {other:?}")),
    };

    stream
        .play()
        .map_err(|e| format!("Failed to start audio stream: {e}"))?;

    Ok(ActiveStream {
        _stream: stream,
        rx,
        analyzer: AudioAnalyzer::new(sample_rate),
        failed,
        device_name: config.device_name.clone(),
        device_is_loopback: config.device_is_loopback,
    })
}

pub fn start_audio_thread(app: &AppHandle) {
    let app_handle = app.clone();

    std::thread::spawn(move || {
        let state = app_handle.state::<Arc<AppState>>();
        let mut active: Option<ActiveStream> = None;
        let mut last_emit = Instant::now() - LEVEL_EMIT_INTERVAL;
        let mut next_retry = Instant::now();

        loop {
            let snapshot = state.config.read().unwrap().clone();
            let should_run =
                snapshot.powered && snapshot.sync_enabled && snapshot.lamp_mode == LampMode::Audio;

            if !should_run {
                if active.take().is_some() {
                    let _ = app_handle.emit("audio-levels", AudioLevels::default());
                }
                std::thread::sleep(Duration::from_millis(50));
                continue;
            }

            // Rebuild stream if device changed or stream errored.
            let needs_reopen = match &active {
                None => true,
                Some(s) => {
                    s.failed.load(Ordering::Relaxed)
                        || s.device_name != snapshot.audio.device_name
                        || s.device_is_loopback != snapshot.audio.device_is_loopback
                }
            };

            if needs_reopen {
                active = None;
                if Instant::now() < next_retry {
                    std::thread::sleep(Duration::from_millis(50));
                    continue;
                }

                match open_audio_stream(&snapshot.audio) {
                    Ok(stream) => {
                        active = Some(stream);
                    }
                    Err(err) => {
                        eprintln!("Audio capture unavailable: {err}");
                        next_retry = Instant::now() + RETRY_DELAY;
                        std::thread::sleep(Duration::from_millis(100));
                        continue;
                    }
                }
            }

            let Some(stream) = active.as_mut() else {
                continue;
            };

            // Wait for audio chunks; timeout ensures we still decay smoothly on silence
            // (WASAPI loopback stops sending packets when no audio is playing).
            let received = match stream.rx.recv_timeout(Duration::from_millis(33)) {
                Ok(chunk) => {
                    stream.analyzer.push_samples(&chunk);
                    // Drain any queued chunks so we stay low-latency.
                    while let Ok(more) = stream.rx.try_recv() {
                        stream.analyzer.push_samples(&more);
                    }
                    true
                }
                Err(mpsc::RecvTimeoutError::Timeout) => {
                    // Feed silence so the analyzer decays smoothly to min_brightness.
                    stream.analyzer.push_samples(&[0.0; 512]);
                    false
                }
                Err(mpsc::RecvTimeoutError::Disconnected) => {
                    stream.failed.store(true, Ordering::Relaxed);
                    continue;
                }
            };

            if !stream.analyzer.is_ready() && !received {
                continue;
            }

            let result = stream.analyzer.analyze(&snapshot.audio);

            {
                let (lock, condvar) = &*state.mailbox;
                lock.lock().unwrap().latest_color = Some(result.rgb);
                condvar.notify_one();
            }

            if last_emit.elapsed() >= LEVEL_EMIT_INTERVAL {
                last_emit = Instant::now();
                let _ = app_handle.emit("audio-levels", result.levels);
            }
        }
    });
}
