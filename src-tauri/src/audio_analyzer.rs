use std::f32::consts::PI;
use std::sync::Arc;
use std::time::{Duration, Instant};

use rustfft::{num_complex::Complex, Fft, FftPlanner};
use serde::Serialize;

use crate::color::{Hsv, Rgb};
use crate::config::{AudioConfig, AudioStyle};
use crate::lamp::hex_to_hsv;

pub const FFT_SIZE: usize = 1024;
const NOISE_FLOOR: f32 = 0.002;
const BEAT_COOLDOWN: Duration = Duration::from_millis(200);
const BEAT_PALETTE_HUES: [f32; 8] = [0.0, 28.0, 55.0, 130.0, 185.0, 225.0, 275.0, 325.0];

/// Normalized 3-band + overall audio levels emitted for UI feedback.
#[derive(Clone, Copy, Debug, Default, Serialize)]
pub struct AudioLevels {
    pub bass: f32,
    pub mid: f32,
    pub treble: f32,
    pub level: f32,
}

pub struct AnalysisResult {
    pub rgb: Rgb,
    pub levels: AudioLevels,
}

pub struct AudioAnalyzer {
    sample_rate: f32,
    fft: Arc<dyn Fft<f32>>,
    window: Vec<f32>,
    ring: Vec<f32>,
    write_pos: usize,
    filled: usize,
    scratch: Vec<Complex<f32>>,
    buffer: Vec<Complex<f32>>,

    // AGC & smoothing state
    peak_tracker: f32,
    smooth_bass: f32,
    smooth_mid: f32,
    smooth_treble: f32,
    smooth_level: f32,
    smooth_hue: f32,
    has_hue: bool,

    // Beat detection state
    bass_avg: f32,
    palette_index: usize,
    target_beat_hue: f32,
    last_beat: Instant,
}

impl AudioAnalyzer {
    pub fn new(sample_rate: u32) -> Self {
        let mut planner = FftPlanner::<f32>::new();
        let fft = planner.plan_fft_forward(FFT_SIZE);
        let scratch_len = fft.get_inplace_scratch_len();

        let window = (0..FFT_SIZE)
            .map(|i| 0.5 * (1.0 - (2.0 * PI * i as f32 / (FFT_SIZE - 1) as f32).cos()))
            .collect();

        Self {
            sample_rate: sample_rate.max(8_000) as f32,
            fft,
            window,
            ring: vec![0.0; FFT_SIZE],
            write_pos: 0,
            filled: 0,
            scratch: vec![Complex::new(0.0, 0.0); scratch_len],
            buffer: vec![Complex::new(0.0, 0.0); FFT_SIZE],
            peak_tracker: 0.05,
            smooth_bass: 0.0,
            smooth_mid: 0.0,
            smooth_treble: 0.0,
            smooth_level: 0.0,
            smooth_hue: 0.0,
            has_hue: false,
            bass_avg: 0.0,
            palette_index: 0,
            target_beat_hue: BEAT_PALETTE_HUES[0],
            last_beat: Instant::now() - BEAT_COOLDOWN,
        }
    }

    pub fn push_samples(&mut self, samples: &[f32]) {
        for &sample in samples {
            self.ring[self.write_pos] = sample;
            self.write_pos = (self.write_pos + 1) % FFT_SIZE;
            if self.filled < FFT_SIZE {
                self.filled += 1;
            }
        }
    }

    pub fn is_ready(&self) -> bool {
        self.filled >= FFT_SIZE
    }

    pub fn analyze(&mut self, config: &AudioConfig) -> AnalysisResult {
        self.analyze_at(config, Instant::now())
    }

    pub fn analyze_at(&mut self, config: &AudioConfig, now: Instant) -> AnalysisResult {
        // Copy ring buffer in chronological order with Hann window applied.
        for i in 0..FFT_SIZE {
            let idx = (self.write_pos + i) % FFT_SIZE;
            self.buffer[i] = Complex::new(self.ring[idx] * self.window[i], 0.0);
        }

        self.fft
            .process_with_scratch(&mut self.buffer, &mut self.scratch);

        let bin_hz = self.sample_rate / FFT_SIZE as f32;
        let half = FFT_SIZE / 2;
        let norm_scale = 2.0 / FFT_SIZE as f32;

        let (mut bass_sum, mut bass_count) = (0.0f32, 0usize);
        let (mut mid_sum, mut mid_count) = (0.0f32, 0usize);
        let (mut treble_sum, mut treble_count) = (0.0f32, 0usize);

        for bin in 1..half {
            let freq = bin as f32 * bin_hz;
            let mag = self.buffer[bin].norm() * norm_scale;

            if freq >= 20.0 && freq < 250.0 {
                bass_sum += mag * mag;
                bass_count += 1;
            } else if freq >= 250.0 && freq < 2000.0 {
                mid_sum += mag * mag;
                mid_count += 1;
            } else if freq >= 2000.0 && freq <= 16000.0 {
                treble_sum += mag * mag;
                treble_count += 1;
            }
        }

        let raw_bass = if bass_count > 0 {
            (bass_sum / bass_count as f32).sqrt()
        } else {
            0.0
        };
        let raw_mid = if mid_count > 0 {
            (mid_sum / mid_count as f32).sqrt()
        } else {
            0.0
        };
        let raw_treble = if treble_count > 0 {
            (treble_sum / treble_count as f32).sqrt()
        } else {
            0.0
        };

        // Perceptual weighting: treble naturally has less RMS energy than bass.
        let weighted_bass = raw_bass;
        let weighted_mid = raw_mid * 1.4;
        let weighted_treble = raw_treble * 2.2;

        let raw_energy = (weighted_bass * 0.5 + weighted_mid * 0.35 + weighted_treble * 0.15)
            .max(weighted_bass.max(weighted_mid).max(weighted_treble) * 0.7);

        // Rolling peak AGC with slow decay so both quiet and loud audio look lively.
        self.peak_tracker = (self.peak_tracker * 0.992).max(raw_energy).max(0.02);

        let sensitivity = config.sensitivity.clamp(0.1, 5.0);
        let (norm_bass, norm_mid, norm_treble, norm_level) = if raw_energy < NOISE_FLOOR {
            (0.0, 0.0, 0.0, 0.0)
        } else {
            let inv_peak = sensitivity / self.peak_tracker;
            (
                (weighted_bass * inv_peak).clamp(0.0, 1.0),
                (weighted_mid * inv_peak).clamp(0.0, 1.0),
                (weighted_treble * inv_peak).clamp(0.0, 1.0),
                (raw_energy * inv_peak).clamp(0.0, 1.0),
            )
        };

        // Fast attack, configurable release smoothing.
        let release = config.smoothing.clamp(0.0, 0.95);
        self.smooth_bass = smooth_envelope(self.smooth_bass, norm_bass, 0.25, release);
        self.smooth_mid = smooth_envelope(self.smooth_mid, norm_mid, 0.25, release);
        self.smooth_treble = smooth_envelope(self.smooth_treble, norm_treble, 0.25, release);
        self.smooth_level = smooth_envelope(self.smooth_level, norm_level, 0.20, release);

        // Beat onset detection on bass energy.
        let bass_trigger = self.smooth_bass > 0.22
            && self.smooth_bass > self.bass_avg * 1.35 + 0.05
            && now.duration_since(self.last_beat) >= BEAT_COOLDOWN;
        self.bass_avg = self.bass_avg * 0.92 + self.smooth_bass * 0.08;

        if bass_trigger {
            self.last_beat = now;
            self.palette_index = (self.palette_index + 1) % BEAT_PALETTE_HUES.len();
            self.target_beat_hue = BEAT_PALETTE_HUES[self.palette_index];
        }

        let min_v = config.min_brightness.min(1000) as f32;
        let max_v = config.max_brightness.clamp(10, 1000).max(config.min_brightness) as f32;
        let v = (min_v + self.smooth_level * (max_v - min_v))
            .round()
            .clamp(0.0, 1000.0) as u16;

        let hsv = match config.style {
            AudioStyle::Spectrum => {
                // Map bands to circular hue weights:
                // Bass -> Red/Orange (10°), Mids -> Emerald/Cyan (145°), Treble -> Blue/Violet (260°)
                let b_w = self.smooth_bass;
                let m_w = self.smooth_mid;
                let t_w = self.smooth_treble;
                let total = b_w + m_w + t_w;

                let target_hue = if total > 0.01 {
                    let (x, y) = [
                        (10.0f32.to_radians(), b_w),
                        (145.0f32.to_radians(), m_w),
                        (260.0f32.to_radians(), t_w),
                    ]
                    .into_iter()
                    .fold((0.0f32, 0.0f32), |(ax, ay), (ang, w)| {
                        (ax + ang.cos() * w, ay + ang.sin() * w)
                    });

                    let mut deg = y.atan2(x).to_degrees();
                    if deg < 0.0 {
                        deg += 360.0;
                    }
                    deg
                } else {
                    self.smooth_hue
                };

                let hue = self.lerp_hue(target_hue, 1.0 - release * 0.85);
                let sat = (750.0 + self.smooth_level * 250.0).clamp(0.0, 1000.0) as u16;
                Hsv {
                    h: hue.round() as u16 % 360,
                    s: sat,
                    v,
                }
            }
            AudioStyle::Pulse => {
                let base = hex_to_hsv(&config.base_hex).unwrap_or(Hsv {
                    h: 4,
                    s: 900,
                    v: 1000,
                });
                Hsv {
                    h: base.h,
                    s: base.s,
                    v,
                }
            }
            AudioStyle::BeatCycle => {
                let hue = self.lerp_hue(self.target_beat_hue, 0.35);
                let sat = (850.0 + self.smooth_bass * 150.0).clamp(0.0, 1000.0) as u16;
                Hsv {
                    h: hue.round() as u16 % 360,
                    s: sat,
                    v,
                }
            }
        };

        AnalysisResult {
            rgb: hsv.hsv_to_rgb(),
            levels: AudioLevels {
                bass: self.smooth_bass,
                mid: self.smooth_mid,
                treble: self.smooth_treble,
                level: self.smooth_level,
            },
        }
    }

    fn lerp_hue(&mut self, target: f32, factor: f32) -> f32 {
        if !self.has_hue {
            self.smooth_hue = target;
            self.has_hue = true;
            return target;
        }
        let mut diff = target - self.smooth_hue;
        if diff > 180.0 {
            diff -= 360.0;
        } else if diff < -180.0 {
            diff += 360.0;
        }
        self.smooth_hue = (self.smooth_hue + diff * factor.clamp(0.05, 1.0)).rem_euclid(360.0);
        self.smooth_hue
    }
}

fn smooth_envelope(current: f32, target: f32, attack: f32, release: f32) -> f32 {
    if target > current {
        current * attack + target * (1.0 - attack)
    } else {
        current * release + target * (1.0 - release)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::Config;

    fn sine_wave(freq_hz: f32, sample_rate: u32, len: usize, amplitude: f32) -> Vec<f32> {
        (0..len)
            .map(|i| amplitude * (2.0 * PI * freq_hz * i as f32 / sample_rate as f32).sin())
            .collect()
    }

    #[test]
    fn silence_stays_at_min_brightness() {
        let mut analyzer = AudioAnalyzer::new(48_000);
        let cfg = AudioConfig {
            min_brightness: 80,
            max_brightness: 1000,
            smoothing: 0.0,
            ..AudioConfig::default()
        };

        analyzer.push_samples(&vec![0.0; FFT_SIZE]);
        let res = analyzer.analyze(&cfg);

        assert_eq!(res.levels.level, 0.0);
        let hsv = res.rgb.rgb_to_hsv();
        assert!(hsv.v.abs_diff(80) <= 5, "expected ~80, got {}", hsv.v);
    }

    #[test]
    fn low_frequency_dominates_bass_band() {
        let mut analyzer = AudioAnalyzer::new(48_000);
        let cfg = AudioConfig {
            smoothing: 0.0,
            ..AudioConfig::default()
        };

        let samples = sine_wave(80.0, 48_000, FFT_SIZE, 0.5);
        analyzer.push_samples(&samples);
        let res = analyzer.analyze(&cfg);

        assert!(
            res.levels.bass > res.levels.mid && res.levels.bass > res.levels.treble,
            "expected bass dominance, got {:?}",
            res.levels
        );
    }

    #[test]
    fn high_frequency_dominates_treble_band() {
        let mut analyzer = AudioAnalyzer::new(48_000);
        let cfg = AudioConfig {
            smoothing: 0.0,
            ..AudioConfig::default()
        };

        let samples = sine_wave(6_000.0, 48_000, FFT_SIZE, 0.5);
        analyzer.push_samples(&samples);
        let res = analyzer.analyze(&cfg);

        assert!(
            res.levels.treble > res.levels.bass && res.levels.treble > res.levels.mid,
            "expected treble dominance, got {:?}",
            res.levels
        );
    }

    #[test]
    fn beat_cycle_advances_hue_on_bass_hit() {
        let mut analyzer = AudioAnalyzer::new(48_000);
        let cfg = AudioConfig {
            style: AudioStyle::BeatCycle,
            smoothing: 0.0,
            ..AudioConfig::default()
        };

        let t0 = Instant::now();
        // Start with silence to establish low bass_avg
        analyzer.push_samples(&vec![0.0; FFT_SIZE]);
        let _ = analyzer.analyze_at(&cfg, t0);
        let initial_target = analyzer.target_beat_hue;

        // Inject a strong bass hit after cooldown
        let hit = sine_wave(80.0, 48_000, FFT_SIZE, 0.8);
        analyzer.push_samples(&hit);
        let _ = analyzer.analyze_at(&cfg, t0 + Duration::from_millis(300));

        assert_ne!(analyzer.target_beat_hue, initial_target);
    }

    #[test]
    fn legacy_config_without_audio_deserializes_with_defaults() {
        let legacy_json = r#"{
            "lamp_connection": { "lamp_id": "abc", "lamp_ip": "1.2.3.4", "lamp_key": "k" },
            "sync_enabled": false,
            "lamp_mode": "static"
        }"#;

        let parsed: Config = serde_json::from_str(legacy_json).expect("legacy config should parse");
        assert_eq!(parsed.lamp_connection.lamp_id.as_deref(), Some("abc"));
        assert!(!parsed.sync_enabled);
        assert_eq!(parsed.audio, AudioConfig::default());
    }
}
